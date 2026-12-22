import { Controller, Get, Inject } from '@nestjs/common';
import { AiService } from './ai/ai.service.js';
import { config } from './config.js';
import { StoreService } from './db/store.js';
import { MatchService } from './matches/match.service.js';
import { WsGatewayService } from './ws/ws.gateway.js';

@Controller()
export class HealthController {
  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(WsGatewayService) private readonly ws: WsGatewayService,
    @Inject(MatchService) private readonly matches: MatchService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  // Exact contract: public liveness check returns { "status": "ok" }
  @Get('health')
  health(): { status: 'ok' } {
    return { status: 'ok' };
  }

  @Get('ready')
  async ready() {
    const dbOk = this.store.ping();
    const redisOk = await this.ws.pingRedis();
    return {
      status: dbOk ? 'ready' : 'degraded',
      instanceId: config.instanceId,
      db: dbOk ? 'sqlite-ok' : 'error',
      postgresConfigured: Boolean(config.databaseUrl),
      redis: config.redisUrl ? (redisOk ? 'connected' : 'unavailable') : 'local',
      pubsub: this.ws.getPubSubMode(),
      wsConnections: this.ws.getConnectionCount(),
      feedMode: this.matches.getFeedMode(),
      aiMode: this.ai.getMode(),
    };
  }
}
