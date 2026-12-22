import type {
  BatterStats,
  BowlerStats,
  Delivery,
  ExtrasBreakdown,
  FallOfWicket,
  InningsScoreboard,
  MatchMetadata,
  Partnership,
  PredictionBucket,
  PredictionOutcome,
  Scoreboard,
} from './types.js';

export interface DeliveryScore {
  totalRuns: number;
  wicket: boolean;
  legal: boolean;
}

export interface InningsScore {
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
}

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  return `${Math.floor(safeBalls / 6)}.${safeBalls % 6}`;
}

export function calculateInningsScore(
  deliveries: readonly DeliveryScore[],
): InningsScore {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;

  for (const delivery of deliveries) {
    if (!Number.isSafeInteger(delivery.totalRuns) || delivery.totalRuns < 0) {
      throw new RangeError('totalRuns must be a non-negative safe integer');
    }

    runs += delivery.totalRuns;
    wickets += Number(delivery.wicket);
    legalBalls += Number(delivery.legal);
  }

  return {
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: legalBalls === 0 ? 0 : (runs * 6) / legalBalls,
  };
}

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'];

export function isPredictionBucket(value: unknown): value is PredictionBucket {
  return value === '0-5' || value === '6-10' || value === '11+';
}

export function calculateOverBucket(runsInOver: number): PredictionBucket {
  if (!Number.isFinite(runsInOver) || runsInOver < 0) {
    throw new RangeError('runsInOver must be a non-negative number');
  }
  if (runsInOver <= 5) return '0-5';
  if (runsInOver <= 10) return '6-10';
  return '11+';
}

export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number,
): { actualBucket: PredictionBucket; points: number; outcome: Exclude<PredictionOutcome, 'pending'> } {
  const actualBucket = calculateOverBucket(actualRuns);
  if (predicted === actualBucket) {
    return { actualBucket, points: 10, outcome: 'exact' };
  }
  const diff = Math.abs(
    PREDICTION_BUCKETS.indexOf(predicted) - PREDICTION_BUCKETS.indexOf(actualBucket),
  );
  if (diff === 1) {
    return { actualBucket, points: 3, outcome: 'near' };
  }
  return { actualBucket, points: 0, outcome: 'miss' };
}

export function formatBallBadge(delivery: Delivery): string {
  if (delivery.wicket) {
    return delivery.totalRuns > 0 ? `W+${delivery.totalRuns}` : 'W';
  }
  if (delivery.extra === 'wide') {
    return delivery.extraRuns > 1 ? `${delivery.extraRuns}wd` : 'wd';
  }
  if (delivery.extra === 'noball') {
    return delivery.runs > 0 ? `${delivery.runs}nb` : 'nb';
  }
  if (delivery.extra === 'bye') {
    return `${delivery.totalRuns}b`;
  }
  if (delivery.extra === 'legbye') {
    return `${delivery.totalRuns}lb`;
  }
  if (delivery.totalRuns === 0) return '•';
  return String(delivery.totalRuns);
}

function dismissalText(delivery: Delivery): string {
  switch (delivery.wicketType) {
    case 'bowled':
      return `b ${delivery.bowler}`;
    case 'caught':
      return `c field b ${delivery.bowler}`;
    case 'lbw':
      return `lbw b ${delivery.bowler}`;
    case 'stumped':
      return `st wk b ${delivery.bowler}`;
    case 'runout':
      return 'run out';
    default:
      return 'out';
  }
}

function computeInningsBoard(
  match: MatchMetadata,
  inningsNum: 1 | 2,
  deliveries: readonly Delivery[],
): InningsScoreboard {
  const battingTeam = inningsNum === 1 ? match.teamA : match.teamB;
  const bowlingTeam = inningsNum === 1 ? match.teamB : match.teamA;

  const score = calculateInningsScore(deliveries);
  const extras: ExtrasBreakdown = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };

  const batterMap = new Map<string, BatterStats>();
  const batterOrder: string[] = [];
  const bowlerMap = new Map<string, BowlerStats>();
  const bowlerOrder: string[] = [];
  const fallOfWickets: FallOfWicket[] = [];

  const ensureBatter = (name: string): BatterStats => {
    let stat = batterMap.get(name);
    if (!stat) {
      stat = {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: 'not out',
        onStrike: false,
      };
      batterMap.set(name, stat);
      batterOrder.push(name);
    }
    return stat;
  };

  const ensureBowler = (name: string): BowlerStats => {
    let stat = bowlerMap.get(name);
    if (!stat) {
      stat = {
        name,
        legalBalls: 0,
        overs: '0.0',
        maidens: 0,
        runsConceded: 0,
        wickets: 0,
        economy: 0,
        wides: 0,
        noBalls: 0,
      };
      bowlerMap.set(name, stat);
      bowlerOrder.push(name);
    }
    return stat;
  };

  const overStats = new Map<number, { bowler: string; bowlerRuns: number; legalBalls: number }>();

  let runningScore = 0;
  let runningLegal = 0;
  let partnershipRuns = 0;
  let partnershipBalls = 0;
  let lastPair: [string, string] | null = null;
  let lastStriker: string | null = null;
  let lastNonStriker: string | null = null;

  for (const d of deliveries) {
    const batter = ensureBatter(d.batter);
    const nonStriker = ensureBatter(d.nonStriker);
    const bowler = ensureBowler(d.bowler);

    lastStriker = d.batter;
    lastNonStriker = d.nonStriker;
    lastPair = [d.batter, d.nonStriker];

    runningScore += d.totalRuns;
    if (d.legal) runningLegal += 1;

    partnershipRuns += d.totalRuns;
    if (d.extra !== 'wide') {
      partnershipBalls += 1;
    }

    // Extras accounting
    if (d.extra === 'wide') {
      extras.wides += d.extraRuns;
      extras.total += d.extraRuns;
      bowler.wides += 1;
    } else if (d.extra === 'noball') {
      extras.noBalls += d.extraRuns;
      extras.total += d.extraRuns;
      bowler.noBalls += 1;
    } else if (d.extra === 'bye') {
      extras.byes += d.extraRuns;
      extras.total += d.extraRuns;
    } else if (d.extra === 'legbye') {
      extras.legByes += d.extraRuns;
      extras.total += d.extraRuns;
    }

    // Batter stats: wides do not count as balls faced
    if (d.extra !== 'wide') {
      batter.balls += 1;
    }
    if (d.extra !== 'bye' && d.extra !== 'legbye') {
      batter.runs += d.runs;
      if (d.runs === 4) batter.fours += 1;
      if (d.runs === 6) batter.sixes += 1;
    }

    // Bowler runs conceded exclude byes and leg-byes
    const bowlerCharge = d.extra === 'bye' || d.extra === 'legbye' ? 0 : d.totalRuns;
    bowler.runsConceded += bowlerCharge;
    if (d.legal) {
      bowler.legalBalls += 1;
    }

    const overRec = overStats.get(d.over) ?? { bowler: d.bowler, bowlerRuns: 0, legalBalls: 0 };
    overRec.bowlerRuns += bowlerCharge;
    if (d.legal) overRec.legalBalls += 1;
    overStats.set(d.over, overRec);

    if (d.wicket) {
      const victimName = d.playerOut ?? d.batter;
      const victim = ensureBatter(victimName);
      victim.out = true;
      victim.dismissal = dismissalText(d);
      if (d.wicketType !== 'runout') {
        bowler.wickets += 1;
      }
      fallOfWickets.push({
        wicketNumber: fallOfWickets.length + 1,
        score: runningScore,
        overs: formatOvers(runningLegal),
        playerOut: victimName,
        bowler: d.bowler,
        dismissal: victim.dismissal,
      });
      partnershipRuns = 0;
      partnershipBalls = 0;
      lastPair = null;
      if (victimName === lastStriker) lastStriker = null;
      if (victimName === lastNonStriker) lastNonStriker = null;
    }

    void nonStriker;
  }

  for (const [, overRec] of overStats) {
    if (overRec.legalBalls === 6 && overRec.bowlerRuns === 0) {
      const b = bowlerMap.get(overRec.bowler);
      if (b) b.maidens += 1;
    }
  }

  const batters = batterOrder.map((name) => {
    const b = batterMap.get(name)!;
    return {
      ...b,
      strikeRate: b.balls === 0 ? 0 : Number(((b.runs * 100) / b.balls).toFixed(1)),
      onStrike: !b.out && name === lastStriker,
    };
  });

  const bowlers = bowlerOrder.map((name) => {
    const b = bowlerMap.get(name)!;
    return {
      ...b,
      overs: formatOvers(b.legalBalls),
      economy: b.legalBalls === 0 ? 0 : Number(((b.runsConceded * 6) / b.legalBalls).toFixed(2)),
    };
  });

  // Current over balls
  let currentOverBalls: string[] = [];
  if (deliveries.length > 0) {
    const latest = deliveries[deliveries.length - 1]!;
    const completed = score.legalBalls > 0 && score.legalBalls % 6 === 0 && latest.legal;
    const targetOver = completed ? latest.over : Math.floor(score.legalBalls / 6) + 1;
    currentOverBalls = deliveries
      .filter((d) => d.over === targetOver)
      .map(formatBallBadge);
  }

  const currentPartnership: Partnership | null = lastPair
    ? {
        batterA: lastPair[0],
        batterB: lastPair[1],
        runs: partnershipRuns,
        balls: partnershipBalls,
      }
    : null;

  return {
    innings: inningsNum,
    battingTeam,
    bowlingTeam,
    runs: score.runs,
    wickets: score.wickets,
    legalBalls: score.legalBalls,
    overs: score.overs,
    runRate: Number(score.runRate.toFixed(2)),
    extras,
    batters,
    bowlers,
    fallOfWickets,
    currentPartnership,
    currentOverBalls,
    recentBalls: deliveries.slice(-12).reverse(),
  };
}

export function computeScoreboard(
  match: MatchMetadata,
  deliveries: readonly Delivery[],
): Scoreboard {
  const maxLegalBalls = match.oversPerInnings * 6;
  const cycleBalls = deliveries.filter((d) => d.cycleId === match.currentCycleId);
  const inn1Balls = cycleBalls.filter((d) => d.innings === 1);
  const inn2Balls = cycleBalls.filter((d) => d.innings === 2);

  const inn1 = computeInningsBoard(match, 1, inn1Balls);
  const inn1Done = inn1.wickets >= 10 || inn1.legalBalls >= maxLegalBalls;

  const innings: InningsScoreboard[] = [inn1];
  let currentInnings: 1 | 2 = 1;
  let target: number | null = null;
  let requiredRuns: number | null = null;
  let ballsRemaining: number | null = null;
  let requiredRunRate: number | null = null;
  let status = match.status;
  let statusText = `${match.teamA.name} batting`;

  if (inn1Done || inn2Balls.length > 0) {
    target = inn1.runs + 1;
  }

  if (inn2Balls.length > 0) {
    const inn2 = computeInningsBoard(match, 2, inn2Balls);
    innings.push(inn2);
    currentInnings = 2;
    requiredRuns = Math.max(0, (target ?? inn1.runs + 1) - inn2.runs);
    ballsRemaining = Math.max(0, maxLegalBalls - inn2.legalBalls);
    requiredRunRate =
      ballsRemaining > 0 && requiredRuns > 0
        ? Number(((requiredRuns * 6) / ballsRemaining).toFixed(2))
        : 0;

    if (inn2.runs >= (target ?? inn1.runs + 1)) {
      status = 'completed';
      const wktsLeft = Math.max(1, 10 - inn2.wickets);
      statusText = `${match.teamB.name} won by ${wktsLeft} ${wktsLeft === 1 ? 'wicket' : 'wickets'}`;
    } else if (inn2.wickets >= 10 || inn2.legalBalls >= maxLegalBalls) {
      status = 'completed';
      if (inn2.runs === inn1.runs) {
        statusText = 'Match tied';
      } else {
        const margin = inn1.runs - inn2.runs;
        statusText = `${match.teamA.name} won by ${margin} ${margin === 1 ? 'run' : 'runs'}`;
      }
    } else {
      status = 'live';
      statusText = `${match.teamB.name} need ${requiredRuns} ${requiredRuns === 1 ? 'run' : 'runs'} from ${ballsRemaining} ${ballsRemaining === 1 ? 'ball' : 'balls'}`;
    }
  } else if (inn1Done) {
    status = 'innings_break';
    statusText = `Innings break — ${match.teamB.name} need ${target} runs from ${maxLegalBalls} balls`;
  } else if (inn1Balls.length === 0) {
    status = match.status === 'upcoming' ? 'upcoming' : 'live';
    statusText = match.toss;
  } else {
    status = 'live';
    const left = Math.max(0, maxLegalBalls - inn1.legalBalls);
    statusText = `${match.teamA.name} batting • ${left} balls left in 1st innings`;
  }

  const activeBoard = innings[innings.length - 1]!;
  const notOut = activeBoard.batters.filter((b) => !b.out);
  const activeStriker = notOut.find((b) => b.onStrike) ?? notOut[0] ?? null;
  const activeNonStriker = notOut.find((b) => b !== activeStriker) ?? null;
  const lastDelivery = (currentInnings === 2 ? inn2Balls : inn1Balls).at(-1);
  const activeBowler = lastDelivery
    ? activeBoard.bowlers.find((b) => b.name === lastDelivery.bowler) ?? null
    : activeBoard.bowlers[0] ?? null;

  const lastSeq = deliveries.length > 0 ? deliveries[deliveries.length - 1]!.seq : match.lastSeq;

  return {
    matchId: match.id,
    cycleId: match.currentCycleId,
    lastSeq,
    currentInnings,
    status,
    target,
    requiredRuns,
    ballsRemaining,
    requiredRunRate,
    statusText,
    activeStriker,
    activeNonStriker,
    activeBowler,
    innings,
  };
}
