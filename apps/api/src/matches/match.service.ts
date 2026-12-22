import { Inject, Injectable, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import {
  computeScoreboard,
  type Delivery,
  type MatchDetail,
  type MatchMetadata,
  type MatchSummary,
} from '@krikbuzz/shared';
import { config } from '../config.js';
import { StoreService } from '../db/store.js';
import { AiService } from '../ai/ai.service.js';
import { PredictionsService } from '../predictions/predictions.service.js';
import { WsGatewayService } from '../ws/ws.gateway.js';
import {
  generateNextSimulatedBall,
  SIMULATED_MATCHES,
  type ExternalMatchSnapshot,
  type SimulateOverrides,
} from './providers.js';

@Injectable()
export class MatchService implements OnModuleInit, OnModuleDestroy {
  private simTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private externalMatches: ExternalMatchSnapshot[] = [];

  constructor(
    @Inject(StoreService) private readonly store: StoreService,
    @Inject(WsGatewayService) private readonly ws: WsGatewayService,
    @Inject(PredictionsService) private readonly predictions: PredictionsService,
    @Inject(AiService) private readonly ai: AiService,
  ) {}

  onModuleInit(): void {
    for (const seed of SIMULATED_MATCHES) {
      const match = this.store.upsertMatch({
        id: seed.id,
        title: seed.title,
        competition: seed.competition,
        venue: seed.venue,
        format: seed.format,
        oversPerInnings: seed.id === 'demo' ? config.demoOvers : seed.oversPerInnings,
        teamA: seed.teamA,
        teamB: seed.teamB,
        toss: seed.toss,
        status: 'live',
        source: seed.source,
      });

      const balls = this.store.getBallsForCycle(match.id, match.currentCycleId);
      if (balls.length === 0) {
        const initialCount = seed.id === 'demo' ? 14 : seed.id === 'eng-sa-odi' ? 18 : 10;
        for (let i = 0; i < initialCount; i += 1) {
          this.simulateOneBall(match.id, undefined, false);
        }
      }
    }

    if (config.enableSimulator) {
      this.simTimer = setInterval(() => {
        void this.tickSimulator();
      }, config.simulatorIntervalMs);
    }
  }

  onModuleDestroy(): void {
    if (this.simTimer) clearInterval(this.simTimer);
  }

  getFeedMode(): 'licensed_plus_demo' | 'simulator' {
    return config.cricketApiKey ? 'licensed_plus_demo' : 'simulator';
  }

  private async tickSimulator(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const isLeader = await this.ws.acquireLeaderLock('krikbuzz:sim:leader', 12_000);
      if (!isLeader) return;
      for (const seed of SIMULATED_MATCHES) {
        this.simulateOneBall(seed.id, undefined, true);
      }
    } finally {
      this.ticking = false;
    }
  }

  simulateBalls(
    matchId: string,
    count: number,
    overrides?: SimulateOverrides,
    actorId?: string,
  ): { balls: Delivery[]; scoreboard: MatchDetail['scoreboard'] } {
    const match = this.store.getMatch(matchId);
    if (!match) throw new NotFoundException(`Match '${matchId}' not found`);

    const safeCount = Math.max(1, Math.min(24, Math.floor(count || 1)));
    const created: Delivery[] = [];
    for (let i = 0; i < safeCount; i += 1) {
      const ball = this.simulateOneBall(matchId, overrides, true);
      if (ball) created.push(ball);
    }

    if (actorId) {
      this.store.recordAudit(actorId, 'simulate_balls', 'match', matchId, {
        count: created.length,
        overrides: overrides ?? {},
      });
    }

    const updated = this.getMatchDetail(matchId);
    return { balls: created, scoreboard: updated.scoreboard };
  }

  private simulateOneBall(
    matchId: string,
    overrides: SimulateOverrides | undefined,
    broadcast: boolean,
  ): Delivery | null {
    let match = this.store.getMatch(matchId);
    if (!match) return null;

    let cycleBalls = this.store.getBallsForCycle(match.id, match.currentCycleId);
    let step = generateNextSimulatedBall(match, cycleBalls, overrides);

    if (!step.input && step.matchEnded) {
      const cycle = this.store.startNewCycle(match.id);
      if (broadcast) {
        this.ws.broadcast(match.id, {
          type: 'cycle_reset',
          matchId: match.id,
          cycleId: cycle.cycleId,
          cycleNumber: cycle.cycleNumber,
          lastSeq: cycle.lastSeq,
        });
      }
      match = this.store.getMatch(matchId)!;
      cycleBalls = [];
      step = generateNextSimulatedBall(match, cycleBalls, overrides);
    }

    if (!step.input) return null;

    const ball = this.store.insertBall(step.input);
    const updatedBalls = [...cycleBalls, ball];
    const freshMatch = this.store.getMatch(matchId)!;
    const scoreboard = computeScoreboard(freshMatch, updatedBalls);

    const legalInOver = updatedBalls.filter(
      (b) => b.innings === ball.innings && b.over === ball.over && b.legal,
    ).length;
    if (ball.legal && legalInOver === 6) {
      this.predictions.settleCompletedOver(match.id, match.currentCycleId, ball.innings, ball.over);
    }

    if (broadcast) {
      this.ws.broadcast(match.id, {
        type: 'ball',
        seq: ball.seq,
        data: ball,
        scoreboard,
      });

      void this.ai.enhanceCommentaryAsync(ball, freshMatch).then((enhanced) => {
        if (!enhanced) return;
        this.store.updateBallCommentary(match.id, ball.seq, enhanced.commentary, enhanced.source);
        this.ws.broadcast(match.id, {
          type: 'commentary',
          seq: ball.seq,
          matchId: match.id,
          commentary: enhanced.commentary,
          source: enhanced.source,
        });
      });
    }

    if (step.inningsEnded) {
      const summary = this.ai.buildInningsSummary(freshMatch, updatedBalls, ball.innings);
      if (broadcast) {
        this.ws.broadcast(match.id, {
          type: 'summary',
          matchId: match.id,
          summary,
        });
      }
    }

    return ball;
  }

  listMatches(): { matches: MatchSummary[]; externalLive: ExternalMatchSnapshot[] } {
    const matches = this.store.listMatches().map((match: MatchMetadata) => {
      const balls = this.store.getBallsForCycle(match.id, match.currentCycleId);
      return {
        match,
        scoreboard: computeScoreboard(match, balls),
      };
    });
    return { matches, externalLive: this.externalMatches };
  }

  getMatchDetail(id: string): MatchDetail {
    const match = this.store.getMatch(id);
    if (!match) throw new NotFoundException(`Match '${id}' not found`);
    const balls = this.store.getBallsForCycle(match.id, match.currentCycleId);
    const scoreboard = computeScoreboard(match, balls);
    const summaries = this.store.getInningsSummaries(match.id, match.currentCycleId);
    return {
      match,
      scoreboard,
      summaries,
      recentBalls: balls.slice(-40).reverse(),
    };
  }

  getBallsSince(id: string, sinceSeq: number): Delivery[] {
    if (!this.store.getMatch(id)) {
      throw new NotFoundException(`Match '${id}' not found`);
    }
    const safeSince = Number.isFinite(sinceSeq) ? Math.max(0, Math.floor(sinceSeq)) : 0;
    return this.store.getBallsSince(id, safeSince, 1000);
  }
}
