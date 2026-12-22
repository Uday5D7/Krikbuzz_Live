import { Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { MatchService } from './match.service.js';
import type { SimulateOverrides } from './providers.js';

@Controller('matches')
export class MatchController {
  constructor(
    @Inject(MatchService) private readonly matches: MatchService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Get()
  list() {
    return this.matches.listMatches();
  }

  @Get(':id')
  detail(@Param('id') id: string) {
    return this.matches.getMatchDetail(id);
  }

  @Get(':id/balls')
  balls(@Param('id') id: string, @Query('since') since?: string) {
    const sinceSeq = since !== undefined ? Number(since) : 0;
    return { balls: this.matches.getBallsSince(id, sinceSeq) };
  }

  @Post(':id/simulate')
  @HttpCode(201)
  simulate(
    @Param('id') id: string,
    @Body()
    body: {
      count?: number;
      runs?: number;
      extra?: SimulateOverrides['extra'];
      extraRuns?: number;
      wicket?: boolean;
      wicketType?: SimulateOverrides['wicketType'];
    },
    @Req() req: Request,
  ) {
    const admin = this.auth.requireAdmin(req);
    const hasOverrides =
      body?.runs !== undefined ||
      body?.extra !== undefined ||
      body?.extraRuns !== undefined ||
      body?.wicket !== undefined ||
      body?.wicketType !== undefined;

    return this.matches.simulateBalls(
      id,
      Number(body?.count ?? 1),
      hasOverrides ? body : undefined,
      admin.id,
    );
  }
}
