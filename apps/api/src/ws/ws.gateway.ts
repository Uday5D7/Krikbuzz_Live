import { Inject, Injectable, OnModuleDestroy } from '@nestjs/common';
import type { Server } from 'node:http';
import { WebSocketServer, WebSocket } from 'ws';
import { Redis } from 'ioredis';
import type { Delivery, WsServerMessage } from '@krikbuzz/shared';
import { config } from '../config.js';
import { StoreService } from '../db/store.js';

interface ClientState {
  ws: WebSocket;
  matchId: string;
  catchingUp: boolean;
  lastSentSeq: number;
  pendingBalls: Array<{ seq: number; frame: string }>;
  alive: boolean;
}

const CHANNEL_PREFIX = 'krikbuzz:match:';
const ALL_CHANNEL = 'krikbuzz:all';

@Injectable()
export class WsGatewayService implements OnModuleDestroy {
  private wss: WebSocketServer | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly rooms = new Map<string, Set<ClientState>>();
  private readonly allClients = new Set<ClientState>();

  private redisPub: Redis | null = null;
  private redisSub: Redis | null = null;
  private redisReady = false;

  constructor(@Inject(StoreService) private readonly store: StoreService) {}

  attach(server: Server): void {
    if (this.wss) return;

    this.wss = new WebSocketServer({
      server,
      path: '/ws',
      maxPayload: 64 * 1024,
    });

    this.wss.on('connection', (ws, req) => {
      const url = new URL(req.url ?? '/ws', 'http://localhost');
      const matchId = (url.searchParams.get('matchId') ?? 'demo').trim() || 'demo';
      const rawSince = url.searchParams.get('since');
      const sinceSeq =
        rawSince !== null && rawSince !== '' && Number.isFinite(Number(rawSince))
          ? Math.max(0, Math.floor(Number(rawSince)))
          : null;

      const state: ClientState = {
        ws,
        matchId,
        catchingUp: true,
        lastSentSeq: sinceSeq ?? 0,
        pendingBalls: [],
        alive: true,
      };

      // Subscribe immediately before reading replay buffer so zero balls are lost
      this.addToRoom(state);

      ws.on('pong', () => {
        state.alive = true;
      });

      ws.on('message', (data) => {
        try {
          const parsed = JSON.parse(data.toString()) as { type?: string; matchId?: string };
          if (parsed.type === 'ping') {
            this.safeSend(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
          }
        } catch {
          // ignore malformed client frames
        }
      });

      ws.on('close', () => {
        this.removeFromRoom(state);
      });

      ws.on('error', () => {
        this.removeFromRoom(state);
      });

      this.replayAndDrain(state, sinceSeq);
    });

    this.heartbeatTimer = setInterval(() => {
      for (const client of this.allClients) {
        if (!client.alive) {
          this.removeFromRoom(client);
          client.ws.terminate();
          continue;
        }
        client.alive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeFromRoom(client);
        }
      }
    }, 30_000);

    void this.initRedisBridge();
  }

  private async initRedisBridge(): Promise<void> {
    if (!config.redisUrl) return;
    try {
      const pub = new Redis(config.redisUrl, {
        maxRetriesPerRequest: 1,
        lazyConnect: true,
        retryStrategy: () => null,
      });
      const sub = new Redis(config.redisUrl, {
        maxRetriesPerRequest: 1,
        lazyConnect: true,
        retryStrategy: () => null,
      });

      pub.on('error', () => {
        this.redisReady = false;
      });
      sub.on('error', () => {
        this.redisReady = false;
      });

      await Promise.all([pub.connect(), sub.connect()]);
      await sub.psubscribe(`${CHANNEL_PREFIX}*`, ALL_CHANNEL);

      sub.on('pmessage', (_pattern: string, channel: string, rawPayload: string) => {
        if (channel === ALL_CHANNEL) {
          this.fanOutLocal('*', rawPayload);
          return;
        }
        const matchId = channel.slice(CHANNEL_PREFIX.length);
        this.fanOutLocal(matchId, rawPayload);
      });

      this.redisPub = pub;
      this.redisSub = sub;
      this.redisReady = true;
    } catch {
      this.redisReady = false;
      this.redisPub = null;
      this.redisSub = null;
    }
  }

  private replayAndDrain(state: ClientState, sinceSeq: number | null): void {
    try {
      let replayedCount = 0;

      if (state.matchId !== '*' && sinceSeq !== null) {
        const match = this.store.getMatch(state.matchId);
        if (match) {
          const missed: Delivery[] = this.store.getBallsSince(state.matchId, sinceSeq, 1000);
          for (const ball of missed) {
            const frame = JSON.stringify({
              type: 'ball',
              seq: ball.seq,
              data: ball,
              // Lightweight: client merges or uses last full scoreboard on live frames
            });
            this.safeSend(state.ws, frame);
            state.lastSentSeq = Math.max(state.lastSentSeq, ball.seq);
            replayedCount += 1;
          }
        }
      } else if (state.matchId !== '*') {
        const match = this.store.getMatch(state.matchId);
        if (match) {
          state.lastSentSeq = match.lastSeq;
        }
      }

      // Drain buffered live balls arriving during replay, deduplicating by seq
      const pending = state.pendingBalls;
      state.pendingBalls = [];
      for (const item of pending) {
        if (item.seq > state.lastSentSeq) {
          this.safeSend(state.ws, item.frame);
          state.lastSentSeq = item.seq;
          replayedCount += 1;
        }
      }

      state.catchingUp = false;
      this.safeSend(
        state.ws,
        JSON.stringify({
          type: 'sync_complete',
          matchId: state.matchId,
          lastSeq: state.lastSentSeq,
          replayedCount,
        } satisfies WsServerMessage),
      );
    } catch {
      state.catchingUp = false;
      this.safeSend(
        state.ws,
        JSON.stringify({ type: 'error', message: 'Failed to replay missed updates' }),
      );
    }
  }

  private addToRoom(state: ClientState): void {
    let room = this.rooms.get(state.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(state.matchId, room);
    }
    room.add(state);
    this.allClients.add(state);
  }

  private removeFromRoom(state: ClientState): void {
    this.allClients.delete(state);
    const room = this.rooms.get(state.matchId);
    if (room) {
      room.delete(state);
      if (room.size === 0) this.rooms.delete(state.matchId);
    }
  }

  broadcast(matchId: string, message: WsServerMessage): void {
    const frame = JSON.stringify(message);
    if (this.redisReady && this.redisPub) {
      this.redisPub.publish(`${CHANNEL_PREFIX}${matchId}`, frame).catch(() => {
        this.fanOutLocal(matchId, frame);
      });
      if (message.type === 'ball') {
        this.redisPub.publish(ALL_CHANNEL, frame).catch(() => {});
      }
      return;
    }
    this.fanOutLocal(matchId, frame);
    if (message.type === 'ball') {
      this.fanOutLocal('*', frame);
    }
  }

  private fanOutLocal(matchId: string, frame: string): void {
    const room = this.rooms.get(matchId);
    if (!room || room.size === 0) return;

    let ballSeq: number | null = null;
    if (frame.includes('"type":"ball"')) {
      try {
        const parsed = JSON.parse(frame) as { type?: string; seq?: number };
        if (parsed.type === 'ball' && typeof parsed.seq === 'number') {
          ballSeq = parsed.seq;
        }
      } catch {
        ballSeq = null;
      }
    }

    for (const client of room) {
      if (client.catchingUp && ballSeq !== null) {
        client.pendingBalls.push({ seq: ballSeq, frame });
        continue;
      }
      if (ballSeq !== null) {
        if (ballSeq <= client.lastSentSeq && client.matchId !== '*') continue;
        if (client.matchId !== '*') {
          client.lastSentSeq = ballSeq;
        }
      }
      this.safeSend(client.ws, frame);
    }
  }

  broadcastEvent(payload: Record<string, unknown>): void {
    const frame = JSON.stringify(payload);
    if (this.redisReady && this.redisPub) {
      this.redisPub.publish(ALL_CHANNEL, frame).catch(() => {
        this.fanOutLocal('*', frame);
      });
      return;
    }
    this.fanOutLocal('*', frame);
  }

  private safeSend(ws: WebSocket, frame: string): void {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(frame);
      } catch {
        // ignore transient send errors; close handler will clean up
      }
    }
  }

  getConnectionCount(): number {
    return this.allClients.size;
  }

  getPubSubMode(): 'redis' | 'local' {
    return this.redisReady ? 'redis' : 'local';
  }

  async acquireLeaderLock(key: string, ttlMs: number): Promise<boolean> {
    if (!this.redisReady || !this.redisPub) return true;
    try {
      const result = await this.redisPub.set(key, config.instanceId, 'PX', ttlMs, 'NX');
      if (result === 'OK') return true;
      const current = await this.redisPub.get(key);
      if (current === config.instanceId) {
        await this.redisPub.pexpire(key, ttlMs);
        return true;
      }
      return false;
    } catch {
      return true;
    }
  }

  async pingRedis(): Promise<boolean> {
    if (!this.redisReady || !this.redisPub) return false;
    try {
      return (await this.redisPub.ping()) === 'PONG';
    } catch {
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    for (const client of this.allClients) {
      client.ws.close(1001, 'Server shutting down');
    }
    this.wss?.close();
    await Promise.allSettled([this.redisPub?.quit(), this.redisSub?.quit()]);
  }
}
