-- Accounts and JWT refresh tokens.
--
-- Every statement is safe to run on a database created by the earlier
-- node-pg-migrate setup (where `users` already exists with a text email), so
-- existing environments adopt this migration without losing data.

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA public;

CREATE TABLE IF NOT EXISTS users (
  id            uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  email         citext      NOT NULL,
  -- Required by the session-based signup; keep it until that flow is retired.
  name          text        NOT NULL,
  password_hash text        NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Older databases: email was text with a lower-case check. citext makes the
-- unique index case-insensitive by itself, which also makes that check a no-op.
ALTER TABLE users ALTER COLUMN email TYPE citext;
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_lowercase;

CREATE UNIQUE INDEX IF NOT EXISTS users_email_key ON users (email);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  -- The token's `jti`.
  id          uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid        NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  -- Every token issued by rotating one login shares a family; reuse of a
  -- revoked token revokes the whole family.
  family_id   uuid        NOT NULL,
  -- SHA-256 of the opaque token; the raw token is only ever held by the client.
  token_hash  bytea       NOT NULL,
  expires_at  timestamptz NOT NULL,
  revoked_at  timestamptz,
  replaced_by uuid        REFERENCES refresh_tokens (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT refresh_tokens_token_hash_key UNIQUE (token_hash),
  CONSTRAINT refresh_tokens_token_hash_sha256 CHECK (octet_length(token_hash) = 32)
);

CREATE INDEX IF NOT EXISTS refresh_tokens_user_id_idx ON refresh_tokens (user_id);
CREATE INDEX IF NOT EXISTS refresh_tokens_family_id_idx ON refresh_tokens (family_id);
