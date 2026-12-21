# Krikbuzz Live

A real-time, mobile-first cricket match centre built for sub-second ball updates, zero-gap reconnect replay, over-by-over predictions, AI-moderated fan chat, and grounded AI commentary/Q&A.

Zero mandatory npm dependencies — runs directly on **Node.js 24+** built-ins (`node:http`, `node:sqlite`, `node:crypto`, `node:net`, `node:test`) with a zero-build PWA frontend and optional **Gemini API** + **Redis Pub/Sub** scaling.

---

## Quick Start

```bash
# 1. Start the server (auto-seeds SQLite DB + starts always-live `demo` match)
npm start

# 2. Open in browser (mobile-first, responsive)
http://localhost:3000
```

> The `demo` match begins with 14 seeded deliveries so the scoreboard, active batters, bowler, and commentary are alive immediately, then bowls a new ball every **2.5 seconds** and loops continuously while keeping `seq` strictly increasing forever.

### Optional Environment Variables

Copy `.env.example` to `.env` to customize:

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3000` | HTTP + WebSocket port |
| `DATABASE_PATH` | `./data/krikbuzz.db` | Persistent SQLite (WAL) database file |
| `JWT_SECRET` | dev secret | HS256 signing key (set a strong random value in prod) |
| `ADMIN_EMAIL` | `admin@krikbuzz.live` | Seeded admin login email |
| `ADMIN_PASSWORD` | `Admin@123` | Seeded admin login password |
| `SIMULATOR_INTERVAL_MS` | `2500` | Delay between simulated deliveries on `demo` |
| `DEMO_OVERS` | `10` | Overs per innings on `demo` |
| `GEMINI_API_KEY` | *(empty)* | Enables Gemini API (`v1/interactions`) for commentary, Q&A, moderation & innings summaries; falls back to grounded local engines when unset |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Fast model for commentary, moderation & summaries |
| `GEMINI_QA_MODEL` | `gemini-4-hydrogen` | Model for grounded "Ask the match" Q&A |
| `REDIS_URL` | *(empty)* | Enables RESP2 Redis Pub/Sub for multi-instance WebSocket scaling (`G1`) |

### Horizontal Scaling (2 Instances + Redis)

```bash
docker compose up --build
```

Spins up `redis`, `app-1` (port `3001`, simulator leader), and `app-2` (port `3002`, receives all live events via Redis Pub/Sub).

---

## Required API & WebSocket Contract

| Method / Path | Auth | Behavior |
|---|---|---|
| `GET /api/health` | Public | `{ "status": "ok", instanceId, pubsub, wsConnections, aiMode }` |
| `POST /api/auth/signup` | Public | `{ email, password, name }` → `201 { token, user }` (always role `fan`) |
| `POST /api/auth/login` | Public | `{ email, password }` → `200 { token, user }` |
| `GET /api/auth/me` | Bearer | Returns current authenticated user |
| `GET /api/matches` | Public | Lists matches with live scoreboards |
| `GET /api/matches/:id` | Public | Full match state, scoreboard, and innings summaries |
| `GET /api/matches/:id/balls?since=<seq>` | Public | `{ balls: [...] }` strictly after `seq` in ascending order |
| `WS /ws?matchId=<id>&since=<seq>` | Public | Replays every missed ball (`type: "ball"`, increasing integer `seq`) in order before streaming live ones |
| `POST /api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`). Locked once over starts (`409`), max 1 per fan per over (`409`) |
| `GET /api/matches/:id/predictions` | Bearer | Authenticated fan's predictions for current cycle |
| `GET /api/matches/:id/leaderboard` | Public | Live ranked leaderboard (`+10` exact, `+3` adjacent, `0` otherwise) |
| `GET /api/matches/:id/chat` | Public | Recent moderated chat messages |
| `POST /api/matches/:id/chat` | Bearer | `{ text }`. Sliding-window rate limit `5 / 10s` (`429` + `Retry-After`) and AI moderation (`422` on abuse) |
| `POST /api/matches/:id/ask` | Public | `{ question }` → `{ answer, grounded, refused, source }` |
| `POST /api/matches/:id/simulate` | **Admin only** | `401` unauth, `403` fan, `201` admin. Accepts optional `{ count, runs, extra, wicket, wicketType }` |
| `POST /api/push/subscribe` | Optional | Stores Web Push subscription for wicket alerts |

---

## Feature Checklist

### Mandatory
- **M1 Auth & Roles:** `scrypt` salted password hashing + constant-time comparison, HS256 JWT tokens, signup locked to `fan`, server-enforced `admin` guard on `/simulate`.
- **M2 Live Feed & Scoreboard:** Atomic `seq` allocation via SQLite `BEGIN IMMEDIATE`; exact cricket math (wides & no-balls excluded from legal balls/overs; byes/leg-byes included; exact strike rates, economies, partnerships, and fall of wickets).
- **M3 Realtime & Replay:** RFC 6455 WebSocket hub with single-frame fan-out (measured **< 11 ms max** across 50 concurrent clients) and race-condition-free buffer-then-drain catch-up on `?since=<seq>`.
- **M4 Predictions & Leaderboard:** Unique constraint `(match_id, cycle, user_id, innings, over)`, server-side over-lock check, automatic scoring on over completion (`10` exact / `3` adjacent / `0` miss), live WS leaderboard broadcast.
- **M5 Fan Chat:** Realtime WS broadcast, sliding-window rate limiter (`5 msgs / 10s` → `429`), two-stage moderation (deterministic + leetspeak/Hinglish rules + optional Gemini → `422`).
- **M6 AI Features:** Non-blocking async commentary generated strictly from delivery data (never delays live ball broadcast), plus grounded "Ask the match" with scope guard and numeric grounding verifier.
- **M7 Product Quality:** Mobile-first dark broadcast UI, loading skeletons, empty/error states, offline banner, keyboard-accessible tabs (`role="tablist"` + arrow keys), `aria-live="polite"` score updates, and `aria-live="assertive"` wicket alerts.

### Good to Have
- **G1 Multi-Instance Pub/Sub:** Unified `PubSub` adapter (`InMemoryPubSub` + zero-dep RESP2 `RedisPubSub`) with `docker-compose.yml` and 2-instance integration test.
- **G2 Innings Summary:** Automatic 3-highlight grounded summary card persisted and broadcast when an innings finishes.

### Bonus
- **Offline PWA Scorecard:** `manifest.webmanifest`, vector icon, `sw.js` app-shell + network-first API caching, and `localStorage` snapshot hydration.
- **Wicket Push Alerts:** Opt-in browser Notification toggle firing via Service Worker `showNotification` on every wicket.
- **Voice "Ask the match":** Web Speech API microphone button with live transcript preview + read-aloud (`speechSynthesis`) button on answers.

---

## Testing

```bash
# Run unit, full contract, 50-client WS scale, reconnect replay, and 2-instance pub/sub tests
npm test

# Run standalone load check against a running server
npm run test:load -- http://127.0.0.1:3000 50
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete system design and walkthrough answers.
