-- Seed data for `pnpm demo:sqlite`.
--
-- `column_types` mixes SQLite declared types whose affinity differs from what
-- was written (`datetime` -> NUMERIC, `varchar(255)` -> TEXT), types whose
-- affinity matches (`integer`, `text`, `blob`), a mixed-case declared type and
-- an untyped column, so the grid header labels can be checked by eye.
CREATE TABLE column_types (
  id INTEGER PRIMARY KEY,
  created_at datetime,
  birthday date,
  is_active boolean,
  email varchar(255),
  price decimal(10,2),
  quantity integer,
  notes text,
  avatar blob,
  anything,
  updated_at DateTime
);

INSERT INTO column_types
  (created_at, birthday, is_active, email, price, quantity, notes, avatar, anything, updated_at)
VALUES
  ('2026-01-15 09:30:00', '1990-04-12', 1, 'ada@example.com', 19.99, 3, 'First order', X'CAFE', 'free-form', '2026-02-01 12:00:00'),
  ('2026-02-20 14:05:00', '1985-11-02', 0, 'grace@example.com', 5.50, 10, NULL, NULL, 42, '2026-02-21 08:15:00'),
  ('2026-03-03 18:45:00', NULL, 1, 'linus@example.com', 120.00, 1, 'Gift wrap', X'BEEF', NULL, NULL);
