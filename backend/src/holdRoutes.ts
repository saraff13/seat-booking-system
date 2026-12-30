import { Router } from "express";
import { pool } from "./db.js";
import { MAX_SEATS_PER_HOLD } from "./env.js";
import { loadEvent, loadEventSeats } from "./events.js";
import {
  getHolds,
  holdSeats,
  publishUpdate,
  releaseOwnedHolds,
  releaseSeat,
} from "./holds.js";
import {
  asyncHandler,
  HttpError,
  parsePositiveInt,
  parseSeatIds,
  readSessionId,
} from "./http.js";
import { rateLimit } from "./security.js";

export const holdsRouter = Router({ mergeParams: true });

holdsRouter.post(
  "/",
  rateLimit({ prefix: "holds", max: 80, failClosed: true }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    const sessionId = readSessionId(req, true)!;
    const seatIds = parseSeatIds(req.body?.seatIds);

    if (seatIds.length > MAX_SEATS_PER_HOLD) {
      throw new HttpError(400, `you can hold at most ${MAX_SEATS_PER_HOLD} seats`);
    }

    await loadEvent(eventId);
    const seats = await loadEventSeats(eventId, seatIds);
    if (seats.some((seat) => seat.status === "BOOKED")) {
      throw new HttpError(409, "one or more seats are already booked");
    }

    const expiresAt = await holdSeats(eventId, seatIds, sessionId);
    await publishUpdate(eventId, {
      type: "HELD",
      seatIds,
      expiresAt,
    });

    res.status(201).json({ seatIds, expiresAt });
  }),
);

holdsRouter.delete(
  "/",
  rateLimit({ prefix: "release", max: 30, failClosed: true }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    const sessionId = readSessionId(req, true)!;
    await loadEvent(eventId);

    const seatIds = await ownedSeatIds(eventId, sessionId);
    const released = await releaseOwnedHolds(eventId, seatIds, sessionId);

    if (released.length > 0) {
      await publishUpdate(eventId, { type: "RELEASED", seatIds: released });
    }

    res.json({ seatIds: released });
  }),
);

holdsRouter.delete(
  "/:seatId",
  rateLimit({ prefix: "release", max: 30, failClosed: true }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    const seatId = parsePositiveInt(req.params.seatId, "seatId");
    const sessionId = readSessionId(req, true)!;

    await loadEvent(eventId);
    await loadEventSeats(eventId, [seatId]);

    const released = await releaseSeat(eventId, seatId, sessionId);
    if (!released) {
      throw new HttpError(409, "hold not found for this session");
    }

    await publishUpdate(eventId, { type: "RELEASED", seatIds: [seatId] });
    res.json({ seatIds: [seatId] });
  }),
);

async function ownedSeatIds(eventId: number, sessionId: string): Promise<number[]> {
  const seats = await pool.query<{ id: string }>(
    `SELECT id FROM seats WHERE event_id = $1`,
    [eventId],
  );
  const seatIds = seats.rows.map((seat) => Number(seat.id));
  const holds = await getHolds(eventId, seatIds);
  return seatIds.filter((seatId) => holds.get(seatId)?.sessionId === sessionId);
}
