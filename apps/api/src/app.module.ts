import { Module } from '@nestjs/common';
import { AiController } from './ai/ai.controller.js';
import { AiService } from './ai/ai.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthService } from './auth/auth.service.js';
import { ChatController } from './chat/chat.controller.js';
import { ChatService } from './chat/chat.service.js';
import { RateLimiterService } from './common/security.js';
import { StoreService } from './db/store.js';
import { HealthController } from './health.controller.js';
import { LiveFeedController } from './matches/live-feed.controller.js';
import { LiveFeedService } from './matches/live-feed.service.js';
import { MatchController } from './matches/match.controller.js';
import { MatchService } from './matches/match.service.js';
import { PredictionsController } from './predictions/predictions.controller.js';
import { PredictionsService } from './predictions/predictions.service.js';
import { TeamsController } from './teams/teams.controller.js';
import { WsGatewayService } from './ws/ws.gateway.js';

@Module({
  controllers: [
    HealthController,
    AuthController,
    LiveFeedController,
    MatchController,
    PredictionsController,
    TeamsController,
    ChatController,
    AiController,
  ],
  providers: [
    StoreService,
    RateLimiterService,
    WsGatewayService,
    AuthService,
    AiService,
    PredictionsService,
    LiveFeedService,
    MatchService,
    ChatService,
  ],
})
export class AppModule {}
