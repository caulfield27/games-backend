-- Baseline: the users table already exists in deployed databases (it was
-- created by hand before migrations were introduced). This mirrors its real
-- shape; IF NOT EXISTS lets the chain run on an empty database and makes the
-- migration a no-op everywhere else.
CREATE TABLE IF NOT EXISTS users (
  id         SERIAL PRIMARY KEY,
  username   TEXT NOT NULL,
  email      TEXT,
  password   TEXT NOT NULL,
  avatar     TEXT,
  created_at DATE DEFAULT CURRENT_DATE,
  updated_at DATE
);
