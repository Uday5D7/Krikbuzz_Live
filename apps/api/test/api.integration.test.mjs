import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';

async function availablePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  return port;
}

async function waitForReady(baseUrl, child, getStderr) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`API exited early: ${getStderr()}`);
    }
    try {
      const res = await fetch(`${baseUrl}/api/ready`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 60));
  }
  throw new Error(`API not ready in time: ${getStderr()}`);
}

function extractRefreshCookie(res) {
  const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  for (const c of setCookies) {
    if (c.startsWith('krikbuzz_rt=')) {
      return c.split(';')[0];
    }
  }
  return null;
}

test('full API contract, auth lifecycle, RBAC, WS replay, scoring, moderation & Ask AI', async (context) => {
  const port = await availablePort();
  const tempDir = mkdtempSync(join(tmpdir(), 'krikbuzz-int-'));
  const baseUrl = `http://127.0.0.1:${port}`;
  const adminEmail = 'admin@test.local';
  const adminPassword = 'StrongAdminPassword1!';

  const child = spawn(process.execPath, ['dist/main.js'], {
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: join(tempDir, 'int.db'),
      ENABLE_SIMULATOR: 'false',
      REDIS_URL: '',
      ADMIN_EMAIL: adminEmail,
      ADMIN_PASSWORD: adminPassword,
      DEMO_OVERS: '10',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });

  context.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => child.once('exit', resolve));
    }
    rmSync(tempDir, { recursive: true, force: true });
  });

  await waitForReady(baseUrl, child, () => stderr);

  // 1. Live matches seeded immediately & CORS loopback support
  const matchesRes = await fetch(`${baseUrl}/api/matches`, {
    headers: { Origin: 'http://127.0.0.1:3000' },
  });
  assert.equal(matchesRes.status, 200);
  assert.equal(matchesRes.headers.get('access-control-allow-origin'), 'http://127.0.0.1:3000');
  const { matches } = await matchesRes.json();
  assert.ok(matches.length >= 3);
  const demo = matches.find((m) => m.match.id === 'demo');
  assert.ok(demo);
  const initialSeq = demo.match.lastSeq;
  assert.ok(initialSeq >= 10);

  // 2. Public signup always creates role=fan + refresh cookie rotation
  const signupRes = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'fan@test.local',
      password: 'FanPassword123!',
      name: 'Ravi Fan',
      role: 'admin',
    }),
  });
  assert.equal(signupRes.status, 201);
  const fanCookie1 = extractRefreshCookie(signupRes);
  assert.ok(fanCookie1);
  const fanAuth = await signupRes.json();
  assert.equal(fanAuth.user.role, 'fan');
  assert.ok(fanAuth.token);

  const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: fanCookie1 },
  });
  assert.equal(refreshRes.status, 200);
  const fanCookie2 = extractRefreshCookie(refreshRes);
  assert.ok(fanCookie2);
  const staleRefresh = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: fanCookie1 },
  });
  assert.equal(staleRefresh.status, 401);

  const signup2 = await fetch(`${baseUrl}/api/auth/signup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'fan2@test.local',
      password: 'FanPassword123!',
      name: 'Priya Fan',
    }),
  });
  assert.equal(signup2.status, 201);
  const fan2Auth = await signup2.json();

  // Password reset flow
  const forgotRes = await fetch(`${baseUrl}/api/auth/forgot-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan2@test.local' }),
  });
  assert.equal(forgotRes.status, 200);
  const { devResetToken } = await forgotRes.json();
  assert.ok(devResetToken);
  const resetRes = await fetch(`${baseUrl}/api/auth/reset-password`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: devResetToken, password: 'NewFanPassword456!' }),
  });
  assert.equal(resetRes.status, 200);
  const reloginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'fan2@test.local', password: 'NewFanPassword456!' }),
  });
  assert.equal(reloginRes.status, 200);

  // 3. Admin-only /simulate enforcement (401 unauth, 403 fan, 201 admin)
  const simUnauth = await fetch(`${baseUrl}/api/matches/demo/simulate`, { method: 'POST' });
  assert.equal(simUnauth.status, 401);

  const simFan = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${fanAuth.token}` },
  });
  assert.equal(simFan.status, 403);

  const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminEmail, password: adminPassword }),
  });
  assert.equal(adminLogin.status, 200);
  const adminAuth = await adminLogin.json();
  assert.equal(adminAuth.user.role, 'admin');

  // 4. Predictions: lock, uniqueness & 10/3/0 scoring
  const lockedPred = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanAuth.token}` },
    body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
  });
  assert.equal(lockedPred.status, 409);

  const okPred1 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanAuth.token}` },
    body: JSON.stringify({ innings: 1, over: 4, bucket: '6-10' }),
  });
  assert.equal(okPred1.status, 201);

  const okPred2 = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Auth.token}` },
    body: JSON.stringify({ innings: 1, over: 4, bucket: '0-5' }),
  });
  assert.equal(okPred2.status, 201);

  const dupPred = await fetch(`${baseUrl}/api/matches/demo/predictions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanAuth.token}` },
    body: JSON.stringify({ innings: 1, over: 4, bucket: '11+' }),
  });
  assert.equal(dupPred.status, 409);

  // 5. Simulate through end of over 4 with 1 run/ball (6 runs in over 4)
  const detailBefore = await (await fetch(`${baseUrl}/api/matches/demo`)).json();
  const legalSoFar = detailBefore.scoreboard.innings[0].legalBalls;
  const ballsNeededForOver4 = 24 - legalSoFar;
  assert.ok(ballsNeededForOver4 > 0);
  const simAdmin = await fetch(`${baseUrl}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminAuth.token}` },
    body: JSON.stringify({ count: ballsNeededForOver4, runs: 1 }),
  });
  assert.equal(simAdmin.status, 201);

  const replayedSeqs = [];
  let syncCount = 0;
  await new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${initialSeq}`);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error('WS replay timed out'));
    }, 5000);
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ball') replayedSeqs.push(msg.seq);
      if (msg.type === 'sync_complete') {
        syncCount = msg.replayedCount;
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    });
    ws.on('error', reject);
  });

  const expectedSeqs = Array.from({ length: ballsNeededForOver4 }, (_, i) => initialSeq + 1 + i);
  assert.deepEqual(replayedSeqs, expectedSeqs);
  assert.equal(syncCount, ballsNeededForOver4);

  const lbRes = await fetch(`${baseUrl}/api/matches/demo/leaderboard`);
  assert.equal(lbRes.status, 200);
  const { entries } = await lbRes.json();
  assert.equal(entries.length, 2);
  assert.equal(entries[0].userId, fanAuth.user.id);
  assert.equal(entries[0].points, 10);
  assert.equal(entries[1].userId, fan2Auth.user.id);
  assert.equal(entries[1].points, 3);

  // 6. Chat rate limit, moderation, report, block, mute, delete
  let lastChatId = '';
  for (let i = 0; i < 5; i += 1) {
    const okChat = await fetch(`${baseUrl}/api/matches/demo/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanAuth.token}` },
      body: JSON.stringify({ text: `Great shot #${i + 1}!` }),
    });
    assert.equal(okChat.status, 201);
    lastChatId = (await okChat.json()).message.id;
  }
  const rlChat = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanAuth.token}` },
    body: JSON.stringify({ text: 'One too fast' }),
  });
  assert.equal(rlChat.status, 429);

  const badChat = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminAuth.token}` },
    body: JSON.stringify({ text: 'You are such an 1di0t!' }),
  });
  assert.equal(badChat.status, 422);

  const reportRes = await fetch(`${baseUrl}/api/chat/${lastChatId}/report`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Auth.token}` },
    body: JSON.stringify({ reason: 'Spam test' }),
  });
  assert.equal(reportRes.status, 201);

  const reportsAdmin = await fetch(`${baseUrl}/api/admin/reports`, {
    headers: { Authorization: `Bearer ${adminAuth.token}` },
  });
  assert.equal(reportsAdmin.status, 200);
  assert.ok((await reportsAdmin.json()).reports.length >= 1);

  const blockRes = await fetch(`${baseUrl}/api/users/${fanAuth.user.id}/block`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${fan2Auth.token}` },
  });
  assert.equal(blockRes.status, 200);
  const blockedFeed = await (
    await fetch(`${baseUrl}/api/matches/demo/chat`, {
      headers: { Authorization: `Bearer ${fan2Auth.token}` },
    })
  ).json();
  assert.equal(blockedFeed.messages.some((m) => m.userId === fanAuth.user.id), false);

  const muteRes = await fetch(`${baseUrl}/api/admin/users/${fan2Auth.user.id}/mute`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminAuth.token}` },
    body: JSON.stringify({ minutes: 10 }),
  });
  assert.equal(muteRes.status, 200);
  const mutedPost = await fetch(`${baseUrl}/api/matches/demo/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Auth.token}` },
    body: JSON.stringify({ text: 'Should be muted' }),
  });
  assert.equal(mutedPost.status, 403);

  const delMsgRes = await fetch(`${baseUrl}/api/admin/chat/${lastChatId}`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${adminAuth.token}` },
  });
  assert.equal(delMsgRes.status, 200);

  // 7. Ask AI grounded live stats + off-topic refusal
  const askScore = await fetch(`${baseUrl}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the current score and run rate?' }),
  });
  assert.equal(askScore.status, 200);
  const scoreAns = await askScore.json();
  assert.equal(scoreAns.grounded, true);
  assert.equal(scoreAns.refused, false);
  assert.match(scoreAns.answer, /India/i);

  const askWeather = await fetch(`${baseUrl}/api/matches/demo/ask`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ question: 'What is the weather forecast tomorrow?' }),
  });
  assert.equal(askWeather.status, 200);
  assert.equal((await askWeather.json()).refused, true);

  // 8. Logout & Account deletion
  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { Cookie: fanCookie2 },
  });
  assert.equal(logoutRes.status, 200);

  const delRes = await fetch(`${baseUrl}/api/auth/me`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${fanAuth.token}` },
  });
  assert.equal(delRes.status, 200);

  const meAfterDel = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${fanAuth.token}` },
  });
  assert.equal(meAfterDel.status, 401);
});
