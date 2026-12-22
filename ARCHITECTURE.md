# Krikbuzz Live — Production Architecture & Phased Plan

> **Status (updated 2026-12-21):** An end-to-end **local working implementation** is built and verified across `@krikbuzz/shared`, `@krikbuzz/api` (NestJS + native `ws` + `node:sqlite` dev runtime + Drizzle PG schema + optional Redis Pub/Sub bridge + optional CricketData.org licensed feed + optional Gemini commentary with spend cap), and `@krikbuzz/web` (Next.js 16 mobile-first UI). **Still pending before public launch:** switching runtime `StoreService` to PostgreSQL, Redis Lua rate limits, `pino` structured logs + Sentry hook, `pg_dump` backup/restore drill, 50-client + ramped WS load tests, 2-instance Redis Pub/Sub test, LLM `generateWithTools` for Ask the Match, and deployment to a persistent-WS host. We never claim a test or deployment works unless it was actually executed.
>
> **Environment Note (verified locally):** This machine currently has **Node.js `v24.18.0`** and **npm `11.16.0`**. `docker`, `psql`, `redis-cli`, and `pnpm` were not found on `PATH`. Because of that, the workspace uses **npm workspaces** (not pnpm), and full PostgreSQL / Redis / multi-container Docker / backup-restore tests will run via Docker (once installed) and/or GitHub Actions service containers. We will never claim a test passed unless it was actually executed.

---

## 1. High-Level System Architecture

```text
                          ┌─────────────────────────────┐
                          │   CDN / TLS Reverse Proxy   │
                          │ (WS Upgrade + Strict CORS)  │
                          └──────────────┬──────────────┘
                       ┌─────────────────┴─────────────────┐
                       ▼                                   ▼
            ┌─────────────────────┐             ┌─────────────────────┐
            │  Next.js Web App    │             │  API + WS Gateway   │
            │  (apps/web, TS)     │             │  (apps/api, NestJS) │
            │  Mobile-first PWA   │             │  native `ws` hub    │
            │  /privacy /terms    │             │  Instance 1  (pod)  │
            └─────────────────────┘             │  Instance 2  (pod)  │
                                                └──────────┬──────────┘
                                      ┌────────────────────┼────────────────────┐
                                      ▼                    ▼                    ▼
                          ┌───────────────────┐ ┌────────────────────┐ ┌──────────────────┐
                          │  PostgreSQL 16    │ │      Redis 7       │ │   LLM Provider   │
                          │  Users, Matches,  │ │  Pub/Sub fan-out,  │ │  (Swappable IF)  │
                          │  Balls (seq/cyc), │ │  Lua rate limits,  │ │  Gemini / OpenAI │
                          │  Predictions,     │ │  Sim leader lock,  │ │  / Fallback      │
                          │  Chat, Reports,   │ │  Daily AI spend    │ │  + Budget Cap    │
                          │  Blocks, Audits   │ │  cap, hot replay   │ └──────────────────┘
                          └───────────────────┘ └────────────────────┘
                                      ▲
                                      │
                          ┌───────────────────┐
                          │ MatchDataProvider │
                          │  • Simulator      │
                          │    (demo, leader) │
                          │  • Licensed Feed  │
                          │    (future, never │
                          │     scrape)       │
                          └───────────────────┘
```

### Monorepo Layout (npm workspaces)

```text
krikbuzz-live/
├── apps/
│   ├── api/                  # NestJS + TypeScript + native `ws` hub
│   │   └── src/
│   │       ├── auth/         # Argon2id, JWT + refresh rotation, reset, deletion, roles
│   │       ├── matches/      # MatchDataProvider interface, simulator, leader lock, scoreboard
│   │       ├── ws/           # Native `ws` server, subscribe-buffer-replay-drain, Redis pub/sub
│   │       ├── predictions/  # Bucket validation, over-locking, DB unique constraint, 10/3/0 scoring
│   │       ├── chat/         # Rate limits (Lua), AI moderation, report/block/mute/delete
│   │       ├── ai/           # LlmProvider interface, spend cap, commentary, Ask tool-calling, summary
│   │       ├── db/           # Drizzle ORM schema, migrations, parameterized read-only query catalog
│   │       ├── health/       # /api/health, /api/ready (PG + Redis), uptime metrics
│   │       └── common/       # Structured logs (pino), Sentry hook, strict CORS, validation
│   └── web/                  # Next.js (App Router) + TypeScript mobile-first client
│       └── src/app/          # /, /matches/[id], /reset-password, /account, /privacy, /terms
├── packages/
│   └── shared/               # Shared TS types, Zod schemas, pure cricket domain math
├── infra/
│   ├── docker/               # Dockerfiles + WS-aware Nginx/Caddy reverse proxy config
│   ├── scripts/              # pg_dump backup script, tested restore drill script
│   └── load-tests/           # 50-client latency/reconnect + ramped load test (250/500/1000/5000+)
├── .github/workflows/        # CI: lint, typecheck, unit, PG+Redis contract tests, Docker build
├── docker-compose.yml        # Local full stack: postgres, redis, api-1, api-2, proxy, web
├── ARCHITECTURE.md
└── README.md
```

---

## 2. Exact API & WebSocket Contract

| Endpoint / Channel | Auth | Behavior |
|---|---|---|
| `GET /api/health` | Public | Returns `{ "status": "ok" }` (plus `GET /api/ready` for DB/Redis readiness) |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (always assigns role `fan`; Argon2id) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` (expiring JWT + HttpOnly refresh cookie/option) |
| `GET /api/matches` | Public | Returns active matches + computed live scoreboards |
| `GET /api/matches/:id/balls?since=<seq>` | Public | Returns `{ "balls": [...] }` strictly after `seq`, ascending |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Sends every missed ball (`"type":"ball"`, increasing integer `"seq"`) before live ones |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` where `bucket ∈ {"0-5","6-10","11+"}` |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked leaderboard (`+10` exact, `+3` adjacent, `0` miss) — bragging rights only |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`; `5 / 10s` per user (`429`); AI moderation rejects abuse with `422` |
| `POST /api/matches/:id/ask` | Public (RL) | `{ question }` → `{ answer }` strictly from predefined read-only DB queries |
| `POST /api/matches/:id/simulate` | **Admin only** | `401` unauth, `403` fan, `201` admin |

### Additional Public-Launch Endpoints
- **Auth lifecycle:** `POST /api/auth/refresh`, `POST /api/auth/logout`, `POST /api/auth/forgot-password`, `POST /api/auth/reset-password`, `DELETE /api/auth/me` (account deletion)
- **Safety & moderation:** `POST /api/chat/:messageId/report`, `POST /api/users/:userId/block`, `DELETE /api/users/:userId/block`, `POST /api/admin/users/:userId/mute`, `DELETE /api/admin/chat/:messageId`, `GET /api/admin/reports`
- **Compliance & ops:** `GET /api/ready`, Next.js pages `/privacy` and `/terms` (clearly marked *Draft — pending legal review*)

---

## 3. PostgreSQL Data Model & Constraints

All writes use parameterized queries inside explicit transactions where ordering/uniqueness matters.

- **`users`**: `id (uuid PK)`, `email (citext UNIQUE)`, `name`, `password_hash (Argon2id)`, `role CHECK ('fan','admin')`, `muted_until`, `deleted_at`, `created_at`
- **`refresh_tokens`**: `id (uuid PK)`, `user_id FK`, `token_hash (SHA-256 UNIQUE)`, `expires_at`, `revoked_at`, `created_at`
- **`password_reset_tokens`**: `id (uuid PK)`, `user_id FK`, `token_hash (SHA-256 UNIQUE)`, `expires_at`, `used_at`
- **`matches`**: `id (text PK)`, `title`, `venue`, `format`, `team_a*`, `team_b*`, `overs_per_innings`, `current_cycle_id (uuid)`, `status`, `provider_type`
- **`match_cycles`**: `id (uuid PK)`, `match_id FK`, `cycle_number (int)`, `started_at`, `ended_at`, `UNIQUE(match_id, cycle_number)`
  - *Why separate `match_cycles`?* When `demo` loops forever, a new `cycle_id` is created while `match_sequences.last_seq` **never resets**. Predictions, scoreboards, and innings summaries scope to `cycle_id` so loops never collide.
- **`match_sequences`**: `match_id (PK FK)`, `last_seq (bigint NOT NULL DEFAULT 0)` — incremented and committed in the same transaction as each ball. Committed `seq` values are strictly increasing across cycles, restarts, and concurrent writers; gaps after failed transactions are acceptable because the contract requires monotonicity, not contiguous values.
- **`balls`**: `id (bigserial PK)`, `match_id FK`, `cycle_id FK`, `seq (bigint)`, `innings (1|2)`, `over_num`, `ball_in_over`, `display_over`, `batter`, `non_striker`, `bowler`, `runs`, `extra`, `extra_runs`, `total_runs`, `is_legal`, `wicket`, `wicket_type`, `player_out`, `commentary`, `commentary_source`, `created_at`, `UNIQUE(match_id, seq)`
- **`predictions`**: `id (uuid PK)`, `match_id FK`, `cycle_id FK`, `user_id FK`, `innings`, `over_num`, `bucket CHECK ('0-5','6-10','11+')`, `actual_runs`, `actual_bucket`, `points`, `outcome CHECK ('pending','exact','near','miss')`, **`UNIQUE(match_id, cycle_id, user_id, innings, over_num)`**
- **`chat_messages`**: `id (uuid PK)`, `match_id FK`, `user_id FK`, `text`, `deleted_at`, `deleted_by FK`, `created_at`
- **`chat_reports`**: `id (uuid PK)`, `message_id FK`, `reporter_id FK`, `reason`, `status CHECK ('open','reviewed','dismissed','actioned')`, `UNIQUE(message_id, reporter_id)`
- **`user_blocks`**: `blocker_id FK`, `blocked_id FK`, `created_at`, `PRIMARY KEY(blocker_id, blocked_id)`
- **`innings_summaries`**: `id (uuid PK)`, `match_id FK`, `cycle_id FK`, `innings`, `headline`, `highlights (jsonb, 3 items)`, `source`, `UNIQUE(match_id, cycle_id, innings)`
- **`ai_usage_log`**: `id (bigserial PK)`, `day (date)`, `feature`, `provider`, `model`, `input_tokens`, `output_tokens`, `estimated_cost_microusd`, `created_at`
- **`audit_log`**: `id (bigserial PK)`, `actor_id`, `action`, `target_type`, `target_id`, `metadata (jsonb)`, `created_at` (tracks admin simulate, mute, delete, account deletion)

---

## 4. Core Engineering Designs

### A. Zero-Gap Reconnect Replay (Native `ws` + Redis Pub/Sub)
1. Client opens `/ws?matchId=demo&since=<lastSeq>`.
2. Server registers the socket in the local match room **immediately** with `state = 'catching_up'`, `lastSentSeq = since`, and an empty `pendingQueue[]`.
3. Any live ball arriving from Redis Pub/Sub while `state === 'catching_up'` is appended to `pendingQueue` (never dropped, never sent out of order).
4. Server queries missed balls (`seq > since ORDER BY seq ASC`) — hitting a hot Redis Stream ring buffer (last ~500 balls) first, falling back to PostgreSQL `idx_balls_match_seq` if older.
5. Server writes all missed balls, advancing `lastSentSeq`.
6. Server drains `pendingQueue`, **skipping any ball with `seq <= lastSentSeq`** (deduplication), flips `state = 'live'`, and emits `{ type: "sync_complete", lastSeq, replayedCount }`.
7. Client also maintains a `lastSeq` watermark and deduplicates incoming `ball` events by `seq`.

### B. Multi-Instance Consistency (2+ Hubs)
- All hub instances subscribe to Redis channel `krikbuzz:match:<matchId>`.
- Only **one** instance holds the Redis leader lease (`SET krikbuzz:sim:leader <instanceId> NX PX 15000`, renewed every 5s) to drive the `demo` simulator — preventing duplicate balls when running 2+ replicas.
- Pre-serialized JSON frames are written once per event per room to keep broadcast latency well under 1 second.

### C. Match Data Provider Interface (Zero Scraping)
```ts
export interface MatchDataProvider {
  readonly kind: 'simulator' | 'licensed_feed';
  listMatches(): Promise<MatchMetadata[]>;
  getNextEvent(matchId: string, state: MatchState): Promise<NormalizedDelivery | null>;
}
```
- `SimulatorMatchProvider` drives `demo` now, emitting at least one ball every 3 seconds. Its sequence watermark is persisted across cycles and restarts; each loop gets a new `cycle_id`.
- `LicensedFeedMatchProvider` defines the integration seam for official/licensed vendors (e.g., Sportradar / EntitySport / CricAPI paid tiers) — never HTML scraping.

### D. Swappable LLM Provider, Read-Only Queries & Daily Spend Cap
```ts
export interface LlmProvider {
  readonly name: string;
  generateText(req: LlmTextRequest): Promise<LlmTextResponse>;
  generateWithTools(req: LlmToolRequest): Promise<LlmToolResponse>;
}
```
- Implementations: `GeminiLlmProvider` (default), `OpenAiCompatibleLlmProvider` (optional Groq/OpenRouter/OpenAI swap), `DeterministicFallbackProvider` (zero-cost CI/fallback).
- **Commentary (non-blocking):** Enqueued asynchronously *after* DB commit and WS broadcast. Generated strictly from the delivery JSON. On timeout, error, hallucinated number, or budget exhaustion → deterministic template commentary.
- **Ask the Match (strictly grounded via read-only queries):**
  1. Pre-LLM refusal gate rejects non-match/future/weather/personal/career queries.
  2. When calling the LLM, the **only** tools exposed are predefined, parameterized, read-only PostgreSQL queries (`get_scoreboard`, `get_top_scorers`, `get_top_wicket_takers`, `get_batter_stats`, `get_bowler_stats`, `get_extras_breakdown`, `get_boundaries_summary`, `get_fall_of_wickets`, `get_over_summary`, `get_partnership`, `get_last_ball`).
  3. Tool results are returned as structured facts; a post-generation verifier rejects any number not present in the executed query results and falls back to a deterministic factual summary of those exact rows.
- **Daily Spend Cap:** Before every LLM call, check Redis atomic counter `ai:spend:<YYYY-MM-DD>` against `AI_DAILY_BUDGET_USD`. Increment with estimated/actual token cost and log to `ai_usage_log`. At 100% cap, degrade gracefully to deterministic fallbacks (live feed never stops).

### E. Abuse Prevention & No-Stakes Compliance
- **No money / stakes / cash-value prizes:** Prediction leaderboard awards points only (zero wagering, wallets, or payouts), stated clearly in the UI and `/terms`.
- **Rate Limits (Redis Lua sliding-window scripts):**
  - Chat: `5 / 10s` per user (`429` + `Retry-After`)
  - Auth login/signup: `10 / 15m` per IP + email backoff
  - Password reset: `5 / hr` per IP/email
  - AI `/ask`: `10 / min` per user/IP
- **Chat safety:** AI moderation (`422` on abuse), user reporting (`chat_reports`), per-user blocking (`user_blocks` applied on REST history & WS fan-out), admin mute/unmute & soft delete with `audit_log`.

### F. Security, Privacy & Legal Pages
- Argon2id (`argon2`) hashing with memory/time cost tuned for server RAM.
- Expiring access JWT (`15m` default; `Authorization: Bearer <token>`) + rotating opaque refresh token stored SHA-256 hashed.
- Single-use expiring password reset tokens (pluggable mailer interface — console/file transport in dev, SMTP/Resend/SES in prod).
- Strict CORS allowlist (`ALLOWED_ORIGINS`), security headers (`helmet`), payload size limits, DTO validation (`zod` / `class-validator`).
- `DELETE /api/auth/me` deletes/anonymizes user PII, revokes all sessions, removes blocks/refresh tokens, and logs anonymized audit entry.
- `/privacy` and `/terms` rendered as clean accessible Next.js pages clearly stamped **Draft — for legal review before public launch**.

### G. Observability, Backups & Rollback
- Structured JSON logging (`pino`) with correlation IDs and secret redaction.
- Optional Sentry error tracking (`SENTRY_DSN`).
- `/api/health` (`{"status":"ok"}` for contract/liveness) and `/api/ready` (Postgres + Redis probe).
- Automated backup (`infra/scripts/backup-db.sh` via `pg_dump --format=custom`) and **tested restore drill** (`infra/scripts/verify-restore.sh` restores into a temp DB and verifies tables, row counts, and unique constraints).
- Expand/contract DB migrations so rolling back an app image version never breaks live queries.

---

## 5. Phased Build Plan

After your approval, we will build **one phase at a time**, run its tests, show exact results, explain key decisions, and **wait for your go-ahead** before starting the next phase.

| Phase | Scope | Verification Gate |
|---|---|---|
| **Phase 0: Workspace & Decisions** | Archive v1 prototype to branch `legacy-v1`, scaffold npm monorepo (`packages/shared`, `apps/api`, `apps/web`), Docker Compose (Postgres, Redis, 2 API hubs, proxy, web), GitHub Actions CI | Workspace typecheck + shared cricket unit tests |
| **Phase 1: Core Domain, DB & Auth** | Drizzle PostgreSQL schema & migrations (all constraints), Argon2id auth, expiring JWT + refresh rotation, password reset, account deletion, roles (`fan`/`admin`), strict CORS, validation, Redis auth rate limits | Unit + Auth/DB integration tests (duplicate constraints, role enforcement, token expiry, reset flow, deletion) |
| **Phase 2: Match Provider, Simulator & WS Replay Hub** | `MatchDataProvider` interface, `SimulatorMatchProvider` with Redis leader lock + monotonic `seq` + `cycle_id`, atomic ball ingest, scoreboard math, native `ws` gateway with subscribe-buffer-replay-drain, Redis Pub/Sub across 2 instances, `/api/matches`, `/balls?since=`, admin `/simulate` | Unit + WS replay race test + 2-instance Redis Pub/Sub test |
| **Phase 3: Predictions, Leaderboard & Moderated Chat** | Over predictions (lock + DB unique constraint + `10/3/0` scoring + leaderboard), chat Redis Lua rate limit (`5/10s`), moderation (`422`), reporting, user blocking, admin mute/delete + audit log | Contract + DB constraint + rate-limit + moderation/report/block tests |
| **Phase 4: Swappable AI Layer & Spend Cap** | `LlmProvider` interface (Gemini / OpenAI-compatible / deterministic fallback), Redis daily spend cap + `ai_usage_log`, async non-blocking commentary, **Ask the match** strictly via predefined read-only DB query tools + numeric verifier + refusal gate, 3-highlight innings summary | Unit + tool-grounding tests (no invented numbers, refusals, spend cap fallback, non-blocking commentary latency) |
| **Phase 5: Next.js Web Client (Mobile-First + A11y)** | Next.js App Router + TypeScript UI (scoreboard, live feed, scorecard, predictions, leaderboard, chat with report/block/admin actions, Ask AI, auth/reset/account deletion flows, loading/empty/error states, keyboard + screen-reader a11y, `/privacy` & `/terms` drafts) | Component/build checks + `next build` + E2E smoke test |
| **Phase 6: Contract Suite, Load Tests & Breakpoint Study** | Full contract test suite against exact contract, **50-client WS load test** (fan-out latency + reconnect replay), ramped load runs (e.g., 250 / 500 / 1000 / 2500+ clients) documenting exactly what breaks first (CPU, FD, PG write lock, Redis, egress) | Full test report + measured p50/p95/p99 latency numbers & bottleneck findings |
| **Phase 7: Observability, Backup/Restore Drill, CI/CD, Deployment & Rollback** | Pino structured logs, Sentry hook, `/api/ready`, `pg_dump` backup + **tested restore drill**, GitHub Actions CI/CD, persistent-WS host deployment configs, production `README.md`, and step-by-step rollback runbook | CI green + restore drill output + deployment verification |

---

## 6. Approved Decisions & Deferred Choices

- **Repository transition:** The existing prototype is preserved on `legacy-v1`; the v2 workspace is on `main`.
- **Postgres/Redis integration checks:** Use GitHub Actions service containers. Docker Desktop is not installed locally; do not install it as part of this phase.
- **LLM provider and spend cap:** Keep external LLM calls disabled until the provider and daily USD cap are approved. Decide before Phase 4.
- **Password-reset email:** Use Resend for the production mailer integration; secrets remain environment-only.
- **Hosting:** Defer vendor selection until Phase 7; keep the deployment portable and require persistent WebSocket support.
- **Refresh-token UX:** Use a rotating refresh token in an `HttpOnly; Secure; SameSite=Lax` cookie alongside the contract's Bearer access token.
- **Error tracking:** Structured logs only initially; revisit before deployment.
- **Production CORS origins:** Not decided yet. Keep development origins explicit and obtain the production domain allowlist before deployment.
- **Dependency lifecycle scripts:** npm 11 did not run install scripts for `argon2` or `esbuild`; `argon2` prebuilt bindings loaded and hashed cleanly in local Node 24 verification.

---

## 7. Key Architectural Trade-offs

| Decision | Chosen Approach | Alternative Considered | Trade-off |
|---|---|---|---|
| **Local dev persistence vs. prod HA** | `node:sqlite` (WAL + `BEGIN IMMEDIATE`) for instant zero-config local execution alongside Drizzle PostgreSQL schema in `apps/api/src/db/schema.ts` | Requiring Docker Postgres/Redis even for local dev | Zero friction to run & test locally on Windows; requires finishing the PG runtime swap before multi-replica HA writes in production. |
| **Realtime transport** | Native `ws` with single pre-serialized frame fan-out and subscribe→buffer→replay→dedupe-drain | Socket.IO / SSE polling | Lower protocol overhead, explicit `seq` watermark control, and zero-gap reconnect semantics; slightly more code to manage heartbeats and rooms. |
| **Infinite demo match loop** | Separate `match_cycles` (`cycle_id`) while `match_sequences.last_seq` never resets | Resetting `seq = 0` on loop | Predictions, summaries, and scoreboards never collide across loops, and WS clients never confuse old and new balls. |
| **Ask the Match grounding** | Pre-LLM refusal gate + predefined read-only query functions + strict numeric verification | Free-form LLM text-to-SQL | Prevents SQL injection, hallucinations, and off-topic replies; narrower set of supported question types until the full `generateWithTools` catalog is enabled. |
| **AI commentary latency** | Async post-broadcast enhancement with deterministic template fallback | Inline LLM call before WS broadcast | Live ball updates always deliver well under 1s and survive LLM outages/budget caps; upgraded commentary arrives slightly after the initial ball event. |
| **External live cricket data** | Official licensed JSON feed adapter (`CRICKET_API_KEY`) alongside clearly badged `SIMULATED` demo matches | HTML scraping | Legal compliance and stability; real-world fixtures depend on an API key and vendor quota rather than free scraping. |
| **Horizontal simulator leadership** | Redis `NX PX` leader lease (`krikbuzz:sim:leader`) | Running simulator on every pod | Prevents duplicate balls across 2+ replicas with automatic failover once all replicas share PostgreSQL. |
