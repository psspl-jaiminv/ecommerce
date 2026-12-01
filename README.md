# React + TypeScript + Vite

## Web app

The React app in `src/` is the sign-up, log-in and home UI for the [auth API](#api-endpoints). Run it together with the API with `npm run dev` (see [Setup](#setup)); Vite proxies `/api` to the API, so the `rt` refresh cookie stays same-origin.

> **Known gap:** the web app below still targets the former cookie-session API. Since the API moved to JWT access tokens and refresh cookies, signing in works, but a page reload signs the user out (there is no Bearer token for `/me`), logout returns 403 (no `X-Requested-With` header) and the home page has no `name` to show. The web client is being moved to the new contract next.

### Pages

| Route     | Who can see it | What it does |
| --------- | -------------- | ------------ |
| `/`       | signed-in users | Shows "Signed in as {name} ({email})" and a **Log out** button that ends the session and returns to `/login` |
| `/login`  | signed-out users | Email + password form; links to `/signup` |
| `/signup` | signed-out users | Name + email + password form; links to `/login` |
| anything else | everyone | Redirects to `/` |

Signed-out visitors to `/` are sent to `/login`, and signed-in visitors to `/login` or `/signup` are sent to `/`. On load the app calls `GET /api/auth/me` to restore the session, so a refresh keeps you signed in; a "Loading…" status is shown until that answers. If the check fails for any reason the user is treated as signed out. If logout fails, the user stays signed in and sees an error, because the server session still exists.

### Forms and errors

- Inputs are validated in the browser with the same rules and messages as the server (`src/auth/validation.ts` mirrors `server/src/auth/schemas.ts`; change both together). Invalid input shows an error under the field and focuses it, and nothing is sent.
- Email is trimmed and lower-cased before it is sent, and name is trimmed. Passwords are sent as typed.
- Server field errors (`400 VALIDATION_ERROR`) appear under their fields, and `409 EMAIL_TAKEN` appears under Email. Everything else (`401 INVALID_CREDENTIALS`, `429 RATE_LIMITED`, network failures, unexpected responses) is shown in a `role="alert"` region at the top of the form.
- Accessibility: every input has a `<label>`, `aria-invalid` and `aria-describedby` pointing at its error, and the autocomplete hints `name`, `email`, `current-password` (login) and `new-password` (signup). The submit button is disabled while a request is in flight.

### Code layout

| Path | Purpose |
| ---- | ------- |
| `src/api/client.ts` | `request<T>()`: a `fetch` wrapper that never throws and returns `Result<T>` (`{ ok: true, data }` or `{ ok: false, error: { code, message, fields? } }`). Network failures become `NETWORK_ERROR`, non-JSON or off-contract responses (e.g. a proxy error page) become `UNEXPECTED_RESPONSE`, and `INTERNAL_ERROR` details are replaced by a generic message. Every non-GET request sends `Content-Type: application/json`, which the server's CSRF guard requires. |
| `src/api/auth.ts` | `signup`, `login`, `logout`, `me` and the `PublicUser`, `SignupInput`, `LoginInput` types, mirroring the server contract. |
| `src/auth/` | `AuthProvider` (state: `loading`, `authenticated` with `user`, or `anonymous`), the `useAuth()` hook, and the `RequireAuth` / `RedirectIfAuthenticated` layout routes. |
| `src/forms/useForm.ts` | Shared form state: validate locally, submit, then place server errors under fields or in the alert. Map a single-field error code to its field with `fieldForErrorCode` (e.g. `{ EMAIL_TAKEN: 'email' }`). |
| `src/components/` | `FormField` (labelled input with error and hint wiring) and `AuthCard` (the centred card layout). |
| `src/pages/` | `LoginPage`, `SignupPage`, `HomePage`. |
| `src/main.tsx`, `src/App.tsx` | `main.tsx` mounts `BrowserRouter` and `AuthProvider`; `App.tsx` is only the route table. |

Styling is plain CSS (`src/index.css`, `src/App.css`).

### Web tests

`npm run test:web` runs `src/**/*.test.{ts,tsx}` in jsdom with Testing Library (setup in `src/test/setup.ts`). No database is needed. Tests do not mock modules: `AuthProvider` accepts an optional `api` prop, and `renderApp(route, api)` from `src/test/renderApp.tsx` renders the whole app in a `MemoryRouter` against `createFakeAuthApi()`, whose calls you can stub per test. Use `deferred()` from the same file to hold a request open and check in-flight states.

### Troubleshooting

`npm run dev`, `npm run dev:client`, `npm run dev:server` and `npm run build` first run `scripts/check-deps.mjs`, which stops with "Dependencies are not installed … Run `npm install`" if any package from `package.json` is missing from `node_modules`. Without that check, a `vite` from somewhere else on your `PATH` would start and fail with `Cannot find package 'vite' imported from …/vite.config.ts`. Run `npm install` (or `npm ci`) and try again. You also need to do this after pulling changes that add a dependency.

If another app already uses port 5173, Vite silently starts on 5174 instead. The browser then sends `Origin: http://localhost:5174`, which does not match `APP_ORIGIN`, so signup, login and logout all fail with `403 CSRF_REJECTED`. Set `APP_ORIGIN` to the URL Vite printed, or free port 5173.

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

To stop the database and delete its data, run `docker compose down -v`. The next `npm run db:up` recreates both databases, so run `npm run db:migrate` again afterwards.

### Configuration

The server validates its environment at start-up (`server/src/config.ts`) and exits with a readable error if anything is invalid.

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
| `npm run db:up`                  | `docker compose up -d`, waits until postgres is healthy         |
| `npm run db:migrate`             | Applies pending migrations; a no-op when up to date. Optional argument: the migrations directory |
| `npm test`                       | Runs all Vitest projects (`server`, `web` and `scripts`); database-backed tests are skipped without `TEST_DATABASE_URL` |
| `npm run test:server`            | Server tests only; database-backed tests need `TEST_DATABASE_URL` |
| `npm run test:web`               | Web tests only (jsdom); no database needed                      |
| `npx vitest run --project scripts` | Tests for `scripts/` (dependency check); no database needed   |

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
