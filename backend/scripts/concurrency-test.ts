const API = process.env.API_URL ?? "http://localhost:3001";
const PARALLEL = 20;
const BOOKING_PARALLEL = 12;

type Seat = {
  id: number;
  status: string;
  rowLabel: string;
  seatNumber: number;
};

function sessionId() {
  return crypto.randomUUID();
}

async function request(
  path: string,
  options: {
    method?: string;
    sessionId?: string;
    idempotencyKey?: string;
    body?: unknown;
  } = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.sessionId) {
    headers["X-Session-Id"] = options.sessionId;
  }
  if (options.idempotencyKey) {
    headers["Idempotency-Key"] = options.idempotencyKey;
  }
  const response = await fetch(`${API}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const text = await response.text();
  const payload = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  return { status: response.status, payload };
}

async function loadSeats(eventId: number): Promise<Seat[]> {
  const response = await request(`/api/events/${eventId}/seats`);
  if (response.status !== 200) {
    throw new Error(`failed to load seats: ${response.status}`);
  }
  return (response.payload.seats as Seat[]) ?? [];
}

function label(seat: Seat) {
  return `${seat.rowLabel}${seat.seatNumber}`;
}

async function main() {
  const events = await request("/api/events");
  if (events.status !== 200) {
    throw new Error(`failed to list events: ${events.status}`);
  }
  const eventId = (events.payload.events as { id: number }[])[0]?.id;
  if (!eventId) {
    throw new Error("no seeded event found");
  }

  const seats = await loadSeats(eventId);
  const holdTarget = seats.find((seat) => seat.status === "AVAILABLE");
  if (!holdTarget) {
    throw new Error("no available seat to test holds");
  }

  const holdAttempts = await Promise.all(
    Array.from({ length: PARALLEL }, () =>
      request(`/api/events/${eventId}/holds`, {
        method: "POST",
        sessionId: sessionId(),
        body: { seatIds: [holdTarget.id] },
      }),
    ),
  );
  const holdWins = holdAttempts.filter((attempt) => attempt.status === 201).length;
  const holdConflicts = holdAttempts.filter((attempt) => attempt.status === 409).length;
  console.log(
    `hold ${label(holdTarget)}: ${holdWins} success, ${holdConflicts} conflict, statuses=${holdAttempts.map((attempt) => attempt.status).join(",")}`,
  );
  if (holdWins !== 1 || holdConflicts !== PARALLEL - 1) {
    throw new Error("expected exactly one successful hold");
  }

  const afterHolds = await loadSeats(eventId);
  const bookingSeat = afterHolds.find((seat) => seat.status === "AVAILABLE");
  if (!bookingSeat) {
    throw new Error("no available seat to test bookings");
  }

  const bookingSession = sessionId();
  const held = await request(`/api/events/${eventId}/holds`, {
    method: "POST",
    sessionId: bookingSession,
    body: { seatIds: [bookingSeat.id] },
  });
  if (held.status !== 201) {
    throw new Error(`failed to hold booking seat: ${held.status}`);
  }

  const bookingAttempts = await Promise.all(
    Array.from({ length: BOOKING_PARALLEL }, () =>
      request(`/api/events/${eventId}/bookings`, {
        method: "POST",
        sessionId: bookingSession,
        idempotencyKey: `book-${crypto.randomUUID()}`,
        body: { seatIds: [bookingSeat.id] },
      }),
    ),
  );
  const bookingWins = bookingAttempts.filter((attempt) => attempt.status === 201).length;
  const bookingConflicts = bookingAttempts.filter((attempt) => attempt.status === 409).length;
  console.log(
    `book ${label(bookingSeat)}: ${bookingWins} success, ${bookingConflicts} conflict, statuses=${bookingAttempts.map((attempt) => attempt.status).join(",")}`,
  );
  if (bookingWins !== 1 || bookingConflicts !== BOOKING_PARALLEL - 1) {
    throw new Error("expected exactly one successful booking");
  }

  const replaySeats = await loadSeats(eventId);
  const replaySeat = replaySeats.find((seat) => seat.status === "AVAILABLE");
  if (!replaySeat) {
    throw new Error("no available seat to test idempotent booking");
  }
  const replaySession = sessionId();
  const replayKey = `replay-${crypto.randomUUID()}`;
  const replayHeld = await request(`/api/events/${eventId}/holds`, {
    method: "POST",
    sessionId: replaySession,
    body: { seatIds: [replaySeat.id] },
  });
  if (replayHeld.status !== 201) {
    throw new Error(`failed to hold replay seat: ${replayHeld.status}`);
  }
  const replayAttempts = await Promise.all(
    Array.from({ length: BOOKING_PARALLEL }, () =>
      request(`/api/events/${eventId}/bookings`, {
        method: "POST",
        sessionId: replaySession,
        idempotencyKey: replayKey,
        body: { seatIds: [replaySeat.id] },
      }),
    ),
  );
  const ids = new Set(
    replayAttempts
      .filter((attempt) => attempt.status === 200 || attempt.status === 201)
      .map((attempt) => String(attempt.payload.id)),
  );
  console.log(
    `replay ${label(replaySeat)}: statuses=${replayAttempts.map((attempt) => attempt.status).join(",")} bookingIds=${[...ids].join(",")}`,
  );
  if (
    replayAttempts.some((attempt) => attempt.status !== 200 && attempt.status !== 201) ||
    ids.size !== 1
  ) {
    throw new Error("same idempotency key should replay one booking");
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
