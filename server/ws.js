import crypto from 'node:crypto';
import { computeMatchScoreboard } from './cricket.js';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Encodes a UTF-8 text string into an unmasked RFC 6455 WebSocket frame.
 */
function encodeFrame(opcode, payloadBuffer) {
  const len = payloadBuffer.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function encodeTextFrame(text) {
  return encodeFrame(0x1, Buffer.from(text, 'utf8'));
}

/**
 * Minimal, standards-compliant RFC 6455 WebSocket connection wrapper over a TCP socket.
 */
class WsConnection {
  constructor(socket, matchId, clientId) {
    this.socket = socket;
    this.matchId = matchId;
    this.clientId = clientId;
    this.closed = false;
    this.alive = true;
    this.catchingUp = false;
    this.lastSentSeq = 0;
    this.pendingQueue = [];
    this.buffer = Buffer.alloc(0);
    this.onClose = null;
    this.onMessage = null;

    socket.setNoDelay(true);
    socket.on('data', (chunk) => this.handleData(chunk));
    socket.on('close', () => this.cleanup());
    socket.on('error', () => this.cleanup());
  }

  sendJson(obj) {
    if (this.closed || this.socket.destroyed) return false;
    const raw = JSON.stringify(obj);
    return this.sendRaw(raw);
  }

  sendRaw(raw) {
    if (this.closed || this.socket.destroyed) return false;
    // Basic backpressure guard for slow clients (drop non-critical buffers above 4 MB)
    if (this.socket.writableLength > 4 * 1024 * 1024) {
      this.close(1008, 'Slow consumer');
      return false;
    }
    try {
      this.socket.write(encodeTextFrame(raw));
      return true;
    } catch {
      this.cleanup();
      return false;
    }
  }

  ping() {
    if (this.closed || this.socket.destroyed) return;
    try {
      this.socket.write(encodeFrame(0x9, Buffer.alloc(0)));
    } catch {
      this.cleanup();
    }
  }

  close(code = 1000, reason = '') {
    if (this.closed) return;
    this.closed = true;
    try {
      const reasonBuf = Buffer.from(reason, 'utf8').subarray(0, 120);
      const payload = Buffer.alloc(2 + reasonBuf.length);
      payload.writeUInt16BE(code, 0);
      reasonBuf.copy(payload, 2);
      this.socket.write(encodeFrame(0x8, payload));
      this.socket.end();
    } catch {
      this.socket.destroy();
    }
    if (this.onClose) this.onClose();
  }

  cleanup() {
    if (this.closed) return;
    this.closed = true;
    if (this.onClose) this.onClose();
  }

  handleData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          this.close(1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskOffset = offset;
      if (masked) offset += 4;
      if (this.buffer.length < offset + payloadLen) return;

      const payload = Buffer.from(this.buffer.subarray(offset, offset + payloadLen));
      if (masked) {
        const maskKey = this.buffer.subarray(maskOffset, maskOffset + 4);
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= maskKey[i & 3];
        }
      }
      this.buffer = this.buffer.subarray(offset + payloadLen);

      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        try {
          this.socket.write(encodeFrame(0xa, payload));
        } catch {
          this.cleanup();
        }
        continue;
      }
      if (opcode === 0xa) {
        this.alive = true;
        continue;
      }
      if (opcode === 0x1 && this.onMessage) {
        this.onMessage(payload.toString('utf8'));
      }
    }
  }
}

/**
 * WebSocket Hub with:
 * - Room-based fan-out (`matchId` -> Set<WsConnection>)
 * - Pre-serialized single JSON frame encoding for fast broadcast to 1,000+ sockets
 * - Race-condition-free catch-up replay for `?since=<seq>` reconnects
 * - Cross-instance fan-out via PubSub adapter (InMemory or Redis)
 */
export class WebSocketHub {
  constructor({ db, pubsub, instanceId = 'instance-1' }) {
    this.db = db;
    this.pubsub = pubsub;
    this.instanceId = instanceId;
    this.rooms = new Map(); // matchId -> Set<WsConnection>
    this.nextClientId = 1;
    this.channel = 'krikbuzz:events';

    this.heartbeat = setInterval(() => {
      for (const room of this.rooms.values()) {
        for (const conn of room) {
          if (!conn.alive) {
            conn.close(1001, 'Heartbeat timeout');
            continue;
          }
          conn.alive = false;
          conn.ping();
        }
      }
    }, 25_000);
    this.heartbeat.unref?.();
  }

  async init() {
    if (this.pubsub) {
      await this.pubsub.subscribe(this.channel, (event) => {
        if (!event || !event.matchId) return;
        this.deliverLocal(event.matchId, event);
      });
    }
  }

  attach(httpServer) {
    httpServer.on('upgrade', (req, socket) => {
      this.handleUpgrade(req, socket);
    });
  }

  handleUpgrade(req, socket) {
    let url;
    try {
      url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    } catch {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    if (url.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }

    const key = req.headers['sec-websocket-key'];
    if (!key || typeof key !== 'string') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const matchId = url.searchParams.get('matchId') || 'demo';
    const match = this.db.getMatch(matchId);
    if (!match) {
      socket.write('HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\n\r\nMatch not found');
      socket.destroy();
      return;
    }

    const acceptKey = crypto
      .createHash('sha1')
      .update(`${key}${WS_MAGIC_GUID}`)
      .digest('base64');

    socket.write(
      [
        'HTTP/1.1 101 Switching Protocols',
        'Upgrade: websocket',
        'Connection: Upgrade',
        `Sec-WebSocket-Accept: ${acceptKey}`,
        `X-Krikbuzz-Instance: ${this.instanceId}`,
        '\r\n',
      ].join('\r\n')
    );

    const conn = new WsConnection(socket, matchId, this.nextClientId++);
    const sinceParam = url.searchParams.get('since');
    const hasSince = sinceParam !== null && sinceParam !== '' && Number.isInteger(Number(sinceParam)) && Number(sinceParam) >= 0;
    const sinceSeq = hasSince ? Number(sinceParam) : null;

    // 1. Register client in room FIRST before reading DB so zero live balls are missed during catch-up.
    conn.catchingUp = true;
    conn.lastSentSeq = sinceSeq ?? 0;
    this.addConnection(matchId, conn);

    conn.onClose = () => this.removeConnection(matchId, conn);
    conn.onMessage = (raw) => this.handleClientMessage(conn, raw);

    // 2. Hydrate / replay missed balls in strictly ascending seq order.
    try {
      const cycleBalls = this.db.getCycleBalls(matchId, match.currentCycle);
      const scoreboard = computeMatchScoreboard(match, cycleBalls);
      const summaries = this.db.getInningsSummaries(matchId, match.currentCycle);

      if (hasSince) {
        const missed = this.db.getBallsSince(matchId, sinceSeq);
        let replayedCount = 0;
        for (const ball of missed) {
          conn.sendJson({
            type: 'ball',
            seq: ball.seq,
            matchId,
            ball,
            replayed: true,
          });
          if (ball.seq > conn.lastSentSeq) conn.lastSentSeq = ball.seq;
          replayedCount += 1;
        }
        // Drain any live events buffered while replaying, deduplicating by seq
        for (const queued of conn.pendingQueue) {
          if (queued.type === 'ball' && queued.seq <= conn.lastSentSeq) continue;
          if (queued.type === 'ball' && queued.seq > conn.lastSentSeq) conn.lastSentSeq = queued.seq;
          conn.sendJson(queued);
        }
        conn.pendingQueue.length = 0;
        conn.catchingUp = false;

        conn.sendJson({
          type: 'sync_complete',
          matchId,
          since: sinceSeq,
          lastSeq: conn.lastSentSeq,
          replayedCount,
          scoreboard,
          summaries,
          instanceId: this.instanceId,
          viewers: this.getRoomCount(matchId),
        });
      } else {
        const recentBalls = cycleBalls.slice(-24);
        conn.lastSentSeq = scoreboard.latestSeq;
        conn.sendJson({
          type: 'connected',
          matchId,
          latestSeq: scoreboard.latestSeq,
          scoreboard,
          recentBalls,
          summaries,
          instanceId: this.instanceId,
          viewers: this.getRoomCount(matchId),
        });
        for (const queued of conn.pendingQueue) {
          if (queued.type === 'ball' && queued.seq <= conn.lastSentSeq) continue;
          if (queued.type === 'ball' && queued.seq > conn.lastSentSeq) conn.lastSentSeq = queued.seq;
          conn.sendJson(queued);
        }
        conn.pendingQueue.length = 0;
        conn.catchingUp = false;
      }

      // Broadcast updated viewer count
      this.deliverLocal(matchId, {
        type: 'viewers',
        matchId,
        count: this.getRoomCount(matchId),
      });
    } catch {
      conn.close(1011, 'Sync failed');
    }
  }

  handleClientMessage(conn, raw) {
    try {
      const msg = JSON.parse(raw);
      if (msg.type === 'ping') {
        conn.sendJson({ type: 'pong', ts: Date.now() });
      }
      // Optional in-socket replay request: { type: "sync", since: 12 }
      if (msg.type === 'sync' && Number.isInteger(Number(msg.since)) && Number(msg.since) >= 0) {
        const missed = this.db.getBallsSince(conn.matchId, Number(msg.since));
        for (const ball of missed) {
          conn.sendJson({ type: 'ball', seq: ball.seq, matchId: conn.matchId, ball, replayed: true });
          if (ball.seq > conn.lastSentSeq) conn.lastSentSeq = ball.seq;
        }
      }
    } catch {
      // Ignore invalid client JSON
    }
  }

  addConnection(matchId, conn) {
    if (!this.rooms.has(matchId)) {
      this.rooms.set(matchId, new Set());
    }
    this.rooms.get(matchId).add(conn);
  }

  removeConnection(matchId, conn) {
    const room = this.rooms.get(matchId);
    if (!room) return;
    room.delete(conn);
    if (room.size === 0) {
      this.rooms.delete(matchId);
    }
  }

  getRoomCount(matchId) {
    return this.rooms.get(matchId)?.size || 0;
  }

  getTotalConnections() {
    let total = 0;
    for (const room of this.rooms.values()) total += room.size;
    return total;
  }

  /**
   * Publishes an event to all instances (via Redis/InMemory PubSub) which then fans out locally.
   */
  async publish(matchId, event) {
    const payload = { ...event, matchId, instanceId: this.instanceId, ts: Date.now() };
    if (this.pubsub) {
      await this.pubsub.publish(this.channel, payload);
    } else {
      this.deliverLocal(matchId, payload);
    }
  }

  /**
   * Fans out a pre-encoded WebSocket text frame to every local client in `matchId`.
   */
  deliverLocal(matchId, event) {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    const frame = encodeTextFrame(JSON.stringify(event));
    for (const conn of room) {
      if (conn.closed) continue;
      if (conn.catchingUp) {
        conn.pendingQueue.push(event);
        continue;
      }
      if (event.type === 'ball') {
        if (event.seq <= conn.lastSentSeq) continue;
        conn.lastSentSeq = event.seq;
      }
      if (conn.socket.writableLength > 4 * 1024 * 1024) {
        conn.close(1008, 'Slow consumer');
        continue;
      }
      try {
        conn.socket.write(frame);
      } catch {
        conn.cleanup();
      }
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const room of this.rooms.values()) {
      for (const conn of room) conn.close(1001, 'Server shutting down');
    }
    this.rooms.clear();
  }
}
