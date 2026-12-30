CREATE TABLE events (
  id         BIGSERIAL PRIMARY KEY,
  title      TEXT NOT NULL,
  starts_at  TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE seats (
  id          BIGSERIAL PRIMARY KEY,
  event_id    BIGINT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  row_label   VARCHAR(8) NOT NULL,
  seat_number INT NOT NULL CHECK (seat_number > 0),
  price_cents INT NOT NULL CHECK (price_cents > 0),
  status      VARCHAR(16) NOT NULL DEFAULT 'AVAILABLE'
              CHECK (status IN ('AVAILABLE', 'BOOKED')),
  UNIQUE (event_id, row_label, seat_number)
);

CREATE TABLE bookings (
  id                BIGSERIAL PRIMARY KEY,
  event_id          BIGINT NOT NULL REFERENCES events(id),
  user_id           TEXT NOT NULL,
  idempotency_key   VARCHAR(128) UNIQUE NOT NULL,
  idempotency_hash  TEXT NOT NULL,
  total_cents       INT NOT NULL CHECK (total_cents > 0),
  status            VARCHAR(16) NOT NULL DEFAULT 'CONFIRMED'
                    CHECK (status IN ('CONFIRMED')),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE booking_seats (
  booking_id BIGINT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  seat_id    BIGINT UNIQUE NOT NULL REFERENCES seats(id),
  PRIMARY KEY (booking_id, seat_id)
);

CREATE INDEX idx_seats_event ON seats (event_id, row_label, seat_number);
CREATE INDEX idx_bookings_user ON bookings (user_id, created_at DESC);
