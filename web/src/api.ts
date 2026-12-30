import { getSessionId } from "./session";

export type SeatStatus = "AVAILABLE" | "HELD" | "BOOKED";

export type Seat = {
  id: number;
  rowLabel: string;
  seatNumber: number;
  priceCents: number;
  status: SeatStatus;
  heldByMe: boolean;
  expiresAt: string | null;
};

export type SeatMap = {
  event: {
    id: number;
    title: string;
    startsAt: string;
  };
  seats: Seat[];
};

export type Booking = {
  id: number;
  eventId: number;
  seatIds: number[];
  totalCents: number;
  status: string;
  createdAt: string;
};

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function parseError(response: Response): Promise<never> {
  let message = `Request failed with ${response.status}`;
  try {
    const body = (await response.json()) as { error?: string };
    if (body.error) {
      message = body.error;
    }
  } catch {
    // Keep the fallback message when the body is empty.
  }
  throw new ApiError(message, response.status);
}

function sessionHeaders(): HeadersInit {
  return {
    "Content-Type": "application/json",
    "X-Session-Id": getSessionId(),
  };
}

export async function fetchSeatMap(eventId: number): Promise<SeatMap> {
  const response = await fetch(`/api/events/${eventId}/seats`, {
    headers: { "X-Session-Id": getSessionId() },
  });
  if (!response.ok) {
    await parseError(response);
  }
  return response.json() as Promise<SeatMap>;
}

export async function fetchEvents(): Promise<{ events: { id: number; title: string }[] }> {
  const response = await fetch("/api/events");
  if (!response.ok) {
    await parseError(response);
  }
  return response.json() as Promise<{ events: { id: number; title: string }[] }>;
}

export async function holdSeats(eventId: number, seatIds: number[]) {
  const response = await fetch(`/api/events/${eventId}/holds`, {
    method: "POST",
    headers: sessionHeaders(),
    body: JSON.stringify({ seatIds }),
  });
  if (!response.ok) {
    await parseError(response);
  }
  return response.json() as Promise<{ seatIds: number[]; expiresAt: string }>;
}

export async function releaseSeat(eventId: number, seatId: number) {
  const response = await fetch(`/api/events/${eventId}/holds/${seatId}`, {
    method: "DELETE",
    headers: { "X-Session-Id": getSessionId() },
  });
  if (!response.ok) {
    await parseError(response);
  }
}

export async function releaseAllHolds(eventId: number) {
  const response = await fetch(`/api/events/${eventId}/holds`, {
    method: "DELETE",
    headers: { "X-Session-Id": getSessionId() },
  });
  if (!response.ok) {
    await parseError(response);
  }
}

export async function confirmBooking(
  eventId: number,
  seatIds: number[],
  idempotencyKey: string,
): Promise<Booking> {
  const response = await fetch(`/api/events/${eventId}/bookings`, {
    method: "POST",
    headers: {
      ...sessionHeaders(),
      "Idempotency-Key": idempotencyKey,
    },
    body: JSON.stringify({ seatIds }),
  });
  if (!response.ok) {
    await parseError(response);
  }
  return response.json() as Promise<Booking>;
}

export function formatPrice(cents: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(cents / 100);
}
