-- Server-side sessions for the cookie-based auth (`sid` cookie).
-- Created only if missing, so databases from the earlier node-pg-migrate setup adopt it as-is.

CREATE TABLE IF NOT EXISTS sessions (
  -- Hash of the session token; the raw token is only ever held by the client.
  id_hash    bytea       PRIMARY KEY,
  user_id    uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions (expires_at);
