INSERT INTO events (title, starts_at)
SELECT 'Weekend Premiere', NOW() + INTERVAL '7 days'
WHERE NOT EXISTS (
  SELECT 1 FROM events WHERE title = 'Weekend Premiere'
);

INSERT INTO seats (event_id, row_label, seat_number, price_cents)
SELECT
  e.id,
  CHR(65 + rows.n),
  seats.n,
  CASE
    WHEN rows.n < 3 THEN 35000
    WHEN rows.n < 7 THEN 25000
    ELSE 18000
  END
FROM events e
CROSS JOIN generate_series(0, 9) AS rows(n)
CROSS JOIN generate_series(1, 10) AS seats(n)
WHERE e.title = 'Weekend Premiere'
ON CONFLICT (event_id, row_label, seat_number) DO NOTHING;
