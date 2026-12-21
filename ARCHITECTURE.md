# Architecture — Krikbuzz Live

This document explains every layer of Krikbuzz Live and directly addresses the core engineering tradeoffs: **zero-gap reconnect replay**, **preventing AI hallucinations**, and **scaling bottlenecks at 100,000 concurrent fans**.

---

## System Overview

```text
  Mobile / Desktop PWA (public/)
  ├── Service Worker (sw.js): app-shell + offline scorecard cache + wicket alerts
  ├── REST client (Bearer JWT): auth, predictions, chat, ask, admin simulate
  └── WebSocket client (/ws?matchId=demo&since=<lastSeq>)
            │
            ▼
  Node.js 24 Server (server/)
  ├── routes.js      REST API + auth/role middleware + rate limit + moderation
  ├── ws.js          RFC 6455 WebSocket Hub (room fan-out + race-free replay)
  ├── pubsub.js      InMemoryPubSub / RESP2 RedisPubSub (multi-instance bus)
  ├── simulator.js   Always-live demo match driver (monotonic seq across loops)
  ├── cricket.js     Pure ball-accurate domain engine (overs, RR, stats snapshot)
  ├── predictions.js Bucket validation, over-locking, 10/3/0 scoring
  ├── moderation.js  Two-stage abuse filter (deterministic + optional Gemini)
  ├── ai.js          Non-blocking commentary, grounded Q&A + numeric verifier, innings summary
  └── db.js          SQLite (WAL mode) persistent store with atomic seq transactions
```

### Why Every Module Is Separated
- **Pure domain logic** (`server/cricket.js`, `server/predictions.js`, `server/ratelimit.js`) has zero I/O dependencies, making edge cases (wides, no-balls, leg-byes, exact/adjacent scoring, sliding windows) exhaustively unit-testable.
- **Persistent storage** (`server/db.js`) uses SQLite in WAL mode via Node 24's built-in `node:sqlite`, enforcing integrity with foreign keys, `CHECK` constraints, and `UNIQUE` indexes (`(match_id, seq)` and `(match_id, cycle, user_id, innings, over)`).
- **Non-blocking critical path:** A delivery is persisted and broadcast over WebSocket *before* AI commentary or innings summaries are generated via `setImmediate`, so LLM latency or outages never delay the scoreboard.

---

## Data Model

- `users`: `id`, `email` (unique), `name`, `password_hash` (`salt:scrypt`), `role` (`'fan' | 'admin'`).
- `matches`: `id` (`demo`, `classic-t20`), team metadata, `overs_per_innings`, `current_cycle`, `status`.
- `balls`: `UNIQUE(match_id, seq)` — stores every delivery with `cycle`, `innings`, `over_num`, `ball_in_over`, `display_over`, `batter`, `non_striker`, `bowler`, `runs`, `extra`, `total_runs`, `is_legal`, `wicket`, `wicket_type`, `commentary`, `commentary_source`.
- `predictions`: `UNIQUE(match_id, cycle, user_id, innings, over_num)` — enforces **one prediction per fan per over** at the database level. Stores `bucket`, `actual_runs`, `actual_bucket`, `points`, `outcome`.
- `chat_messages`: persisted clean fan chat messages (flagged messages are never inserted).
- `innings_summaries`: `UNIQUE(match_id, cycle, innings)` — persisted 3-highlight innings summaries.
- `push_subscriptions`: Web Push endpoints for wicket alerts.

### Continuous Demo Loop Without Breaking Replay
When the `demo` match finishes both innings, `advanceMatchCycle()` increments `matches.current_cycle` instead of truncating `balls` or resetting `seq`. The scoreboard computes stats for the active `cycle`, while **`seq` remains strictly monotonically increasing forever**. Any client reconnecting with `?since=142` always receives balls `143, 144, ...` with zero ambiguity.

---

## Walkthrough Q1: How Does a Reconnecting Fan Get Missed Balls?

The naive approach (`SELECT * FROM balls WHERE seq > since`, send them, *then* add the socket to the room) has a classic race condition: any live ball broadcast between the query and the room join is silently dropped.

Krikbuzz Live avoids both **gaps** and **duplicates** with a 4-step **subscribe-then-replay-then-drain** state machine in [`server/ws.js`](./server/ws.js):

1. **Subscribe first in `catchingUp` mode:** As soon as the WebSocket upgrades with `?matchId=<id>&since=<seq>`, the connection is added to `rooms.get(matchId)` with `conn.catchingUp = true` and `conn.lastSentSeq = since`.
2. **Buffer concurrent live events:** Any live broadcast arriving while catch-up is running sees `conn.catchingUp === true` and appends the event to `conn.pendingQueue` instead of writing out-of-order.
3. **Replay persisted rows in order:** The server queries `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC` and sends each missed ball (`type: "ball"`, `replayed: true`), advancing `conn.lastSentSeq`.
4. **Drain & deduplicate:** The server drains `conn.pendingQueue`, **skipping any ball where `event.seq <= conn.lastSentSeq`**, advances `conn.lastSentSeq`, sets `conn.catchingUp = false`, and sends `sync_complete`.

The browser client ([`public/app.js`](./public/app.js)) tracks `state.lastSeq`, reconnects with exponential backoff on drop using `?matchId=<id>&since=<lastSeq>`, and deduplicates in its `ballsBySeq` `Map` as defense in depth.

---

## Walkthrough Q2: How Do You Stop the AI From Inventing Stats?

Both commentary and "Ask the match" enforce **strict grounding** through three layers in [`server/ai.js`](./server/ai.js):

1. **Scope & refusal gate (pre-LLM):** Before any LLM call, `UNANSWERABLE_PATTERNS` catches questions that cannot be answered from stored ball-by-ball rows (future predictions like *"Who will win?"*, weather, pitch conditions, player salary/personal life, career/historical stats, ball speeds/telemetry). Those are immediately refused without invoking the model.
2. **Deterministic structured context:** The server computes an exact JSON snapshot (`buildMatchStatsSnapshot`) directly from SQLite balls (runs, wickets, overs, strike rates, economies, extras, partnerships, fall of wickets) and instructs the model to answer *only* from that JSON.
3. **Post-generation numeric grounding verifier:** `collectAllowedNumbers(context)` extracts every legitimate numeric token present in the stats snapshot. `verifyNumericGrounding(llmAnswer, allowed)` parses every number in the model's reply. If **any** number does not appear in `allowed`, the LLM response is rejected (`source: "grounded-engine-hallucination-blocked"`) and replaced with the deterministic grounded answer from `answerMatchQuestionDeterministic`.

Ball commentary uses the same verifier against the single delivery's fact packet, falling back instantly to a grounded template engine if Gemini times out, fails, or hallucinates a number.

---

## Walkthrough Q3: What Breaks First at 100,000 Fans?

In the current single-node design, the failure sequence under a spike to **100,000 concurrent fans** would be:

1. **First — OS / single-process WebSocket fan-out ceiling (~20k–60k sockets depending on RAM/ulimit):**
   - Each open TCP socket consumes kernel buffer memory (~64–128 KB) and a file descriptor.
   - Iterating 100,000 sockets synchronously on one Node.js event loop thread for a single ball (and again for commentary, chat, and leaderboard updates) pushes tail latency past 1 second and stalls HTTP API calls.
2. **Second — Chat & prediction write bursts hitting SQLite:**
   - SQLite WAL allows concurrent readers, but **only one writer at a time**. When 10,000 fans submit predictions in the last 3 seconds before an over locks or spam chat after a wicket, `BEGIN IMMEDIATE` write contention raises `SQLITE_BUSY` tail latency.
3. **Third — Reconnect thundering herd:**
   - If a cellular tower or load balancer blips and 50,000 clients simultaneously reconnect with `?since=<seq>`, running 50,000 synchronous SQLite range queries and sending large replay payloads saturates CPU, disk I/O, and egress bandwidth.
4. **Fourth — AI / moderation API rate limits & cost:**
   - Calling an external LLM synchronously on every chat message under heavy load hits provider RPM limits and piles up in-flight requests.

### Phased Scaling Architecture for 100k+ Fans
1. **Horizontal WebSocket gateway tier (already started in `G1`):** Run 10–20 stateless WS gateway pods (~5k–10k sockets each) behind a Layer-4/7 load balancer, connected via **Redis Pub/Sub** (or Kafka/NATS JetStream) so every ball is encoded once and fanned out in parallel across pods.
2. **Move writes to Postgres + hot Redis ring buffer:**
   - Replace SQLite with **PostgreSQL** (partitioned by `match_id`, pooled via PgBouncer) for users, predictions, and durable ball history.
   - Keep the **last ~300 balls per match in a Redis Stream / sorted set** so reconnect replays (`?since=<seq>`) hit RAM instead of Postgres.
3. **Coalesce & protect reconnects:**
   - Client reconnect backoff with random jitter (`base * 2^attempt + rand(0, 1000ms)`).
   - Edge CDN caching for read-heavy `GET /api/matches` and initial snapshots.
   - Drop or coalesce high-frequency fan chat bursts (e.g., 250ms batch frames per room) so wicket moments never drown the critical ball delivery channel (separate priority queue for `ball` vs `chat`).
4. **Moderation & AI scaling:**
   - Put chat moderation behind a fast local/classifier tier + async shadow-review queue for ambiguous messages; cache ball commentary by `(matchId, seq)` so only **one** LLM call runs per delivery regardless of whether 50 or 100,000 fans are watching.
