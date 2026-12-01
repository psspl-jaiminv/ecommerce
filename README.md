# React + TypeScript + Vite

## Web app

The React app in `src/` is the sign-up, log-in and home UI for the [auth API](#api-endpoints). Run it together with the API with `npm run dev` (see [Setup](#setup)); Vite proxies `/api` to the API, so the `rt` refresh cookie stays same-origin.

### Preview locally

From a fresh clone to signing up in a browser (needs Node.js 22+ and Docker):

```sh
npm install
cp .env.example .env
openssl rand -base64 48     # paste the output into .env as JWT_SECRET=...
npm run db:up               # postgres on 127.0.0.1:5432 with the `app` and `app_test` databases
npm run db:migrate
npm run dev                 # web app on http://localhost:5173, API on :3001
```

Then open <http://localhost:5173/signup>.

- **Port 5432 taken?** Start the database on another host port, e.g. `POSTGRES_PORT=55433 npm run db:up` (or set `POSTGRES_PORT` in `.env`), and change the port in both `DATABASE_URL` and `TEST_DATABASE_URL` in `.env` to match, before `npm run db:migrate`.
- **Port 5173 taken?** `npm run dev` stops with a "Port 5173 is already in use" error rather than picking another port. Set `WEB_PORT` (e.g. `WEB_PORT=5180`) and `APP_ORIGIN=http://localhost:5180` in `.env`; the two must name the same port, or signup and login fail with `403 CSRF_REJECTED`.
- **Production build:** `npm run build && npm run preview` serves the built client from `dist/` on the same `WEB_PORT`, with the same `/api` proxy, so run the API alongside it (`npm run dev:server`, or `npm run start:server` after the build). `curl localhost:${WEB_PORT:-5173}/api/health` returns `{"status":"ok"}` through either server. Both use `WEB_PORT`, so the same `APP_ORIGIN` works for dev and preview.

#### Smoke checklist

Run this in a real browser after a change to the auth flow, with the API and database running. Use a fresh email each time.

1. **Sign up:** at `/signup`, submit a new email and a password of 8+ characters. You land on `/` and see "Signed in as {email}".
2. **Reload stays signed in:** reload `/`. A spinner shows briefly, then the same page, still signed in (silent refresh through the `rt` cookie).
3. **Log out:** click **Log out**. You land on `/login`.
4. **Protected route when signed out:** open `/` directly. You are redirected to `/login`.
5. **Wrong password:** log in with the same email and a wrong password. "Invalid email or password" appears in the form and you stay on `/login`.
6. **Log in:** log in with the right password. You land on `/` and see your email.
7. **Guest route when signed in:** open `/login` (or `/signup`) directly. You are redirected to `/`.

### Pages

| Route     | Who can see it | What it does |
| --------- | -------------- | ------------ |
| `/`       | signed-in users | Shows "Signed in as {email}" and a **Log out** button that ends the session and returns to `/login` |
| `/login`  | signed-out users | Email + password form; links to `/signup` |
| `/signup` | signed-out users | Email + password form; links to `/login` |
| anything else | everyone | Redirects to `/` |

### User flow

1. **Sign up** at `/signup` with an email and a password (8–128 characters). The API answers with the user and an access token and sets the `rt` refresh cookie; the app lands on `/` and shows the email.
2. **Log in** at `/login`. Signed-out visitors to a protected page are sent here, and the page they asked for (path, query and hash) is kept in router state, so after logging in they return to it instead of `/`.
3. **Reload:** the access token lives only in memory, so a reload loses it. On start the app shows a spinner, calls `POST /api/auth/refresh` (the browser sends the `HttpOnly` cookie), stores the new access token, then calls `GET /api/auth/me` with it. If either fails the user is treated as signed out. No token is ever written to `localStorage`, `sessionStorage` or a readable cookie.
4. **Expired access token** (15 minutes): any API call that gets a `401` triggers one refresh and is retried once with the new token. Concurrent `401`s share a single refresh, and refreshes are serialised across tabs with the Web Locks API, because the server treats two parallel refreshes as token theft and revokes the session. If the server answers the refresh with any error status, the token is dropped and the app returns to `/login`; a network failure during refresh leaves the session alone. Note that this includes `429 RATE_LIMITED` and `5xx` responses, so hitting `REFRESH_RATE_LIMIT_MAX` or a short API outage (e.g. a `502` from a proxy during a deploy) signs the user out even though their `rt` cookie may still be valid. In browsers without the Web Locks API the refresh runs without the cross-tab lock, so only requests within one tab are deduplicated.
5. **Log out** from `/`: `POST /api/auth/logout` revokes the refresh token and clears the cookie, the in-memory token is dropped, and the app goes to `/login`. Visiting `/` afterwards redirects to `/login`. If logout fails (e.g. offline), the user stays signed in and sees an error, because the server session still exists.

Signed-in visitors to `/login` or `/signup` are sent on to `/` (or to the saved `from` page, if it is an app path other than `/login` or `/signup`).

**Releasing:** deploy this web client together with the JWT auth API. The previous client used the cookie-session contract, so against the new API a reload signs the user out and logout fails with `403`. Deploying both ends every existing `sid` session once, and users must log in again.

### Forms and errors

- Inputs are validated in the browser with the same rules and messages as the server (`src/auth/validation.ts` mirrors `server/src/auth/schemas.ts`; change both together): a valid email of at most 254 characters, and a password of 8–128 characters at signup (1–128 at login, like the server). Invalid input shows an error under the field and focuses it, and nothing is sent.
- Email is trimmed and lower-cased before it is sent. Passwords are sent as typed.
- The UI owns the wording of the common auth errors (`src/forms/errorMessages.ts`): `401 INVALID_CREDENTIALS` shows "Invalid email or password", `409 EMAIL_TAKEN` shows "An account with this email already exists" under Email, and `429 RATE_LIMITED` shows "Too many attempts, try again later". Server field errors (`400 VALIDATION_ERROR`) appear under their fields. Everything else (network failures, unexpected responses) is shown in a `role="alert"` region at the top of the form.
- Accessibility: every input has a `<label>`, `aria-invalid` and `aria-describedby` pointing at its error (and hint), and the autocomplete hints `email`, `current-password` (login) and `new-password` (signup). The submit button is disabled while a request is in flight.

### Code layout

| Path | Purpose |
| ---- | ------- |
| `src/api/tokenStore.ts` | The in-memory access-token store. |
| `src/api/client.ts` | `createApiClient()` and the app-wide `apiClient`: a `fetch` wrapper that never throws and returns `Result<T>` (`{ ok: true, data }` or `{ ok: false, error: { code, message, fields? } }`). It sends `credentials: 'include'`, `X-Requested-With: fetch` and, unless `auth: 'none'`, `Authorization: Bearer`; on a `401` it refreshes once (deduplicated, under a cross-tab lock) and retries. `onSessionExpired()` reports a rejected refresh. Network failures become `NETWORK_ERROR`, off-contract responses `UNEXPECTED_RESPONSE`, and `INTERNAL_ERROR` details are replaced by a generic message. Every non-GET request sends `Content-Type: application/json`, which the server's CSRF guard requires. |
| `src/api/auth.ts` | `createAuthApi(client)` / `authApi`: `signup`, `login` (store the returned access token), `logout` (drops it), `refresh`, `me`, and the `PublicUser`, `SignupInput`, `LoginInput` types. Login and signup use `auth: 'none'`, so a wrong password never triggers a refresh. |
| `src/auth/` | `AuthProvider` (state: `loading`, `authenticated` with `user`, or `anonymous`; silent refresh on mount), `useAuth()`, the `ProtectedRoute` and `GuestRoute` layout routes, and `redirect.ts` (the saved `from` location). |
| `src/forms/` | `useForm` (validate locally, submit, place server errors under fields or in the alert; `fieldForErrorCode` and `messageForErrorCode` options) and the auth error copy. |
| `src/components/` | `FormField` (labelled input with error and hint wiring), `AuthCard` (the centred card layout) and the loading spinner. |
| `src/pages/` | `LoginPage`, `SignupPage`, `HomePage`. Login and signup do not navigate themselves: `GuestRoute` moves the user on once the session exists. |
| `src/main.tsx`, `src/App.tsx` | `main.tsx` mounts `BrowserRouter` and `AuthProvider`; `App.tsx` is only the route table. |
| `config/` | Helpers for `vite.config.ts`, tested in the `config` Vitest project: `webPort.ts` (parses `WEB_PORT`), `restartOnInstall.ts` (dev-only plugin that restarts Vite after an npm install, see Troubleshooting) and `envExample.test.ts` (keeps `.env.example` in sync with the Configuration table). |

Routing uses `react-router` v7, which now contains everything `react-router-dom` used to (the latter is only a re-export), so no separate `react-router-dom` dependency is installed.

Styling is plain CSS (`src/index.css`, `src/App.css`).

### Web tests

`npm run test:web` runs `src/**/*.test.{ts,tsx}` in jsdom with Testing Library (setup in `src/test/setup.ts`). No database is needed. Tests do not mock modules:

- `createApiClient({ fetch, tokens, lock })` takes a mocked `fetch`, so `src/api/*.test.ts` cover the refresh-and-retry logic, refresh deduplication and token handling directly.
- `AuthProvider` accepts an optional `api` prop. `renderApp(route, api)` from `src/test/renderApp.tsx` renders the whole app in a `MemoryRouter` against `createFakeAuthApi()` (signed out) or `createSignedInAuthApi()` (valid refresh cookie); stub calls per test, and call `api.expireSession()` to simulate a rejected refresh. Use `deferred()` to hold a request open and check in-flight states.
- `src/App.test.tsx` also runs the real client against a mocked `fetch` for the reload and logout flows.

### Troubleshooting

`npm run dev`, `npm run dev:client`, `npm run dev:server` and `npm run build` first run `scripts/check-deps.mjs`, which stops with "Dependencies are not installed … Run `npm install`" if any package from `package.json` is missing from `node_modules`. Without that check, a `vite` from somewhere else on your `PATH` would start and fail with `Cannot find package 'vite' imported from …/vite.config.ts`. Run `npm install` (or `npm ci`) and try again. You also need to do this after pulling changes that add a dependency.

If every `/api` call fails and the terminal shows `[vite] http proxy error … ECONNREFUSED 127.0.0.1:3001`, the API is not running. Look further up in the `api` output: if it says `Invalid server configuration:` followed by a list such as `DATABASE_URL: is required` or `JWT_SECRET: is required`, the API exited at start-up because its configuration is missing or invalid (usually there is no `.env` yet). The API prints a short setup hint below the list. Follow the [Preview locally](#preview-locally) steps: copy `.env.example` to `.env`, set `JWT_SECRET` to the output of `openssl rand -base64 48`, start Postgres with `npm run db:up` and run `npm run db:migrate`. `npm run dev:server` watches the server files, so it may not pick up an edited `.env`; stop `npm run dev` and start it again. The error output lists variable names only, never their values.

If you run `npm install` or `npm ci` while the dev server is running, pages may briefly fail with `[vite] Internal server error: Failed to resolve import "react-router" from "src/main.tsx"` (or another package name), because `npm ci` deletes `node_modules` before reinstalling it. Vite caches that failure and would keep reporting it after the install. To prevent this, `config/restartOnInstall.ts` restarts the dev server when npm rewrites `node_modules/.package-lock.json`, which npm does as the last step of every install. The terminal shows "Dependencies changed (npm install finished); restarting the dev server." Then reload the page. If the error persists, the package is not in `package.json`: add it with `npm install <package>`.

Notes on this automatic restart:

- It applies only to the Vite dev server (`npm run dev` and `npm run dev:client`), not to `vite build` or `npm run preview`. The API (`npm run dev:server`) is not restarted by it.
- The plugin checks the file about once a second, so the restart follows the end of the install within a second or so.
- Every install that rewrites the file triggers a restart, including `npm install` with nothing to change and installs of unrelated packages. A restart resets HMR state, so the page may do a full reload.
- If the restart itself fails, the terminal shows "Dev server restart failed: …". Stop the dev server and run `npm run dev` again.

If another app already uses port 5173 (or your `WEB_PORT`), `npm run dev`, `npm run dev:client` and `npm run preview` exit with `Error: Port 5173 is already in use`, and `npm run dev` stops the API too. Vite no longer falls back to 5174, because the browser would then send `Origin: http://localhost:5174`, which does not match `APP_ORIGIN`, and signup, login and logout would all fail with `403 CSRF_REJECTED`. Free the port, or set `WEB_PORT` and `APP_ORIGIN` in `.env` to the same free port (e.g. `WEB_PORT=5180`, `APP_ORIGIN=http://localhost:5180`). If you still see `403 CSRF_REJECTED`, check that `APP_ORIGIN` matches the address in the browser's address bar exactly (`localhost` and `127.0.0.1` are different origins).

An invalid `WEB_PORT` (not a whole number from 1 to 65535) stops Vite at start-up with `WEB_PORT must be a whole number from 1 to 65535, got "…"`.

## Backend & database

The API is an Express 5 + PostgreSQL server in `server/`, sharing the root `package.json`.

### Prerequisites

- Node.js 22+
- Docker (for the local PostgreSQL 16 database)

### Setup

```sh
npm install
cp .env.example .env        # local placeholders; then set JWT_SECRET (see below)
npm run db:up               # starts postgres on 127.0.0.1:5432, creates `app` and `app_test`
npm run db:migrate          # applies server/migrations to DATABASE_URL
npm run dev                 # Vite on :5173 + API on :3001 (Vite proxies /api to the API)
curl localhost:5173/api/health   # {"status":"ok"}, through the Vite proxy
```

`JWT_SECRET` is empty in `.env.example`, so the API will not start until you set it. Generate one with `openssl rand -base64 48` and paste it into `.env`. Never commit `.env`; only `.env.example` is tracked.

If port 5432 is already in use, set `POSTGRES_PORT` (e.g. `POSTGRES_PORT=55432 npm run db:up`) and update the port in `DATABASE_URL` / `TEST_DATABASE_URL`.

If port 5173 is already in use, set `WEB_PORT` and `APP_ORIGIN` to the same new port (see [Preview locally](#preview-locally)).

To stop the database and delete its data, run `docker compose down -v`. The next `npm run db:up` recreates both databases, so run `npm run db:migrate` again afterwards.

### Configuration

The server validates its environment at start-up (`server/src/config.ts`) and exits with code 1 if anything is missing or invalid. It prints `Invalid server configuration:` with one line per problem (variable names only, never values), followed by a short setup hint from `server/src/configHelp.ts` (copy `.env.example`, generate `JWT_SECRET`, start and migrate Postgres). See [Troubleshooting](#troubleshooting) if Vite reports `ECONNREFUSED 127.0.0.1:3001`.

| Variable            | Required | Default                 | Notes                                            |
| ------------------- | -------- | ----------------------- | ------------------------------------------------ |
| `DATABASE_URL`      | yes      |                         | `postgres://` connection URL                     |
| `PORT`              | no       | `3001`                  |                                                  |
| `NODE_ENV`          | no       | `development`           | `development`, `test` or `production`            |
| `APP_ORIGIN`        | no       | `http://localhost:5173` | Origin of the web app. Non-GET requests sending any other `Origin` are rejected (see [Authentication](#authentication)) |
| `AUTH_RATE_LIMIT_MAX` | no     | `10`                    | Requests per IP per window, counted separately for signup and login. `0` disables the limit |
| `REFRESH_RATE_LIMIT_MAX` | no  | `60`                    | Requests per IP per window for `POST /api/auth/refresh`. `0` disables the limit |
| `AUTH_RATE_LIMIT_WINDOW_MINUTES` | no | `15`             | Length of the rate-limit window (shared by both limits) |
| `JWT_SECRET`        | yes      |                         | At least 32 characters; signs access tokens (HS256). Never log or commit it |
| `JWT_ISSUER`        | no       | `ecommerce-api`         | `iss` claim of access tokens                     |
| `JWT_AUDIENCE`      | no       | `ecommerce-web`         | `aud` claim of access tokens; tokens for another audience are rejected |
| `ACCESS_TOKEN_TTL_SEC` | no    | `900`                   | Access token lifetime (15 minutes)               |
| `REFRESH_TOKEN_TTL_SEC` | no   | `604800`                | Refresh token lifetime (7 days); also the `rt` cookie's `Max-Age`. Must be longer than the access token's |
| `TEST_DATABASE_URL` | tests    |                         | Must differ from `DATABASE_URL`; it is truncated. Optional: without it, database-backed tests are skipped |
| `REQUIRE_TEST_DATABASE` | no   |                         | `true` makes a missing `TEST_DATABASE_URL` fail the test run instead of skipping (use in CI) |
| `WEB_PORT`          | no       | `5173`                  | Read by Vite, not the API: port of `npm run dev`, `dev:client` and `preview`. Vite exits if it is taken (`strictPort`). `APP_ORIGIN` must use the same port |
| `POSTGRES_USER`     | no       | `app`                   | Read by `docker compose` (`npm run db:up`), not the API. Keep `DATABASE_URL` / `TEST_DATABASE_URL` in sync. Only used when the volume is created: after changing it, run `docker compose down -v` |
| `POSTGRES_PASSWORD` | no       | `app`                   | Read by `docker compose`, as above (also only on a fresh volume) |
| `POSTGRES_PORT`     | no       | `5432`                  | Read by `docker compose`: host port of the local database. `DATABASE_URL` and `TEST_DATABASE_URL` must use the same port |

`.env.example` lists every variable above with its default (`WEB_PORT` and the `POSTGRES_*` overrides commented out); keep the two in sync.

`SESSION_TTL_DAYS` was removed with the cookie-session auth; if it is still set it is ignored.

Migrations only need `DATABASE_URL`, so they run without `JWT_SECRET` (e.g. in a deploy step). `npm run db:migrate` uses `tsx`, a dev dependency, so it is not available after `npm ci --omit=dev`. In a production install, run the compiled CLI instead: `node dist-server/migrate.js` (built by `npm run build:server`). It reads the SQL files from `server/migrations` relative to the working directory, or from a directory passed as the first argument, so ship that folder with the build.

### Scripts

| Script                           | What it does                                                    |
| -------------------------------- | --------------------------------------------------------------- |
| `npm run dev`                    | Web app and API together (`concurrently`)                       |
| `npm run dev:client`             | Web app only (Vite)                                             |
| `npm run dev:server`             | API with reload (`tsx watch`)                                   |
| `npm run build`                  | Type-checks and builds the web app to `dist/` and the API to `dist-server/` |
| `npm run build:client`           | Web app only                                                    |
| `npm run build:server`           | Compiles the API to `dist-server/`                              |
| `npm run start:server`           | Runs the compiled API from `dist-server/`                       |
| `npm run preview`                | Serves the built web app from `dist/` on `WEB_PORT`, proxying `/api` to the API |
| `npm run db:up`                  | `docker compose up -d`, waits until postgres is healthy         |
| `npm run db:migrate`             | Applies pending migrations; a no-op when up to date. Optional argument: the migrations directory |
| `npm test`                       | Runs all Vitest projects (`server`, `web`, `scripts` and `config`); database-backed tests are skipped without `TEST_DATABASE_URL` |
| `npm run test:server`            | Server tests only; database-backed tests need `TEST_DATABASE_URL` |
| `npm run test:web`               | Web tests only (jsdom); no database needed                      |
| `npx vitest run --project scripts` | Tests for `scripts/` (dependency check); no database needed   |
| `npx vitest run --project config` | Tests for `config/` (the `WEB_PORT` parser used by `vite.config.ts`) and a check that `.env.example` matches the Configuration table; no database needed |

`npm run dev` now starts both the web app and the API; the old `dev:all` script was removed, and plain Vite is `npm run dev:client`. `db:migrate:down` and `db:migrate:create` were removed with node-pg-migrate: there are no down migrations, and you create a migration by adding the next numbered `.sql` file by hand.

### Migrations

Migrations are plain SQL files in `server/migrations/`, named `<number>_<name>.sql` (e.g. `003_orders.sql`). The runner (`server/src/db/migrate.ts`, CLI `server/src/migrate.ts`) applies them in ascending numeric order and records each file name in the `schema_migrations` table, so running it again applies nothing. Each file runs in its own transaction together with its bookkeeping row: a failing file is rolled back and stops the run, and the files before it stay applied. A PostgreSQL advisory lock stops two processes from migrating at the same time.

Rules for new migrations:

- Never edit or rename a file that has been applied anywhere; add a new one.
- Migrations are forward-only (no down migrations). Undo a change with a new migration.
- Keep the previous app version working while a migration runs (add first, remove in a later release).
- Statements that cannot run in a transaction, such as `CREATE INDEX CONCURRENTLY`, are not supported yet.

Current schema:

- `001_auth.sql`: the `citext` extension; `users`: `id` (uuid, generated), `email` (citext, unique, so case-insensitive), `name`, `password_hash`, `created_at`, `updated_at`; `refresh_tokens`: `id` (uuid, the token's `jti`), `user_id` (references `users`, deleted with the user), `family_id`, `token_hash` (SHA-256, 32 bytes, unique), `expires_at`, `revoked_at`, `replaced_by` (references `refresh_tokens`), `created_at`, indexed on `user_id` and `family_id`.
- `002_sessions.sql`: `sessions` for the former cookie-based auth: `id_hash` (bytea primary key, a hash of the session token), `user_id` (references `users`, deleted with the user), `expires_at`, `created_at`; indexed on `user_id` and `expires_at`. No longer used by the API since the JWT auth replaced it; drop it in a later migration.
- `003_users_name_optional.sql`: `users.name` becomes nullable, because the JWT signup only collects email and password.

**Upgrading a database migrated with node-pg-migrate** (before `schema_migrations` existed): just run `npm run db:migrate`. Both files only create what is missing, and `001_auth.sql` converts `users.email` from text to citext and drops the old lower-case check, keeping all data. That conversion rewrites `users` and rebuilds its email index under an exclusive lock, so logins and signups wait until it finishes: on a large table, run it during low traffic. The old `pgmigrations` table is no longer used; drop it once every environment is migrated.

### API endpoints

| Method and path          | Auth | Request | Success | Errors |
| ------------------------ | ---- | ------- | ------- | ------ |
| `GET /api/health`        | – | – | `200 {"status":"ok"}` | `503 SERVICE_UNAVAILABLE` when the database does not answer |
| `POST /api/auth/signup`  | – | `{ email, password }` | `201 { user, accessToken }` + `rt` cookie | `400 VALIDATION_ERROR`, `409 EMAIL_TAKEN`, `429 RATE_LIMITED` |
| `POST /api/auth/login`   | – | `{ email, password }` | `200 { user, accessToken }` + `rt` cookie | `400 VALIDATION_ERROR`, `401 INVALID_CREDENTIALS`, `429 RATE_LIMITED` |
| `POST /api/auth/refresh` | `rt` cookie + `X-Requested-With: fetch` | no body | `200 { accessToken }` + rotated `rt` cookie | `401 UNAUTHENTICATED` (cookie cleared), `403 CSRF_REJECTED`, `429 RATE_LIMITED` |
| `POST /api/auth/logout`  | `X-Requested-With: fetch`; `rt` cookie optional | no body | `204`, token revoked and cookie cleared | `403 CSRF_REJECTED` |
| `GET /api/auth/me`       | `Authorization: Bearer <accessToken>` | – | `200 { user }` | `401 UNAUTHENTICATED` (with `WWW-Authenticate: Bearer`) |

`user` is `{ id, email, createdAt }` (`createdAt` is an ISO 8601 string); the password hash is never returned. All auth responses send `Cache-Control: no-store`. Every non-GET request must also send `Content-Type: application/json`, even without a body (see CSRF below).

Unknown routes return `404` with the error shape below. JSON request bodies are limited to 10 kB.

Example with curl (keeps the refresh cookie in `cookies.txt`):

```sh
curl -i -c cookies.txt -H 'Content-Type: application/json' \
  -d '{"email":"ada@example.com","password":"correct horse"}' \
  localhost:3001/api/auth/signup
# use the accessToken from the response body:
curl -H "Authorization: Bearer $ACCESS_TOKEN" localhost:3001/api/auth/me
curl -i -b cookies.txt -c cookies.txt -X POST \
  -H 'Content-Type: application/json' -H 'X-Requested-With: fetch' \
  localhost:3001/api/auth/refresh
curl -i -b cookies.txt -c cookies.txt -X POST \
  -H 'Content-Type: application/json' -H 'X-Requested-With: fetch' \
  localhost:3001/api/auth/logout
```

Note: the refresh cookie has `Path=/api/auth`, so the curl cookie jar only sends it to the auth endpoints, as a browser would.

### Authentication

Short-lived JWT access tokens plus rotating, revocable refresh tokens, implemented in `server/src/auth/`:

| File | Responsibility |
| ---- | -------------- |
| `passwords.ts` | argon2id hashing; a verifier that checks a dummy hash when the email is unknown |
| `tokens.ts` | signing and verifying access JWTs (`jose`, clock injected); generating and SHA-256-hashing refresh tokens |
| `repository.ts` | typed SQL for `users` and `refresh_tokens` |
| `service.ts` | signup, login, refresh (rotation and reuse detection), logout; returns discriminated-union results instead of throwing |
| `routes.ts` | the `/api/auth` router: zod validation (`schemas.ts`), the `rt` cookie (`refreshCookie.ts`), rate limits, mapping results to HTTP errors |

- **Input rules:** `email` is trimmed, lower-cased and at most 254 characters; `users.email` is also `citext`, so `Ada@Example.com` and `ada@example.com` are one account. `password` is 8–128 characters at signup (1–128 at login) and is never trimmed.
- **Passwords** are hashed with argon2id (library defaults: 64 MiB, t=3, p=4). Login with an unknown email still runs one full verification against a dummy hash, and a wrong password and an unknown email return the same `401 INVALID_CREDENTIALS` body, so neither the body nor the timing reveals which accounts exist. (Signup's `409 EMAIL_TAKEN` necessarily does; it is rate-limited.)
- **Access token:** an HS256 JWT signed with `JWT_SECRET`, with claims `sub` (user id), `iat`, `exp` (`ACCESS_TOKEN_TTL_SEC`, 15 minutes), `iss` (`JWT_ISSUER`) and `aud` (`JWT_AUDIENCE`). It is returned in the JSON body, and clients send it as `Authorization: Bearer`. Keep it in memory, never in `localStorage`. Only `HS256` is accepted; expired, tampered, unsigned, or foreign-issuer/audience tokens all get the same `401`.
- **Refresh token:** 32 random bytes (base64url), valid for `REFRESH_TOKEN_TTL_SEC` (7 days), sent in the `rt` cookie (`HttpOnly`, `SameSite=Strict`, `Path=/api/auth`, `Max-Age` = the refresh TTL, `Secure` when `NODE_ENV=production`). Only its SHA-256 is stored (`refresh_tokens.token_hash`), so a database leak does not expose usable tokens.
- **Rotation and reuse detection:** every login or signup starts a token *family*. `POST /refresh` revokes the presented token, issues a new one in the same family and records it in `replaced_by`. Presenting a token that is already revoked (rotated or logged out) is treated as theft: every token in its family is revoked and the response is `401`, so both the attacker and the legitimate user must log in again. Other families (other devices) are unaffected. The revoke is conditional (`WHERE revoked_at IS NULL`), so two concurrent refreshes with the same token cannot both succeed; the loser counts as reuse. Clients must therefore not refresh in parallel (e.g. two tabs); serialise refreshes.
- **Logout** revokes the presented refresh token and clears the cookie. The access token stays valid until it expires (at most 15 minutes); there is no access-token denylist.
- **Housekeeping:** a user's expired refresh tokens are deleted on each successful login. Tokens of users who never log in again remain until a cleanup job exists.
- **CSRF:** a global guard (`server/src/http/middleware/csrfGuard.ts`) runs before body parsing. Every state-changing request must send `Content-Type: application/json` (HTML forms cannot), and if an `Origin` header is present it must equal `APP_ORIGIN`. `/refresh` and `/logout`, the only endpoints that act on the cookie, additionally require `X-Requested-With: fetch` and return `403 CSRF_REJECTED` without it. New endpoints that accept other content types (file uploads, webhooks) need an explicit exemption.
- **Rate limiting:** signup and login each allow `AUTH_RATE_LIMIT_MAX` (10) requests per IP per `AUTH_RATE_LIMIT_WINDOW_MINUTES` (15); refresh allows `REFRESH_RATE_LIMIT_MAX` (60). Beyond that they return `429 RATE_LIMITED` with a `Retry-After` header. Counters are in memory, so they are per process and reset on restart. Express `trust proxy` is not configured yet, so behind a load balancer or reverse proxy every client shares the proxy's IP and therefore one bucket. Configure it before deploying behind a proxy.
- **Protected routes:** mount `requireAuth` (`server/src/http/middleware/requireAuth.ts`) and read the caller with `authenticatedUserId(req)` (`req.userId` is typed in `server/src/types/express.d.ts`). Requests without a valid Bearer token get `401 UNAUTHENTICATED`.
- **Logging:** passwords, tokens and request bodies are never logged. Reuse detection logs only the family id.

**Upgrading from the cookie-session auth:** the API no longer reads the `sid` cookie, so existing sessions end on deploy and users must log in again. The `sessions` table is left in place (expand/contract); drop it in a later migration.

### Tests

For the web app's tests see [Web tests](#web-tests). `npm run test:server` migrates `TEST_DATABASE_URL` once (Vitest global setup, using the same runner) and runs `server/**/*.test.ts` serially. Use `createTestDb()` and `truncateAll(db)` from `server/test/db.ts` to get a clean database per test, and wrap suites that query it in `describeWithDb(...)`. When `TEST_DATABASE_URL` is unset, those suites are skipped with a warning and the rest (config, health route, migration file loading, startup errors) still run; set `REQUIRE_TEST_DATABASE=true` (e.g. in CI) to fail instead of skipping. Build a config with `testConfig({ AUTH_RATE_LIMIT_MAX: '0', REFRESH_RATE_LIMIT_MAX: '0' })` from `server/test/config.ts` (it fills in `DATABASE_URL`, `NODE_ENV=test` and a test-only `JWT_SECRET`) to switch the rate limiters off. `server/test/fakes.ts` provides doubles to inject into `createApp`: `fakePasswordHasher` (no argon2 cost), `createFakeClock()` (move time forward to expire tokens) and `createFakeAuthRepository()` (an in-memory `AuthRepository`, so the auth API tests in `server/src/auth/routes.test.ts` run without a database). `server/src/auth/repository.test.ts` checks the real repository against Postgres.

### Error responses

Every API error has the shape `{ "error": { "code": string, "message": string } }`. `400 VALIDATION_ERROR` responses add `fields`, a map from body field name to a list of messages (input values are never echoed back). Stack traces are never sent; in production, unexpected errors return a generic `INTERNAL_ERROR` message.


This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```

You can also install [eslint-plugin-react-x](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://github.com/Rel1cx/eslint-react/tree/main/packages/plugins/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])
```
