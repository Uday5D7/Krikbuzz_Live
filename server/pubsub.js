import net from 'node:net';
import { EventEmitter } from 'node:events';

/**
 * In-memory pub/sub bus (single-instance default and multi-instance unit testing).
 * Accepts an optional shared EventEmitter so tests can simulate 2 independent server
 * instances communicating via a shared broker without needing an external Redis binary.
 */
export class InMemoryPubSub {
  constructor(bus = new EventEmitter(), instanceId = 'local') {
    this.bus = bus;
    this.instanceId = instanceId;
    this.bus.setMaxListeners(100);
    this.handlers = new Map();
    this.mode = 'memory';
  }

  async connect() {
    return this;
  }

  async publish(channel, payload) {
    const envelope = JSON.stringify({ origin: this.instanceId, payload });
    this.bus.emit(`ch:${channel}`, envelope);
  }

  async subscribe(channel, handler) {
    const listener = (raw) => {
      try {
        const msg = JSON.parse(raw);
        handler(msg.payload, msg.origin);
      } catch {
        // Ignore malformed messages
      }
    };
    this.handlers.set(channel, listener);
    this.bus.on(`ch:${channel}`, listener);
  }

  async close() {
    for (const [channel, listener] of this.handlers.entries()) {
      this.bus.off(`ch:${channel}`, listener);
    }
    this.handlers.clear();
  }
}

/**
 * Minimal zero-dependency RESP2 Redis Pub/Sub client over node:net.
 * Supports `redis://[user:password@]host:port` for G1 multi-instance WebSocket scaling.
 */
function encodeRespCommand(args) {
  let out = `*${args.length}\r\n`;
  for (const arg of args) {
    const buf = Buffer.from(String(arg), 'utf8');
    out += `$${buf.length}\r\n${arg}\r\n`;
  }
  return out;
}

class RespStreamParser {
  constructor(onMessage) {
    this.buffer = '';
    this.onMessage = onMessage;
  }

  feed(chunk) {
    this.buffer += chunk.toString('utf8');
    while (true) {
      const parsed = this.tryParseValue(0);
      if (!parsed) break;
      this.buffer = this.buffer.slice(parsed.nextOffset);
      this.onMessage(parsed.value);
    }
  }

  tryParseValue(offset) {
    if (offset >= this.buffer.length) return null;
    const prefix = this.buffer[offset];
    const lineEnd = this.buffer.indexOf('\r\n', offset);
    if (lineEnd === -1) return null;

    if (prefix === '+' || prefix === '-' || prefix === ':') {
      const content = this.buffer.slice(offset + 1, lineEnd);
      return { value: prefix === ':' ? Number(content) : content, nextOffset: lineEnd + 2 };
    }

    if (prefix === '$') {
      const len = Number(this.buffer.slice(offset + 1, lineEnd));
      if (len === -1) return { value: null, nextOffset: lineEnd + 2 };
      const start = lineEnd + 2;
      const end = start + len;
      if (this.buffer.length < end + 2) return null;
      return { value: this.buffer.slice(start, end), nextOffset: end + 2 };
    }

    if (prefix === '*') {
      const count = Number(this.buffer.slice(offset + 1, lineEnd));
      if (count === -1) return { value: null, nextOffset: lineEnd + 2 };
      const items = [];
      let cur = lineEnd + 2;
      for (let i = 0; i < count; i += 1) {
        const item = this.tryParseValue(cur);
        if (!item) return null;
        items.push(item.value);
        cur = item.nextOffset;
      }
      return { value: items, nextOffset: cur };
    }

    return null;
  }
}

export class RedisPubSub {
  constructor(redisUrl, instanceId = 'instance-1') {
    this.redisUrl = redisUrl;
    this.instanceId = instanceId;
    this.mode = 'redis';
    this.pubSocket = null;
    this.subSocket = null;
    this.handlers = new Map();
    this.closed = false;

    const parsed = new URL(redisUrl);
    this.host = parsed.hostname || '127.0.0.1';
    this.port = Number(parsed.port || 6379);
    this.password = parsed.password ? decodeURIComponent(parsed.password) : null;
  }

  openSocket(isSub) {
    return new Promise((resolve, reject) => {
      const socket = net.createConnection({ host: this.host, port: this.port });
      socket.setNoDelay(true);
      const onError = (err) => {
        if (!socket.destroyed) socket.destroy();
        reject(err);
      };
      socket.once('error', onError);
      socket.once('connect', () => {
        socket.off('error', onError);
        if (this.password) {
          socket.write(encodeRespCommand(['AUTH', this.password]));
        }
        if (isSub) {
          const parser = new RespStreamParser((value) => {
            if (Array.isArray(value) && value[0] === 'message' && value.length >= 3) {
              const [, channel, raw] = value;
              const handler = this.handlers.get(channel);
              if (handler) {
                try {
                  const msg = JSON.parse(raw);
                  handler(msg.payload, msg.origin);
                } catch {
                  // ignore malformed message
                }
              }
            }
          });
          socket.on('data', (chunk) => parser.feed(chunk));
        } else {
          // Consume replies to prevent buffer buildup
          socket.on('data', () => {});
        }
        socket.on('error', (err) => {
          if (!this.closed) console.warn(`[redis:${this.instanceId}] socket error:`, err.message);
        });
        resolve(socket);
      });
    });
  }

  async connect() {
    this.pubSocket = await this.openSocket(false);
    this.subSocket = await this.openSocket(true);
    return this;
  }

  async publish(channel, payload) {
    if (!this.pubSocket || this.pubSocket.destroyed) return;
    const envelope = JSON.stringify({ origin: this.instanceId, payload });
    this.pubSocket.write(encodeRespCommand(['PUBLISH', channel, envelope]));
  }

  async subscribe(channel, handler) {
    this.handlers.set(channel, handler);
    if (this.subSocket && !this.subSocket.destroyed) {
      this.subSocket.write(encodeRespCommand(['SUBSCRIBE', channel]));
    }
  }

  async close() {
    this.closed = true;
    this.handlers.clear();
    if (this.pubSocket && !this.pubSocket.destroyed) this.pubSocket.end();
    if (this.subSocket && !this.subSocket.destroyed) this.subSocket.end();
  }
}

export async function createPubSub(config, sharedBus = null) {
  if (sharedBus) {
    const adapter = new InMemoryPubSub(sharedBus, config.instanceId);
    return adapter.connect();
  }
  if (config.redisUrl) {
    try {
      const adapter = new RedisPubSub(config.redisUrl, config.instanceId);
      await adapter.connect();
      console.log(`[pubsub] Connected to Redis (${config.redisUrl}) as ${config.instanceId}`);
      return adapter;
    } catch (err) {
      console.warn(`[pubsub] Redis unavailable (${err.message}); falling back to in-memory bus.`);
    }
  }
  const adapter = new InMemoryPubSub(new EventEmitter(), config.instanceId);
  return adapter.connect();
}
