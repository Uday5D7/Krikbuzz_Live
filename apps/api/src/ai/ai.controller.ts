import { Body, Controller, HttpCode, HttpException, HttpStatus, Inject, NotFoundException, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { getClientIp, RateLimiterService } from '../common/security.js';
import { StoreService } from '../db/store.js';
import { AiService } from './ai.service.js';

@Controller('matches/:id/ask')
export class AiController {
  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(AiService) private readonly ai: AiService,
    @Inject(RateLimiterService) private readonly rateLimiter: RateLimiterService,
  ) {}

  @Post()
  @HttpCode(200)
  async ask(
    @Param('id') matchId: string,
    @Body() body: { question?: unknown },
    @Req() req: Request,
  ) {
    const match = this.store.getMatch(matchId);
    if (!match) {
      throw new NotFoundException(`Match '${matchId}' not found`);
    }

    const limit = this.rateLimiter.consume(`ask:${getClientIp(req)}`, 15, 60_000);
    if (!limit.allowed) {
      throw new HttpException(
        { message: 'Too many questions. Please wait a moment.', retryAfter: limit.retryAfterSec },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const question = typeof body?.question === 'string' ? body.question.slice(0, 300) : '';
    return this.ai.askMatch(match, question);
  }
}
