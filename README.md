# Krikbuzz Live

Mobile-first, real-time cricket match centre built with **Next.js 16 + TypeScript**, **NestJS + native `ws`**, **@krikbuzz/shared**, **Docker Compose**, and **GitHub Actions** — with Drizzle PostgreSQL schema, optional Redis Pub/Sub cross-instance fan-out, optional licensed live JSON feed integration (CricketData.org / CricAPI v1 — zero scraping), and optional Gemini commentary with a daily USD spend cap.

> **Current deployment status:** Verified and running **locally** on `http://localhost:3000` (web) and `http://localhost:3001` (API + `ws://localhost:3001/ws`). A **public incognito-accessible deployment** is **not yet live** — hosting provider, production CORS domains, and secret rotation await approval (see Pending Launch Phases below).

---

## Quick Start (Local Development)

Requirements: **Node.js 24+** and **npm 11+**.

1. Copy `.env.example` to `.env` and fill in local values (never commit `.env`).
2. Start the API server (builds `@krikbuzz/shared`, builds `@krikbuzz/api`, serves `http://localhost:3001` and `ws://localhost:3001/ws`):
   ```powershell
   npm run dev:api
   ```
3. In a second terminal, start the Next.js web client (`http://localhost:3000`):
   ```powershell
   npm run dev:web
   ```
4. Open `http://localhost:3000` (or `http://localhost:3000/matches/demo`).

### Docker Compose Stack (PostgreSQL 16 + Redis 7 + 2 API Hubs + Nginx Proxy + Web)

```powershell
docker compose up --build
```
- Web: `http://localhost:8080`
- API liveness: `http://localhost:8080/api/health`
- API readiness: `http://localhost:8080/api/ready`

*(Note: `StoreService` currently uses local SQLite per container for zero-config startup; `api-2` keeps `ENABLE_SIMULATOR="false"` until `StoreService` is switched to shared PostgreSQL queries in the next approved phase.)*

---

## Environment Variables (`.env.example`)

| Variable | Default | Purpose |
|---|---|---|
| `POSTGRES_USER` | `krikbuzz` | PostgreSQL user (Docker Compose) |
| `POSTGRES_PASSWORD` | *(placeholder)* | URL-safe PostgreSQL password (Docker Compose) |
| `POSTGRES_DB` | `krikbuzz` | PostgreSQL database name |
| `JWT_SECRET` | *(placeholder)* | HS256 JWT signing secret (min 16 chars; use 32+ random chars in prod) |
| `ALLOWED_ORIGINS` | `http://localhost:3000,http://localhost:8080` | Strict CORS allowlist (dev auto-adds `127.0.0.1` loopback twins) |
| `ENABLE_SIMULATOR` | `true` | Enables live ball simulator on `demo`, `eng-sa-odi`, `csk-mi-t20` |
| `SIMULATOR_INTERVAL_MS` | `2500` | Delay between simulated deliveries (≤ 3s per spec) |
| `DEMO_OVERS` | `10` | Overs per innings for match `demo` |
| `ADMIN_EMAIL` | `admin@krikbuzz.live` | Seeded local admin email |
| `ADMIN_PASSWORD` | `Admin@123` *(fallback if unset)* | Seeded local admin password — **always override in prod** |
| `CRICKET_API_KEY` | *(empty)* | Optional licensed JSON feed key (CricketData.org / CricAPI v1; never scrapes HTML) |
| `CRICKET_API_BASE_URL` | `https://api.cricapi.com/v1` | Licensed feed API base URL |
| `GEMINI_API_KEY` | *(empty)* | Optional Gemini API key for async commentary upgrades |
| `GEMINI_MODEL` | `gemini-2.5-flash` | Gemini model used for commentary |
| `AI_DAILY_BUDGET_USD` | `1` | Daily USD spend cap for external LLM calls |

---

## Test Logins (Local Dev Only)

- **Admin account (seeded automatically if missing):**
  - Email: `ADMIN_EMAIL` from `.env` (default `admin@krikbuzz.live`)
  - Password: `ADMIN_PASSWORD` from `.env` (default `Admin@123` — **change before any public deployment**)
  - Grants access to `POST /api/matches/:id/simulate`, admin quick-simulate bar, `POST /api/admin/users/:userId/mute`, `DELETE /api/admin/chat/:messageId`, and `GET /api/admin/reports`.
- **Fan account:**
  - Click **Sign in → Sign up** in the top navigation bar (public signups always receive role `fan`, enforced server-side even if `role: "admin"` is sent).
- **Predictions disclaimer:** Bragging rights only — zero money, stakes, wallets, or cash-value prizes.

---

## Exact API & WebSocket Contract

| Endpoint / Channel | Auth | Behavior |
|---|---|---|
| `GET /api/health` | Public | Returns `{ "status": "ok" }` |
| `GET /api/ready` | Public | Diagnostics (`db`, `postgresConfigured`, `redis`, `pubsub`, `wsConnections`, `feedMode`, `aiMode`) |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (role always `fan`, Argon2id + refresh cookie) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` (expiring JWT + rotating `HttpOnly` refresh cookie) |
| `POST /api/auth/refresh` | Cookie | Rotates refresh token, returns new `{ token, user }` |
| `POST /api/auth/logout` | Cookie | Revokes refresh token and clears cookie |
| `GET /api/auth/me` / `DELETE /api/auth/me` | Bearer | Returns current user / permanently anonymizes & deletes account |
| `POST /api/auth/forgot-password` / `reset-password` | Public | Single-use hashed reset token flow |
| `GET /api/matches` | Public | Returns active matches + computed live scoreboards (+ optional licensed feed matches) |
| `GET /api/matches/:id` | Public | Full match detail, scoreboard, innings summaries, recent balls |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ "balls": [...] }` strictly after `seq`, ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Subscribe→buffer→replay→dedupe-drain; emits `"type":"ball"` with increasing integer `"seq"` |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` where `bucket ∈ {"0-5","6-10","11+"}`; locked when over starts (`409`); DB unique (`409`) |
| `GET /api/matches/:id/predictions` | Bearer | Authenticated fan's predictions for current cycle |
| `GET /api/matches/:id/leaderboard` | Public | Ranked leaderboard (`+10` exact, `+3` adjacent, `0` miss) |
| `GET /api/matches/:id/chat` | Public | Recent messages (excludes blocked users for signed-in viewers) |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`; `5 / 10s` per user (`429`); moderation rejects abuse (`422`) |
| `POST /api/chat/:messageId/report` | Bearer | Reports a message (`409` duplicate) |
| `POST/DELETE /api/users/:userId/block` | Bearer | Blocks/unblocks a user from viewer's chat feed |
| `POST /api/admin/users/:userId/mute` | Admin | Temporarily mutes user in chat (audit-logged) |
| `DELETE /api/admin/chat/:messageId` | Admin | Soft-deletes message & broadcasts `chat_deleted` (audit-logged) |
| `GET /api/admin/reports` | Admin | Lists recent chat reports |
| `POST /api/matches/:id/ask` | Public (RL) | `{ question }` → `{ answer, grounded, refused, source }` |
| `POST /api/matches/:id/simulate` | **Admin only** | `401` unauth, `403` fan, `201` admin |

---

## Feature Status Matrix (Honest Verified Status)

| Feature | Status | Verified? |
|---|---|---|
| Exact REST + WS contract endpoints | Built | Yes (`npm test`) |
| Scoreboard math (runs, wickets, legal-only overs, RR, extras, SR, econ, FoW, partnership, target/RRR) | Built | Yes (6/6 unit tests) |
| Always-live `demo` simulator (≤ 3s interval, monotonic `seq`, `cycle_id` loop isolation) | Built | Yes (live WS probe + integration test) |
| Zero-gap WS reconnect replay (subscribe→buffer→replay→dedupe-drain) | Built | Yes (integration test) |
| Argon2id auth, expiring JWT, refresh rotation, password reset, account deletion, `fan`/`admin` RBAC | Built | Yes (integration test) |
| Over predictions (`0-5`/`6-10`/`11+`), over-lock (`409`), DB unique (`409`), `10/3/0` scoring, leaderboard | Built | Yes (integration test) |
| Fan chat (`5/10s` → `429`), moderation (`422`), report, block, admin mute/delete/reports | Built | Yes (integration test) |
| Async non-blocking ball commentary + template fallback + optional Gemini + spend cap | Built | Template & numeric guard verified; live Gemini calls not unit-tested |
| Ask the Match (grounded read-only stat extractors + refusal gate) | Built | Deterministic tool-grounded path verified; LLM `generateWithTools` pending |
| 3-highlight innings summary (persisted per cycle/innings) | Built | Built (template grounded) |
| Next.js mobile-first UI (loading/empty/error states, keyboard tabs, `aria-live`, `/privacy` & `/terms` drafts) | Built | Typechecked + production `next build` passed + live `200` on `/` & `/matches/demo` |
| Licensed feed adapter (`CRICKET_API_KEY`, zero scraping) | Built | `feedMode: "licensed_plus_demo"` detected at `/api/ready` |
| PostgreSQL Drizzle schema (`apps/api/src/db/schema.ts`) | Built | Schema defined; **runtime `StoreService` still uses `node:sqlite`** |
| Redis Pub/Sub bridge (`ws.gateway.ts`) | Built | Wired when `REDIS_URL` is set; **not yet exercised against live Redis/2 pods** |
| Redis Lua sliding-window rate limiter | Pending | Currently uses in-memory sliding window in `RateLimiterService` |
| Structured logs (`pino`) + Sentry error tracking | Pending | `pino` installed; request/error logging & Sentry hook not yet wired |
| `pg_dump` backup + tested restore drill | Pending | Planned for next approved infra phase |
| 50-client WS load test + ramped breakpoint study | Pending | Planned after PostgreSQL/Redis runtime switch |
| Public host deployment (HTTPS + persistent WS, incognito check) | Pending | Requires host choice, prod secrets & CORS allowlist |

---

## Verification Commands (Last Executed Locally)

```powershell
npm run typecheck
npm test
npm run build --workspace @krikbuzz/web
```

- `npm run typecheck` — **passed** (0 errors in `@krikbuzz/shared`, `@krikbuzz/api`, `@krikbuzz/web`).
- `npm test` — **passed** (`@krikbuzz/shared` **6/6** unit tests; `@krikbuzz/api` **2/2** suites including `health.contract.test.mjs` and full `api.integration.test.mjs`).
- `npm run build --workspace @krikbuzz/web` — **passed** (`/`, `/matches/[id]`, `/privacy`, `/reset-password`, `/terms`).
- Live local probe — `GET /api/health` (`{"status":"ok"}`), `GET /api/ready` (`ready`, `feedMode: "licensed_plus_demo"`, `aiMode: "gemini"`), `GET /api/matches` (3 matches), `GET /` & `/matches/demo` (`200`), and live WebSocket ball frame received.
- *Not executed:* `npm run test:infra` (Docker engine pipe blocked inside sandbox; Docker Compose & Postgres/Redis CI checks are configured in `.github/workflows/ci.yml`).

---

## AI Usage Log

| Feature | Provider / Model | Grounding & Fallback | Cost / Cap Control |
|---|---|---|---|
| Ball commentary (async, non-blocking) | Optional Gemini (`GEMINI_MODEL`, default `gemini-2.5-flash`) | Only runs on wickets/boundaries *after* DB commit & WS broadcast. Rejects any number not in the delivery JSON; falls back to deterministic template commentary. | Checked against `AI_DAILY_BUDGET_USD` via `ai_usage_log` daily sum before each call. |
| Ask the Match (`POST /api/matches/:id/ask`) | Predefined read-only fact extractors (deterministic today; `generateWithTools` pending approval) | Pre-LLM refusal gate rejects weather/future/betting/personal/off-topic queries; answers use only computed scoreboard/ball stats. | Zero external token cost today. |
| Innings summary (3 highlights) | Deterministic grounded template | Built strictly from completed innings batting/bowling/boundary/extras aggregates. | Zero external token cost today. |
| Chat moderation | Deterministic + leetspeak/link/spam filter | Returns HTTP `422` immediately on abuse, external links, or repeated-character spam. | Zero external token cost today. |

*(External LLM usage metrics are recorded in the `ai_usage_log` table with `day`, `feature`, `provider`, `model`, `input_tokens`, `output_tokens`, and `estimated_cost_microusd`.)*

---

## Architecture & Rollback

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system diagram, PostgreSQL data model, replay design, key trade-offs, and phased delivery gates.
