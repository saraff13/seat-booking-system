import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  confirmBooking,
  fetchEvents,
  fetchSeatMap,
  formatPrice,
  holdSeats,
  releaseAllHolds,
  releaseSeat,
  type Seat,
} from "./api";
import { getSessionId } from "./session";

type PendingBooking = {
  eventId: number;
  seatIds: number[];
  key: string;
};

function seatClass(seat: Seat): string {
  if (seat.status === "BOOKED") return "seat booked";
  if (seat.heldByMe) return "seat mine";
  if (seat.status === "HELD") return "seat held";
  return "seat available";
}

function remainingLabel(expiresAt: string | null, now: number): string | null {
  if (!expiresAt) return null;
  const seconds = Math.max(0, Math.ceil((new Date(expiresAt).getTime() - now) / 1000));
  const minutes = Math.floor(seconds / 60);
  const rest = String(seconds % 60).padStart(2, "0");
  return `${minutes}:${rest}`;
}

function readPendingBooking(): PendingBooking | null {
  const raw = sessionStorage.getItem("seat-booking-pending");
  if (!raw) return null;
  try {
    const pending = JSON.parse(raw) as PendingBooking;
    if (
      typeof pending.eventId !== "number" ||
      !Array.isArray(pending.seatIds) ||
      pending.seatIds.length === 0 ||
      typeof pending.key !== "string"
    ) {
      sessionStorage.removeItem("seat-booking-pending");
      return null;
    }
    return pending;
  } catch {
    sessionStorage.removeItem("seat-booking-pending");
    return null;
  }
}

export default function App() {
  const queryClient = useQueryClient();
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [bookingId, setBookingId] = useState<number | null>(null);
  const [pendingBooking, setPendingBooking] = useState<PendingBooking | null>(null);
  const bookingKeyRef = useRef<string | null>(null);
  const pendingSeatIdsRef = useRef<number[] | null>(null);
  const recoveredPendingRef = useRef(false);

  const eventsQuery = useQuery({
    queryKey: ["events"],
    queryFn: fetchEvents,
  });
  const eventId = eventsQuery.data?.events[0]?.id ?? null;

  const seatsQuery = useQuery({
    queryKey: ["seats", eventId],
    queryFn: () => fetchSeatMap(eventId!),
    enabled: eventId !== null,
    refetchInterval: 30_000,
  });

  const myHolds = useMemo(
    () => seatsQuery.data?.seats.filter((seat) => seat.heldByMe) ?? [],
    [seatsQuery.data],
  );
  const holdExpiry = myHolds.reduce<string | null>((earliest, seat) => {
    if (!seat.expiresAt) return earliest;
    if (!earliest || seat.expiresAt < earliest) return seat.expiresAt;
    return earliest;
  }, null);
  const holdSignature = myHolds
    .map((seat) => seat.id)
    .sort((a, b) => a - b)
    .join(",");
  const checkoutSeats = pendingBooking
    ? (seatsQuery.data?.seats.filter((seat) =>
        pendingBooking.seatIds.includes(seat.id),
      ) ?? [])
    : myHolds;
  const totalCents = checkoutSeats.reduce((sum, seat) => sum + seat.priceCents, 0);

  useEffect(() => {
    if (pendingSeatIdsRef.current) return;
    bookingKeyRef.current = null;
  }, [holdSignature]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!holdExpiry) return;
    if (new Date(holdExpiry).getTime() > now) return;
    void queryClient.invalidateQueries({ queryKey: ["seats", eventId] });
  }, [eventId, holdExpiry, now, queryClient]);

  useEffect(() => {
    if (eventId === null) return;

    const source = new EventSource(
      `/api/events/${eventId}/stream?sessionId=${encodeURIComponent(getSessionId())}`,
    );

    const refresh = () => {
      void queryClient.invalidateQueries({ queryKey: ["seats", eventId] });
    };

    source.addEventListener("seat", refresh);
    source.addEventListener("ready", refresh);
    source.onerror = refresh;

    return () => source.close();
  }, [eventId, queryClient]);

  const holdMutation = useMutation({
    mutationFn: (seatId: number) => holdSeats(eventId!, [seatId]),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["seats", eventId] }),
    onError: (error) => {
      setToast(error instanceof ApiError ? error.message : "Could not hold seat");
      void queryClient.invalidateQueries({ queryKey: ["seats", eventId] });
    },
  });

  const releaseMutation = useMutation({
    mutationFn: (seatId: number) => releaseSeat(eventId!, seatId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["seats", eventId] }),
    onError: (error) => {
      setToast(error instanceof ApiError ? error.message : "Could not release seat");
    },
  });

  const bookMutation = useMutation({
    mutationFn: () => {
      if (!bookingKeyRef.current) {
        bookingKeyRef.current = crypto.randomUUID();
      }
      const seatIds =
        pendingSeatIdsRef.current ?? myHolds.map((seat) => seat.id);
      pendingSeatIdsRef.current = seatIds;
      const pending = {
        eventId: eventId!,
        seatIds,
        key: bookingKeyRef.current,
      };
      sessionStorage.setItem("seat-booking-pending", JSON.stringify(pending));
      setPendingBooking(pending);
      return confirmBooking(eventId!, seatIds, bookingKeyRef.current);
    },
    onSuccess: (booking) => {
      bookingKeyRef.current = null;
      pendingSeatIdsRef.current = null;
      sessionStorage.removeItem("seat-booking-pending");
      setPendingBooking(null);
      setBookingId(booking.id);
      setToast(null);
      void queryClient.invalidateQueries({ queryKey: ["seats", eventId] });
    },
    onError: (error) => {
      const definiteFailure =
        error instanceof ApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 429;
      if (definiteFailure) {
        pendingSeatIdsRef.current = null;
        sessionStorage.removeItem("seat-booking-pending");
        setPendingBooking(null);
      }
      setToast(error instanceof ApiError ? error.message : "Could not confirm booking");
      void queryClient.invalidateQueries({ queryKey: ["seats", eventId] });
    },
  });

  useEffect(() => {
    if (eventId === null || recoveredPendingRef.current) return;
    recoveredPendingRef.current = true;
    if (bookingId !== null) return;
    const pending = readPendingBooking();
    if (!pending || pending.eventId !== eventId) return;
    bookingKeyRef.current = pending.key;
    pendingSeatIdsRef.current = pending.seatIds;
    setPendingBooking(pending);
    bookMutation.mutate();
  }, [bookMutation, bookingId, eventId]);

  function onSeatClick(seat: Seat) {
    if (eventId === null || seat.status === "BOOKED" || pendingBooking) return;
    if (seat.status === "HELD" && !seat.heldByMe) {
      setToast("That seat is held by someone else.");
      return;
    }
    if (seat.heldByMe) {
      releaseMutation.mutate(seat.id);
      return;
    }
    if (myHolds.length >= 8) {
      setToast("You can hold at most 8 seats.");
      return;
    }
    holdMutation.mutate(seat.id);
  }

  const rows = useMemo(() => {
    const grouped = new Map<string, Seat[]>();
    for (const seat of seatsQuery.data?.seats ?? []) {
      const list = grouped.get(seat.rowLabel) ?? [];
      list.push(seat);
      grouped.set(seat.rowLabel, list);
    }
    return [...grouped.entries()];
  }, [seatsQuery.data]);

  return (
    <main className="page">
      <header>
        <p className="eyebrow">Weekend project</p>
        <h1>{seatsQuery.data?.event.title ?? "Seat Booking"}</h1>
        <p className="lede">
          Pick seats to hold them for 5 minutes. Open an Incognito window to try a
          second user.
        </p>
      </header>

      {toast ? (
        <p className="toast" role="status">
          {toast}
          <button type="button" onClick={() => setToast(null)}>
            Dismiss
          </button>
        </p>
      ) : null}

      {bookingId ? (
        <p className="success">Booking confirmed. Reference #{bookingId}.</p>
      ) : null}

      <section className="stage">SCREEN</section>

      <section className="map" aria-label="Seat map">
        {seatsQuery.isLoading ? <p>Loading seats…</p> : null}
        {rows.map(([rowLabel, seats]) => (
          <div className="row" key={rowLabel}>
            <span className="row-label">{rowLabel}</span>
            {seats.map((seat) => (
              <button
                key={seat.id}
                type="button"
                className={seatClass(seat)}
                onClick={() => onSeatClick(seat)}
                disabled={
                  seat.status === "BOOKED" ||
                  holdMutation.isPending ||
                  pendingBooking !== null
                }
                aria-label={`Seat ${seat.rowLabel}${seat.seatNumber}`}
              >
                {seat.seatNumber}
              </button>
            ))}
          </div>
        ))}
      </section>

      <ul className="legend">
        <li><span className="seat available" /> Available</li>
        <li><span className="seat mine" /> My hold</li>
        <li><span className="seat held" /> Held by others</li>
        <li><span className="seat booked" /> Booked</li>
      </ul>

      <section className="checkout">
        <div>
          <h2>Your holds</h2>
          {checkoutSeats.length === 0 ? (
            <p className="hint">No seats held yet.</p>
          ) : (
            <p>
              {checkoutSeats
                .map((seat) => `${seat.rowLabel}${seat.seatNumber}`)
                .join(", ")}{" "}
              · {formatPrice(totalCents)}
            </p>
          )}
          {pendingBooking ? (
            <p className="hint">Seat selection is locked until this booking finishes.</p>
          ) : holdExpiry ? (
            <p className="timer">Hold expires in {remainingLabel(holdExpiry, now)}</p>
          ) : null}
        </div>
        <div className="actions">
          <button
            type="button"
            className="secondary"
            disabled={myHolds.length === 0 || pendingBooking !== null}
            onClick={() => {
              if (eventId !== null) {
                void releaseAllHolds(eventId).then(() =>
                  queryClient.invalidateQueries({ queryKey: ["seats", eventId] }),
                );
              }
            }}
          >
            Release all
          </button>
          <button
            type="button"
            disabled={
              (myHolds.length === 0 && pendingBooking === null) ||
              bookMutation.isPending
            }
            onClick={() => bookMutation.mutate()}
          >
            {bookMutation.isPending
              ? "Booking…"
              : pendingBooking
                ? "Retry booking"
                : "Confirm booking"}
          </button>
        </div>
      </section>
    </main>
  );
}
