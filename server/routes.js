import { extractBearerToken, hashPassword, publicUser, signToken, verifyPassword, verifyToken } from './auth.js';
import { buildMatchStatsSnapshot, computeMatchScoreboard } from './cricket.js';
import { isOverLocked, isValidBucket } from './predictions.js';
import { SlidingWindowRateLimiter } from './ratelimit.js';
import { moderateMessage } from './moderation.js';
import { askTheMatch } from './ai.js';
import { simulateNextBall } from './simulator.js';

const MAX_BODY_BYTES = 256 * 1024;

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function isValidEmail(email) {
  return typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

export function createApiRouter({ db, hub, config, pubsub }) {
  const chatRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: config.rateLimitMaxMessages || 5,
    windowMs: config.rateLimitWindowMs || 10_000,
  });

  function authenticate(req) {
    const token = extractBearerToken(req);
    if (!token) return null;
    const payload = verifyToken(token, config.jwtSecret);
    if (!payload) return null;
    const user = db.findUserById(payload.sub);
    if (!user) return null;
    return user;
  }

  function requireAuth(req, res) {
    const user = authenticate(req);
    if (!user) {
      sendJson(res, 401, { error: 'Authentication required. Send Authorization: Bearer <token>.' });
      return null;
    }
    return user;
  }

  function requireAdmin(req, res) {
    const user = requireAuth(req, res);
    if (!user) return null;
    if (user.role !== 'admin') {
      sendJson(res, 403, { error: 'Admin role required for this action.' });
      return null;
    }
    return user;
  }

  return async function handleApi(req, res, url) {
    const method = req.method || 'GET';
    const pathname = url.pathname;

    if (method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
      });
      res.end();
      return true;
    }

    if (!pathname.startsWith('/api/')) return false;

    try {
      // GET /api/health
      if (method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, {
          status: 'ok',
          instanceId: config.instanceId,
          pubsub: pubsub?.mode || 'memory',
          wsConnections: hub?.getTotalConnections() || 0,
          aiMode: config.geminiApiKey ? 'gemini' : 'grounded-local',
          uptimeSeconds: Math.floor(process.uptime()),
        });
        return true;
      }

      // POST /api/auth/signup
      if (method === 'POST' && pathname === '/api/auth/signup') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');
        const name = String(body.name || '').trim();

        if (!isValidEmail(email)) {
          sendJson(res, 400, { error: 'Please provide a valid email address.' });
          return true;
        }
        if (password.length < 6) {
          sendJson(res, 400, { error: 'Password must be at least 6 characters long.' });
          return true;
        }
        if (name.length < 2 || name.length > 60) {
          sendJson(res, 400, { error: 'Name must be between 2 and 60 characters.' });
          return true;
        }

        if (db.findUserByEmail(email)) {
          sendJson(res, 409, { error: 'An account with this email already exists.' });
          return true;
        }

        // Security invariant (M1): public signup ALWAYS creates a `fan` role, ignoring client input.
        const userRow = db.createUser({
          email,
          name,
          passwordHash: hashPassword(password),
          role: 'fan',
        });
        const user = publicUser(userRow);
        const token = signToken(user, config.jwtSecret, config.jwtTtlSeconds);
        sendJson(res, 201, { token, user });
        return true;
      }

      // POST /api/auth/login
      if (method === 'POST' && pathname === '/api/auth/login') {
        const body = await readJsonBody(req);
        const email = String(body.email || '').trim().toLowerCase();
        const password = String(body.password || '');

        if (!email || !password) {
          sendJson(res, 400, { error: 'Email and password are required.' });
          return true;
        }

        const userRow = db.findUserByEmail(email);
        if (!userRow || !verifyPassword(password, userRow.password_hash)) {
          sendJson(res, 401, { error: 'Invalid email or password.' });
          return true;
        }

        const user = publicUser(userRow);
        const token = signToken(user, config.jwtSecret, config.jwtTtlSeconds);
        sendJson(res, 200, { token, user });
        return true;
      }

      // GET /api/auth/me
      if (method === 'GET' && pathname === '/api/auth/me') {
        const user = requireAuth(req, res);
        if (!user) return true;
        sendJson(res, 200, { user: publicUser(user) });
        return true;
      }

      // GET /api/matches
      if (method === 'GET' && pathname === '/api/matches') {
        const matches = db.listMatches().map((m) => {
          const cycleBalls = db.getCycleBalls(m.id, m.currentCycle);
          const sb = computeMatchScoreboard(m, cycleBalls);
          return {
            ...m,
            score: sb.score,
            runs: sb.runs,
            wickets: sb.wickets,
            overs: sb.overs,
            runRate: sb.runRate,
            status: sb.status,
            latestSeq: sb.latestSeq,
            viewers: hub?.getRoomCount(m.id) || 0,
            scoreboard: sb,
          };
        });
        sendJson(res, 200, { matches });
        return true;
      }

      // Match-scoped routes: /api/matches/:id[/sub]
      const matchRoute = pathname.match(/^\/api\/matches\/([^/]+)(?:\/([^/]+))?$/);
      if (matchRoute) {
        const matchId = decodeURIComponent(matchRoute[1]);
        const sub = matchRoute[2] || '';
        const match = db.getMatch(matchId);
        if (!match) {
          sendJson(res, 404, { error: `Match '${matchId}' not found.` });
          return true;
        }

        // GET /api/matches/:id
        if (method === 'GET' && !sub) {
          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const scoreboard = computeMatchScoreboard(match, cycleBalls);
          const summaries = db.getInningsSummaries(matchId, match.currentCycle);
          sendJson(res, 200, { match, scoreboard, summaries, viewers: hub?.getRoomCount(matchId) || 0 });
          return true;
        }

        // GET /api/matches/:id/balls?since=<seq>
        if (method === 'GET' && sub === 'balls') {
          const sinceParam = url.searchParams.get('since');
          const since = sinceParam !== null && sinceParam !== '' ? Number(sinceParam) : 0;
          if (!Number.isFinite(since) || since < 0) {
            sendJson(res, 400, { error: 'Query param `since` must be a non-negative integer.' });
            return true;
          }
          const balls = db.getBallsSince(matchId, Math.floor(since));
          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const scoreboard = computeMatchScoreboard(match, cycleBalls);
          sendJson(res, 200, {
            matchId,
            since: Math.floor(since),
            latestSeq: db.getLatestSeq(matchId),
            balls,
            scoreboard,
          });
          return true;
        }

        // GET /api/matches/:id/predictions
        if (method === 'GET' && sub === 'predictions') {
          const user = requireAuth(req, res);
          if (!user) return true;
          const predictions = db.getUserPredictions(matchId, match.currentCycle, user.id);
          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const scoreboard = computeMatchScoreboard(match, cycleBalls);
          sendJson(res, 200, {
            matchId,
            cycle: match.currentCycle,
            openPredictionOver: scoreboard.openPredictionOver,
            predictions,
          });
          return true;
        }

        // POST /api/matches/:id/predictions
        if (method === 'POST' && sub === 'predictions') {
          const user = requireAuth(req, res);
          if (!user) return true;
          const body = await readJsonBody(req);
          const innings = Number(body.innings);
          const over = Number(body.over);
          const bucket = String(body.bucket || '').trim();

          if (![1, 2].includes(innings)) {
            sendJson(res, 400, { error: 'Field `innings` must be 1 or 2.' });
            return true;
          }
          if (!Number.isInteger(over) || over < 1) {
            sendJson(res, 400, { error: 'Field `over` must be a positive integer.' });
            return true;
          }
          if (!isValidBucket(bucket)) {
            sendJson(res, 400, { error: 'Field `bucket` must be one of "0-5", "6-10", or "11+".' });
            return true;
          }

          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const scoreboard = computeMatchScoreboard(match, cycleBalls);
          const startedOvers = new Set(
            scoreboard.innings[innings - 1].oversBreakdown.map((o) => o.over)
          );

          const lockCheck = isOverLocked({
            innings,
            over,
            activeInnings: scoreboard.activeInnings,
            oversPerInnings: match.oversPerInnings,
            startedOversForInnings: startedOvers,
            matchStatus: scoreboard.status,
          });
          if (lockCheck.locked) {
            sendJson(res, 409, { error: lockCheck.reason, locked: true });
            return true;
          }

          try {
            const prediction = db.createPrediction({
              matchId,
              cycle: match.currentCycle,
              userId: user.id,
              userName: user.name,
              innings,
              over,
              bucket,
            });
            sendJson(res, 201, { prediction });
          } catch (err) {
            if (String(err.message).includes('UNIQUE')) {
              sendJson(res, 409, {
                error: `You have already submitted a prediction for innings ${innings}, over ${over}.`,
                duplicate: true,
              });
              return true;
            }
            throw err;
          }
          return true;
        }

        // GET /api/matches/:id/leaderboard
        if (method === 'GET' && sub === 'leaderboard') {
          const leaderboard = db.getLeaderboard(matchId);
          sendJson(res, 200, { matchId, leaderboard });
          return true;
        }

        // GET /api/matches/:id/chat
        if (method === 'GET' && sub === 'chat') {
          const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit') || 50)));
          const messages = db.getRecentChatMessages(matchId, limit);
          sendJson(res, 200, { matchId, messages });
          return true;
        }

        // POST /api/matches/:id/chat
        if (method === 'POST' && sub === 'chat') {
          const user = requireAuth(req, res);
          if (!user) return true;
          const body = await readJsonBody(req);
          const text = String(body.text || '').trim();

          if (!text) {
            sendJson(res, 400, { error: 'Chat message `text` cannot be empty.' });
            return true;
          }
          if (text.length > 400) {
            sendJson(res, 400, { error: 'Chat message must be 400 characters or fewer.' });
            return true;
          }

          // 1. Sliding window rate limit: 5 messages per 10 seconds per user
          const rl = chatRateLimiter.check(user.id);
          if (!rl.allowed) {
            sendJson(
              res,
              429,
              {
                error: `Rate limit exceeded: max ${config.rateLimitMaxMessages || 5} messages per 10 seconds. Try again in ${rl.retryAfterSeconds}s.`,
                retryAfterSeconds: rl.retryAfterSeconds,
              },
              { 'Retry-After': String(rl.retryAfterSeconds) }
            );
            return true;
          }

          // 2. AI + rule-based moderation (HTTP 422 on abuse)
          const mod = await moderateMessage(text, config);
          if (mod.flagged) {
            sendJson(res, 422, {
              error: 'Message blocked by moderation.',
              reason: mod.reason,
              moderated: true,
              source: mod.source,
            });
            return true;
          }

          const message = db.insertChatMessage({
            matchId,
            userId: user.id,
            userName: user.name,
            userRole: user.role,
            text,
          });

          if (hub) {
            await hub.publish(matchId, {
              type: 'chat',
              matchId,
              message,
            });
          }

          sendJson(res, 201, { message });
          return true;
        }

        // POST /api/matches/:id/ask
        if (method === 'POST' && sub === 'ask') {
          const body = await readJsonBody(req);
          const question = String(body.question || '').trim();
          if (!question) {
            sendJson(res, 400, { error: 'Field `question` is required.' });
            return true;
          }
          if (question.length > 300) {
            sendJson(res, 400, { error: 'Question must be 300 characters or fewer.' });
            return true;
          }
          const cycleBalls = db.getCycleBalls(matchId, match.currentCycle);
          const snapshot = buildMatchStatsSnapshot(match, cycleBalls);
          const result = await askTheMatch(question, snapshot, config);
          sendJson(res, 200, result);
          return true;
        }

        // POST /api/matches/:id/simulate (ADMIN ONLY)
        if (method === 'POST' && sub === 'simulate') {
          const admin = requireAdmin(req, res);
          if (!admin) return true;
          const body = await readJsonBody(req);
          const count = Math.min(12, Math.max(1, Number(body.count || 1)));
          const overrides = body.overrides || (
            body.runs !== undefined || body.extra !== undefined || body.wicket !== undefined
              ? {
                  runs: body.runs,
                  extra: body.extra,
                  extraRuns: body.extraRuns,
                  wicket: body.wicket,
                  wicketType: body.wicketType,
                  batter: body.batter,
                  bowler: body.bowler,
                }
              : null
          );

          const results = [];
          for (let i = 0; i < count; i += 1) {
            const sim = await simulateNextBall({
              db,
              hub,
              config,
              matchId,
              overrides: i === 0 ? overrides : null,
            });
            results.push(sim);
          }

          const latest = results[results.length - 1];
          sendJson(res, 201, {
            matchId,
            simulatedCount: results.length,
            ball: latest.ball,
            balls: results.map((r) => r.ball),
            scoreboard: latest.scoreboard,
            scoredPredictions: results.flatMap((r) => r.scoredPredictions),
          });
          return true;
        }
      }

      // POST /api/push/subscribe (Bonus: Web Push wicket alerts)
      if (method === 'POST' && pathname === '/api/push/subscribe') {
        const user = authenticate(req);
        const body = await readJsonBody(req);
        if (!body.endpoint || typeof body.endpoint !== 'string') {
          sendJson(res, 400, { error: 'Valid push subscription `endpoint` is required.' });
          return true;
        }
        const sub = db.savePushSubscription({
          userId: user?.id || null,
          endpoint: body.endpoint,
          keys: body.keys || {},
        });
        sendJson(res, 201, { subscription: sub, totalSubscribers: db.countPushSubscriptions() });
        return true;
      }

      sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
      return true;
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500) {
        console.error('[api] unhandled error:', err);
      }
      sendJson(res, status, { error: status >= 500 ? 'Internal server error.' : err.message });
      return true;
    }
  };
}
