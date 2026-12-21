import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { createApp } from '../server/app.js';

/**
 * Minimal RFC 6455 test WebSocket client using Node built-ins.
 */
function openTestWs(urlStr) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: url.hostname, port: Number(url.port) });
    const messages = [];
    const waiters = [];
    let upgraded = false;
    let buf = Buffer.alloc(0);

    const deliver = (obj) => {
      messages.push(obj);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(obj)) {
          const w = waiters.splice(i, 1)[0];
          clearTimeout(w.timer);
          w.resolve(obj);
        }
      }
    };

    const parseFrames = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) return;
        const payload = buf.subarray(offset, offset + len);
        buf = buf.subarray(offset + len);
        if (opcode === 0x1) {
          try {
            deliver(JSON.parse(payload.toString('utf8')));
          } catch {
            // ignore
          }
        }
      }
    };

    socket.on('connect', () => {
      socket.write(
        [
          `GET ${url.pathname}${url.search} HTTP/1.1`,
          `Host: ${url.host}`,
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Key: ${key}`,
          'Sec-WebSocket-Version: 13',
          '\r\n',
        ].join('\r\n')
      );
    });

    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buf.subarray(0, idx).toString('utf8');
        if (!head.includes('101')) {
          socket.destroy();
          return reject(new Error(`WS upgrade failed: ${head.split('\r\n')[0]}`));
        }
        upgraded = true;
        buf = buf.subarray(idx + 4);
        parseFrames();
        resolve({
          messages,
          waitFor(predicate, timeoutMs = 3000) {
            const existing = messages.find(predicate);
            if (existing) return Promise.resolve(existing);
            return new Promise((res, rej) => {
              const timer = setTimeout(() => {
                rej(new Error('Timed out waiting for WS message'));
              }, timeoutMs);
              waiters.push({ predicate, resolve: res, timer });
            });
          },
          close() {
            socket.end();
            socket.destroy();
          },
        });
        return;
      }
      parseFrames();
    });

    socket.on('error', reject);
  });
}

async function reqJson(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

test('contract: full REST + WebSocket replay + roles + predictions + chat + ask + innings summary', async () => {
  const app = await createApp({
    databasePath: ':memory:',
    enableSimulator: false,
    seedInitialBalls: 0,
    demoOvers: 2,
    geminiApiKey: '',
  });
  const info = await app.start(0, '127.0.0.1');
  const baseUrl = info.url;

  try {
    // 1. Health
    const health = await reqJson(baseUrl, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.data.status, 'ok');

    // 2. Auth: signup always assigns `fan`, never `admin`
    const signup = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan1@example.com', password: 'password123', name: 'Priya', role: 'admin' },
    });
    assert.equal(signup.status, 201);
    assert.ok(signup.data.token);
    assert.equal(signup.data.user.role, 'fan');
    const fanToken = signup.data.token;

    // Duplicate signup rejected
    const dup = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan1@example.com', password: 'password123', name: 'Priya 2' },
    });
    assert.equal(dup.status, 409);

    // Login as seeded admin
    const adminLogin = await reqJson(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: { email: app.config.adminEmail, password: app.config.adminPassword },
    });
    assert.equal(adminLogin.status, 200);
    assert.equal(adminLogin.data.user.role, 'admin');
    const adminToken = adminLogin.data.token;

    // 3. Admin-only enforcement on simulate
    assert.equal((await reqJson(baseUrl, '/api/matches/demo/simulate', { method: 'POST', body: {} })).status, 401);
    assert.equal((await reqJson(baseUrl, '/api/matches/demo/simulate', { method: 'POST', body: {}, token: fanToken })).status, 403);

    // 4. Matches list
    const matches = await reqJson(baseUrl, '/api/matches');
    assert.equal(matches.status, 200);
    assert.ok(matches.data.matches.some((m) => m.id === 'demo'));

    // 5. Predictions BEFORE over 1 starts
    const pred1 = await reqJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(pred1.status, 201);

    // Double prediction blocked
    const predDup = await reqJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 1, bucket: '0-5' },
    });
    assert.equal(predDup.status, 409);

    // Invalid bucket rejected
    const predBad = await reqJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fanToken,
      body: { innings: 1, over: 2, bucket: '99+' },
    });
    assert.equal(predBad.status, 400);

    // 6. Simulate 6 deterministic balls of Over 1 totaling 8 runs -> bucket '6-10' -> EXACT (+10 pts)
    const over1Runs = [1, 4, 0, 1, 2, 0];
    for (const r of over1Runs) {
      const sim = await reqJson(baseUrl, '/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: { runs: r, wicket: false, extra: null },
      });
      assert.equal(sim.status, 201);
    }

    // Over 1 is now locked for predictions
    const fan2 = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan2@example.com', password: 'password123', name: 'Rohan' },
    });
    const latePred = await reqJson(baseUrl, '/api/matches/demo/predictions', {
      method: 'POST',
      token: fan2.data.token,
      body: { innings: 1, over: 1, bucket: '6-10' },
    });
    assert.equal(latePred.status, 409);

    // Verify leaderboard scored Priya with 10 points
    const lb = await reqJson(baseUrl, '/api/matches/demo/leaderboard');
    assert.equal(lb.status, 200);
    assert.equal(lb.data.leaderboard[0].name, 'Priya');
    assert.equal(lb.data.leaderboard[0].points, 10);
    assert.equal(lb.data.leaderboard[0].exactHits, 1);

    // 7. GET balls?since=3 returns strictly seq 4, 5, 6
    const sinceRes = await reqJson(baseUrl, '/api/matches/demo/balls?since=3');
    assert.equal(sinceRes.status, 200);
    assert.deepEqual(
      sinceRes.data.balls.map((b) => b.seq),
      [4, 5, 6]
    );

    // 8. WebSocket replay with ?since=2 gets [3,4,5,6] in order BEFORE live seq 7
    const ws = await openTestWs(`${info.wsUrl}?matchId=demo&since=2`);
    await ws.waitFor((m) => m.type === 'sync_complete');
    const replayedSeqs = ws.messages.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(replayedSeqs, [3, 4, 5, 6]);

    // Trigger live ball 7 (completing innings 1 happens after ball 12)
    await reqJson(baseUrl, '/api/matches/demo/simulate', {
      method: 'POST',
      token: adminToken,
      body: { runs: 6, wicket: false, extra: null },
    });
    const ball7 = await ws.waitFor((m) => m.type === 'ball' && m.seq === 7);
    assert.equal(ball7.seq, 7);
    assert.equal(ball7.type, 'ball');

    // Finish innings 1 (balls 8..12) and verify G2 innings summary with 3 highlights arrives!
    for (let i = 0; i < 5; i += 1) {
      await reqJson(baseUrl, '/api/matches/demo/simulate', {
        method: 'POST',
        token: adminToken,
        body: { runs: 1, wicket: false, extra: null },
      });
    }
    const summaryMsg = await ws.waitFor((m) => m.type === 'innings_summary', 4000);
    assert.equal(summaryMsg.summary.innings, 1);
    assert.equal(summaryMsg.summary.highlights.length, 3);

    // 9. Chat moderation (422) and rate limit (5 / 10s -> 429)
    const abuse = await reqJson(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fanToken,
      body: { text: 'You are a fucking idiot' },
    });
    assert.equal(abuse.status, 422);

    // Abuse shouldn't be stored; send 5 clean messages rapidly (note: abuse hit RL slot 1, so check 429 within <= 5 more)
    const fan3 = await reqJson(baseUrl, '/api/auth/signup', {
      method: 'POST',
      body: { email: 'fan3@example.com', password: 'password123', name: 'Kabir' },
    });
    for (let i = 1; i <= 5; i += 1) {
      const msg = await reqJson(baseUrl, '/api/matches/demo/chat', {
        method: 'POST',
        token: fan3.data.token,
        body: { text: `Great shot #${i}!` },
      });
      assert.equal(msg.status, 201);
    }
    const limited = await reqJson(baseUrl, '/api/matches/demo/chat', {
      method: 'POST',
      token: fan3.data.token,
      body: { text: 'Sixth message too fast!' },
    });
    assert.equal(limited.status, 429);
    assert.ok(limited.headers.get('retry-after'));

    // Verify realtime chat arrived on WS
    const chatEvt = await ws.waitFor((m) => m.type === 'chat' && m.message.text === 'Great shot #1!');
    assert.equal(chatEvt.message.userName, 'Kabir');

    // 10. Ask the match (grounded + refusal)
    const askOk = await reqJson(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'Who is the top scorer?' },
    });
    assert.equal(askOk.status, 200);
    assert.ok(typeof askOk.data.answer === 'string' && askOk.data.answer.length > 10);
    assert.equal(askOk.data.refused, false);

    const askRefuse = await reqJson(baseUrl, '/api/matches/demo/ask', {
      method: 'POST',
      body: { question: 'What is the weather tomorrow in Mumbai?' },
    });
    assert.equal(askRefuse.status, 200);
    assert.equal(askRefuse.data.refused, true);

    ws.close();
  } finally {
    await app.stop();
  }
});
