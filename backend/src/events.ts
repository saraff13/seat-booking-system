import { Router } from "express";
import { pool } from "./db.js";
import { getHolds } from "./holds.js";
import {
  asyncHandler,
  HttpError,
  parsePositiveInt,
  readSessionId,
} from "./http.js";
import { rateLimit } from "./security.js";

export const eventsRouter = Router();

type EventRow = {
  id: string;
  title: string;
  starts_at: Date;
};

type SeatRow = {
  id: string;
  row_label: string;
  seat_number: number;
  price_cents: number;
  status: "AVAILABLE" | "BOOKED";
};

eventsRouter.get(
  "/",
  rateLimit({ prefix: "events", max: 60, failClosed: false }),
  asyncHandler(async (_req, res) => {
    const events = await pool.query<EventRow>(
      `SELECT id, title, starts_at FROM events ORDER BY starts_at ASC`,
    );

    const payload = [];
    for (const event of events.rows) {
      const eventId = Number(event.id);
      const seats = await pool.query<{ id: string; status: string }>(
        `SELECT id, status FROM seats WHERE event_id = $1`,
        [eventId],
      );
      const seatIds = seats.rows.map((seat) => Number(seat.id));
      const holds = await getHolds(eventId, seatIds);
      const booked = seats.rows.filter((seat) => seat.status === "BOOKED").length;
      const held = seats.rows.filter(
        (seat) => seat.status !== "BOOKED" && holds.has(Number(seat.id)),
      ).length;

      payload.push({
        id: eventId,
        title: event.title,
        startsAt: event.starts_at.toISOString(),
        totalSeats: seats.rows.length,
        availableSeats: seats.rows.length - booked - held,
      });
    }

    res.json({ events: payload });
  }),
);

eventsRouter.get(
  "/:eventId/seats",
  rateLimit({ prefix: "seats", max: 120, failClosed: false }),
  asyncHandler(async (req, res) => {
    const eventId = parsePositiveInt(req.params.eventId, "eventId");
    const sessionId = readSessionId(req, false);
    const event = await loadEvent(eventId);

    const seats = await pool.query<SeatRow>(
      `SELECT id, row_label, seat_number, price_cents, status
       FROM seats
       WHERE event_id = $1
       ORDER BY row_label, seat_number`,
      [eventId],
    );

    const holds = await getHolds(
      eventId,
      seats.rows.map((seat) => Number(seat.id)),
    );

    res.json({
      event: {
        id: eventId,
        title: event.title,
        startsAt: event.starts_at.toISOString(),
      },
      seats: seats.rows.map((seat) => {
        const seatId = Number(seat.id);
        const hold = holds.get(seatId);
        const booked = seat.status === "BOOKED";
        return {
          id: seatId,
          rowLabel: seat.row_label,
          seatNumber: seat.seat_number,
          priceCents: seat.price_cents,
          status: booked ? "BOOKED" : hold ? "HELD" : "AVAILABLE",
          heldByMe: Boolean(hold && sessionId && hold.sessionId === sessionId),
          expiresAt: !booked && hold ? hold.expiresAt : null,
        };
      }),
    });
  }),
);

export async function loadEvent(eventId: number): Promise<EventRow> {
  const result = await pool.query<EventRow>(
    `SELECT id, title, starts_at FROM events WHERE id = $1`,
    [eventId],
  );
  const event = result.rows[0];
  if (!event) {
    throw new HttpError(404, "event not found");
  }
  return event;
}

export async function loadEventSeats(eventId: number, seatIds: number[]) {
  const result = await pool.query<SeatRow>(
    `SELECT id, row_label, seat_number, price_cents, status
     FROM seats
     WHERE event_id = $1 AND id = ANY($2::bigint[])
     ORDER BY id`,
    [eventId, seatIds],
  );

  if (result.rows.length !== seatIds.length) {
    throw new HttpError(400, "one or more seats do not belong to this event");
  }

  return result.rows;
}
