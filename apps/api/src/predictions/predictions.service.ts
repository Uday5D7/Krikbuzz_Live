import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { isPredictionBucket, scorePrediction, type LeaderboardEntry, type PredictionRecord } from '@krikbuzz/shared';
import { StoreService } from '../db/store.js';
import { WsGatewayService } from '../ws/ws.gateway.js';

@Injectable()
export class PredictionsService {
  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(WsGatewayService) private readonly ws: WsGatewayService,
  ) {}

  submitPrediction(params: {
    matchId: string;
    userId: string;
    innings: unknown;
    over: unknown;
    bucket: unknown;
  }): PredictionRecord {
    const match = this.store.getMatch(params.matchId);
    if (!match) throw new NotFoundException(`Match '${params.matchId}' not found`);

    const innings = Number(params.innings);
    const over = Number(params.over);
    if (innings !== 1 && innings !== 2) {
      throw new BadRequestException('innings must be 1 or 2');
    }
    if (!Number.isInteger(over) || over < 1 || over > match.oversPerInnings) {
      throw new BadRequestException(`over must be an integer between 1 and ${match.oversPerInnings}`);
    }
    if (!isPredictionBucket(params.bucket)) {
      throw new BadRequestException("bucket must be one of '0-5', '6-10', '11+'");
    }

    // Lock predictions once the target over has already started (or passed)
    const balls = this.store.getBallsForCycle(match.id, match.currentCycleId);
    const inn1Done =
      balls.filter((b) => b.innings === 1 && b.wicket).length >= 10 ||
      balls.filter((b) => b.innings === 1 && b.legal).length >= match.oversPerInnings * 6;
    const currentInnings = inn1Done ? 2 : 1;

    if (innings < currentInnings) {
      throw new ConflictException('That innings has already finished');
    }
    const overAlreadyStarted = balls.some((b) => b.innings === innings && b.over >= over);
    if (overAlreadyStarted) {
      throw new ConflictException(`Predictions for over ${over} are locked`);
    }

    try {
      return this.store.createPrediction({
        matchId: match.id,
        cycleId: match.currentCycleId,
        userId: params.userId,
        innings: innings as 1 | 2,
        over,
        bucket: params.bucket,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      if (msg.includes('UNIQUE')) {
        throw new ConflictException(`You already predicted over ${over} of innings ${innings}`);
      }
      throw error;
    }
  }

  getUserPredictions(matchId: string, userId: string): PredictionRecord[] {
    const match = this.store.getMatch(matchId);
    if (!match) throw new NotFoundException(`Match '${matchId}' not found`);
    return this.store.getUserPredictions(match.id, match.currentCycleId, userId);
  }

  getLeaderboard(matchId: string): LeaderboardEntry[] {
    const match = this.store.getMatch(matchId);
    if (!match) throw new NotFoundException(`Match '${matchId}' not found`);
    return this.store.getLeaderboard(match.id, match.currentCycleId);
  }

  settleCompletedOver(matchId: string, cycleId: string, innings: 1 | 2, over: number): void {
    const pending = this.store.getPendingPredictionsForOver(matchId, cycleId, innings, over);
    if (pending.length === 0) return;

    const overBalls = this.store
      .getBallsForCycle(matchId, cycleId)
      .filter((b) => b.innings === innings && b.over === over);
    const actualRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);

    for (const p of pending) {
      const scored = scorePrediction(p.bucket, actualRuns);
      this.store.settlePrediction(p.id, actualRuns, scored.actualBucket, scored.points, scored.outcome);
    }

    const entries = this.store.getLeaderboard(matchId, cycleId);
    this.ws.broadcast(matchId, {
      type: 'leaderboard',
      matchId,
      entries,
    });
  }
}
