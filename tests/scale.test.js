import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { createApp } from '../server/app.js';

function connectWs(urlStr) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlStr);
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: url.hostname, port: Number(url.port) });
    socket.setNoDelay(true);
    let upgraded = false;
    let buf = Buffer.alloc(0);
    const events = [];
    const handlers = new Set();

    const dispatch = (msg) => {
      events.push(msg);
      for (const h of handlers) h(msg);
    };

    const parse = () => {
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        } else if (len === 127) {
          if (buf.length < 10) return;
          len = Number(buf.readBigUInt64BE(2));
          off = 10;
        }
        if (buf.length < off + len) return;
        const payload = buf.subarray(off, off + len);
        buf = buf.subarray(off + len);
        if (opcode === 0x1) {
          try {
            dispatch({ receivedAt: performance.now(), data: JSON.parse(payload.toString('utf8')) });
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
        const end = buf.indexOf('\r\n\r\n');
        if (end === -1) return;
        if (!buf.subarray(0, end).toString('utf8').includes('101')) {
          socket.destroy();
          return reject(new Error('WS handshake failed'));
        }
        upgraded = true;
        buf = buf.subarray(end + 4);
        parse();
        resolve({
          events,
          waitFor(pred, timeoutMs = 1500) {
            const hit = events.find(pred);
            if (hit) return Promise.resolve(hit);
            return new Promise((res, rej) => {
              const t = setTimeout(() => {
                handlers.delete(fn);
                rej(new Error('WS wait timeout'));
              }, timeoutMs);
              const fn = (ev) => {
                if (pred(ev)) {
                  clearTimeout(t);
                  handlers.delete(fn);
                  res(ev);
                }
              };
              handlers.add(fn);
            });
          },
          close() {
            socket.end();
            socket.destroy();
          },
        });
        return;
      }
      parse();
    });
    socket.on('error', reject);
  });
}

test('scale: 50 concurrent WebSocket clients receive every ball within 1 second', async () => {
  const app = await createApp({
    databasePath: ':memory:',
    enableSimulator: false,
    seedInitialBalls: 4,
    geminiApiKey: '',
  });
  const info = await app.start(0, '127.0.0.1');

  const clients = [];
  try {
    const loginRes = await fetch(`${info.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: app.config.adminEmail, password: app.config.adminPassword }),
    });
    const { token } = await loginRes.json();

    // Open 50 concurrent WS clients
    for (let i = 0; i < 50; i += 1) {
      clients.push(await connectWs(`${info.wsUrl}?matchId=demo`));
    }
    await Promise.all(clients.map((c) => c.waitFor((e) => e.data.type === 'connected')));

    const targetSeq = 5;
    const waitAll = Promise.all(
      clients.map((c) => c.waitFor((e) => e.data.type === 'ball' && e.data.seq === targetSeq, 1000))
    );

    const tStart = performance.now();
    const simRes = await fetch(`${info.url}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ runs: 4 }),
    });
    assert.equal(simRes.status, 201);

    const received = await waitAll;
    const latencies = received.map((r) => r.receivedAt - tStart).sort((a, b) => a - b);
    const maxLatency = latencies[latencies.length - 1];
    assert.equal(received.length, 50);
    assert.ok(maxLatency < 1000, `Expected max fan-out < 1000ms, got ${maxLatency.toFixed(1)}ms`);
    console.log(
      `[scale] 50 clients received ball #${targetSeq}: p50=${latencies[24].toFixed(1)}ms p95=${latencies[47].toFixed(1)}ms max=${maxLatency.toFixed(1)}ms`
    );
  } finally {
    clients.forEach((c) => c.close());
    await app.stop();
  }
});

test('scale: reconnect replay delivers zero gaps and zero duplicates under live traffic', async () => {
  const app = await createApp({
    databasePath: ':memory:',
    enableSimulator: false,
    seedInitialBalls: 2,
    geminiApiKey: '',
  });
  const info = await app.start(0, '127.0.0.1');
  try {
    const loginRes = await fetch(`${info.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: app.config.adminEmail, password: app.config.adminPassword }),
    });
    const { token } = await loginRes.json();

    // Client disconnects at seq 2; 5 balls happen while offline (seq 3..7)
    for (let i = 0; i < 5; i += 1) {
      await fetch(`${info.url}/api/matches/demo/simulate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ runs: 1 }),
      });
    }

    const ws = await connectWs(`${info.wsUrl}?matchId=demo&since=2`);
    await ws.waitFor((e) => e.data.type === 'sync_complete');

    // Now live ball 8 arrives
    await fetch(`${info.url}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ runs: 6 }),
    });
    await ws.waitFor((e) => e.data.type === 'ball' && e.data.seq === 8);

    const seqs = ws.events.filter((e) => e.data.type === 'ball').map((e) => e.data.seq);
    assert.deepEqual(seqs, [3, 4, 5, 6, 7, 8]);
    ws.close();
  } finally {
    await app.stop();
  }
});

test('G1 pub/sub scaling: 2 independent hub instances fan out balls across shared broker', async () => {
  const sharedBus = new EventEmitter();
  const app1 = await createApp({
    databasePath: ':memory:',
    enableSimulator: false,
    seedInitialBalls: 2,
    instanceId: 'hub-1',
    sharedBus,
    geminiApiKey: '',
  });
  const app2 = await createApp({
    databasePath: ':memory:',
    enableSimulator: false,
    seedInitialBalls: 2,
    instanceId: 'hub-2',
    sharedBus,
    geminiApiKey: '',
  });
  const info1 = await app1.start(0, '127.0.0.1');
  const info2 = await app2.start(0, '127.0.0.1');

  try {
    // Fan connects to hub-2
    const fanOnHub2 = await connectWs(`${info2.wsUrl}?matchId=demo`);
    await fanOnHub2.waitFor((e) => e.data.type === 'connected');

    // Admin logs in and simulates on hub-1
    const loginRes = await fetch(`${info1.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: app1.config.adminEmail, password: app1.config.adminPassword }),
    });
    const { token } = await loginRes.json();
    await fetch(`${info1.url}/api/matches/demo/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ runs: 6 }),
    });

    // Fan on hub-2 MUST receive the ball published by hub-1!
    const received = await fanOnHub2.waitFor((e) => e.data.type === 'ball' && e.data.seq === 3, 1000);
    assert.equal(received.data.seq, 3);
    assert.equal(received.data.instanceId, 'hub-1');
    fanOnHub2.close();
  } finally {
    await app1.stop();
    await app2.stop();
  }
});
