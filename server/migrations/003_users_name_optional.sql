-- The JWT signup (ECO-2) collects only email and password, so `name` becomes
-- optional. Expand-only: code that still writes a name keeps working.
ALTER TABLE users ALTER COLUMN name DROP NOT NULL;
