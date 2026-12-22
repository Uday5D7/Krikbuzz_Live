import { Body, Controller, Get, Inject, Param, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { AuthService } from '../auth/auth.service.js';
import { PredictionsService } from './predictions.service.js';

@Controller('matches/:id')
export class PredictionsController {
  constructor(
    @Inject(PredictionsService) private readonly predictions: PredictionsService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  @Post('predictions')
  submit(
    @Param('id') matchId: string,
    @Body() body: { innings?: unknown; over?: unknown; bucket?: unknown },
    @Req() req: Request,
  ) {
    const user = this.auth.requireUser(req);
    const prediction = this.predictions.submitPrediction({
      matchId,
      userId: user.id,
      innings: body?.innings,
      over: body?.over,
      bucket: body?.bucket,
    });
    return { prediction };
  }

  @Get('predictions')
  listMine(@Param('id') matchId: string, @Req() req: Request) {
    const user = this.auth.requireUser(req);
    return { predictions: this.predictions.getUserPredictions(matchId, user.id) };
  }

  @Get('leaderboard')
  leaderboard(@Param('id') matchId: string) {
    return { entries: this.predictions.getLeaderboard(matchId) };
  }
}
