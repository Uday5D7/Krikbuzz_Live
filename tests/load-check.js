/**
 * Standalone load verifier against any running Krikbuzz Live instance.
 * Usage: node tests/load-check.js [http://127.0.0.1:3000] [clients=50]
 */
import net from 'node:net';
import crypto from 'node:crypto';

const targetUrl = process.argv[2] || 'http://127.0.0.1:3000';
const clientCount = Number(process.argv[3] || 50);
const parsed = new URL(targetUrl);
const wsHost = parsed.hostname;
const wsPort = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : 80));

function openClient() {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const socket = net.createConnection({ host: wsHost, port: wsPort });
    let upgraded = false;
    let buf = Buffer.alloc(0);
    const waiters = [];

    socket.on('connect', () => {
      socket.write(
        [
          'GET /ws?matchId=demo HTTP/1.1',
          `Host: ${parsed.host}`,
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
        upgraded = true;
        buf = buf.subarray(end + 4);
        resolve({
          waitForBall(timeoutMs = 5000) {
            return new Promise((res, rej) => {
              const t = setTimeout(() => rej(new Error('timeout')), timeoutMs);
              waiters.push((m) => {
                if (m.type === 'ball') {
                  clearTimeout(t);
                  res({ at: performance.now(), seq: m.seq });
                  return true;
                }
                return false;
              });
            });
          },
          close: () => socket.destroy(),
        });
      }
      while (buf.length >= 2) {
        const op = buf[0] & 0x0f;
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
        if (op === 0x1) {
          const msg = JSON.parse(payload.toString('utf8'));
          for (let i = waiters.length - 1; i >= 0; i -= 1) {
            if (waiters[i](msg)) waiters.splice(i, 1);
          }
        }
      }
    });
    socket.on('error', reject);
  });
}

console.log(`Connecting ${clientCount} WebSocket clients to ${targetUrl}/ws?matchId=demo ...`);
const clients = await Promise.all(Array.from({ length: clientCount }, () => openClient()));
const start = performance.now();
const results = await Promise.all(clients.map((c) => c.waitForBall(6000)));
const seqs = new Set(results.map((r) => r.seq));
const times = results.map((r) => r.at).sort((a, b) => a - b);
const spreadMs = times[times.length - 1] - times[0];

console.log(`Received ball seq(s): ${[...seqs].join(', ')}`);
console.log(`First-to-last client fan-out spread across ${clientCount} clients: ${spreadMs.toFixed(2)} ms (elapsed ${(times[times.length - 1] - start).toFixed(0)} ms)`);
clients.forEach((c) => c.close());
process.exit(spreadMs < 1000 ? 0 : 1);
