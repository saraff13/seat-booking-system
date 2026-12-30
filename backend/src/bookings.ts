import { createHash } from "node:crypto";
import { Router } from "express";
import { pool } from "./db.js";
import { loadEvent, loadEventSeats } from "./events.js";
import {
  getHolds,
  publishUpdate,
  refreshOwnedHolds,
  releaseOwnedHolds,
} from "./holds.js";
import {
  asyncHandler,
  HttpError,
  parsePositiveInt,
  parseSeatIds,
  readIdempotencyKey,
  readSessionId,
} from "./http.js";
import { rateLimit } from "./security.js";

export const bookingsRouter = Router({ mergeParams: true });

type BookingRow = {
  id: string;
  event_id: string;
  user_id: string;
  total_cents: number;
  status: string;
  created_at: Date;
  idempotency_hash: string;
};

function hashBookingRequest(eventId: number, sessionId: string, seatIds: number[]) {
  return createHash("sha256")
    .update(JSON.stringify([eventId, sessionId, seatIds]))
    .digest("hex");
}

function toBookingResponse(row: BookingRow, seatIds: number[]) {
  return {
    id: Number(row.id),
    eventId: Number(row.event_id),
    seatIds,
    totalCents: row.total_cents,
    status: row.status,
    createdAt: row.created_at.toISOString(),
  };
}

async function loadBookingSeats(bookingId: number): Promise<number[]> {
  const result = await pool.query<{ seat_id: string }>(
    `SELECT seat_id FROM booking_seats WHERE booking_id = $1 ORDER BY seat_id`,
    [bookingId],
  );
  return result.rows.map((row) => Number(row.seat_id));
}

async function replayIfKeyUsed(
  key: string,
  hash: string,
  sessionId: string,
): Promise<ReturnType<typeof toBookingResponse> | null> {
  const result = await pool.query<BookingRow>(
    `SELECT id, event_id, user_id, total_cents, status, created_at, idempotency_hash
     FROM bookings
     WHERE idempotency_key = $1`,
    [key],
  );
  const row = result.rows[0];
  if (!row) {
    return null;
  }
  if (row.user_id !== sessionId || row.idempotency_hash !== hash) {
    throw new HttpError(422, "Idempotency-Key was already used with different details");
  }
  return toBookingResponse(row, await loadBookingSeats(Number(row.id)));
}

async function replayOrThrow(
  key: string,
  hash: string,
  sessionId: string,
  error: unknown,
): Promise<ReturnType<typeof toBookingResponse>> {
  if (
    isUniqueViolation(error) ||
    (error instanceof HttpError && error.status === 409)
  ) {
    const existing = await replayIfKeyUsed(key, hash, sessionId);
    if (existing) {
      return existing;
    }
  }
  if (isUniqueViolation(error)) {
    throw new HttpError(409, "one or more seats are already booked");
  }
  throw error;
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "23505"
  );
}

async function requireOwnedHolds(
  eventId: number,
  seatIds: number[],
  sessionId: string,
) {
  const holds = await getHolds(eventId, seatIds);
  const missingHold = seatIds.some(
    (seatId) => holds.get(seatId)?.sessionId !== sessionId,
  );
  if (missingHold) {
    throw new HttpError(409, "all seats must be held by this session before booking");
  }
}

bookingsRouter.post(
  "/",
  rateLimit({ prefix: "bookings", max: 60, failClosed: true }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    const sessionId = readSessionId(req, true)!;
    const idempotencyKey = readIdempotencyKey(req);
    const seatIds = parseSeatIds(req.body?.seatIds);
    const hash = hashBookingRequest(eventId, sessionId, seatIds);

    const replay = await replayIfKeyUsed(idempotencyKey, hash, sessionId);
    if (replay) {
      res.status(200).json(replay);
      return;
    }

    await loadEvent(eventId);
    const seats = await loadEventSeats(eventId, seatIds);
    if (seats.some((seat) => seat.status === "BOOKED")) {
      const existing = await replayIfKeyUsed(idempotencyKey, hash, sessionId);
      if (existing) {
        res.status(200).json(existing);
        return;
      }
      throw new HttpError(409, "one or more seats are already booked");
    }

    try {
      await requireOwnedHolds(eventId, seatIds, sessionId);
      await refreshOwnedHolds(eventId, seatIds, sessionId);
    } catch (error) {
      const existing = await replayOrThrow(idempotencyKey, hash, sessionId, error);
      res.status(200).json(existing);
      return;
    }

    const totalCents = seats.reduce((sum, seat) => sum + seat.price_cents, 0);
    const client = await pool.connect();
    let committed = false;
    let released = false;

    try {
      await client.query("BEGIN");

      const locked = await client.query<{ id: string; status: string; price_cents: number }>(
        `SELECT id, status, price_cents
         FROM seats
         WHERE event_id = $1 AND id = ANY($2::bigint[])
         ORDER BY id
         FOR UPDATE`,
        [eventId, seatIds],
      );

      if (
        locked.rows.length !== seatIds.length ||
        locked.rows.some((seat) => seat.status !== "AVAILABLE")
      ) {
        throw new HttpError(409, "one or more seats are no longer available");
      }

      const lockedTotal = locked.rows.reduce((sum, seat) => sum + seat.price_cents, 0);
      if (lockedTotal !== totalCents) {
        throw new HttpError(409, "seat prices changed, retry booking");
      }

      await requireOwnedHolds(eventId, seatIds, sessionId);

      const inserted = await client.query<BookingRow>(
        `INSERT INTO bookings (event_id, user_id, idempotency_key, idempotency_hash, total_cents)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, event_id, user_id, total_cents, status, created_at, idempotency_hash`,
        [eventId, sessionId, idempotencyKey, hash, totalCents],
      );
      const booking = inserted.rows[0];

      for (const seatId of seatIds) {
        await client.query(
          `INSERT INTO booking_seats (booking_id, seat_id) VALUES ($1, $2)`,
          [booking.id, seatId],
        );
      }

      await client.query(
        `UPDATE seats SET status = 'BOOKED' WHERE id = ANY($1::bigint[])`,
        [seatIds],
      );

      await client.query("COMMIT");
      committed = true;

      try {
        await releaseOwnedHolds(eventId, seatIds, sessionId);
        await publishUpdate(eventId, { type: "BOOKED", seatIds });
      } catch (error) {
        console.error("booking committed but hold cleanup failed", error);
      }

      res.status(201).json(toBookingResponse(booking, seatIds));
    } catch (error) {
      if (!committed) {
        try {
          await client.query("ROLLBACK");
        } catch (rollbackError) {
          console.error("booking rollback failed", rollbackError);
        }
      }

      client.release();
      released = true;

      const existing = await replayOrThrow(idempotencyKey, hash, sessionId, error);
      res.status(200).json(existing);
    } finally {
      if (!released) {
        client.release();
      }
    }
  }),
);
