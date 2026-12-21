/**
 * Pure cricket domain engine.
 * Computes exact, ball-accurate scoreboards, batter/bowler figures, partnerships,
 * fall of wickets, over summaries, and structured AI grounding snapshots.
 */

export const VALID_BUCKETS = ['0-5', '6-10', '11+'];

export function isLegalDelivery(ball) {
  return ball.extra !== 'wide' && ball.extra !== 'noball';
}

export function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

export function calculateRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function calculateStrikeRate(runs, balls) {
  if (balls <= 0) return 0;
  return Math.round((runs / balls) * 1000) / 10;
}

export function calculateEconomy(runs, legalBalls) {
  if (legalBalls <= 0) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function bucketForRuns(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

/**
 * Total runs added to the team score by a single ball.
 * Conventions:
 * - normal: ball.runs off the bat
 * - wide: 1 penalty + ball.extraRuns (or ball.runs if extraRuns not set)
 * - noball: 1 penalty + ball.runs off the bat
 * - bye / legbye: ball.runs (not credited to batter or bowler)
 */
export function totalBallRuns(ball) {
  if (ball.totalRuns !== undefined && ball.totalRuns !== null) return Number(ball.totalRuns);
  if (ball.extra === 'wide') return 1 + Number(ball.extraRuns ?? ball.runs ?? 0);
  if (ball.extra === 'noball') return 1 + Number(ball.runs ?? 0);
  return Number(ball.runs ?? 0);
}

/**
 * Computes batter runs, batter ball-faced flag, bowler runs charged, and extras breakdown.
 */
export function classifyDelivery(ball) {
  const legal = isLegalDelivery(ball);
  const rawRuns = Number(ball.runs ?? 0);
  const extraType = ball.extra || null;

  if (extraType === 'wide') {
    const extraTotal = 1 + Number(ball.extraRuns ?? rawRuns);
    return {
      isLegal: false,
      totalRuns: extraTotal,
      batterRuns: 0,
      batterBallFaced: false,
      bowlerRuns: extraTotal,
      extrasDelta: { wides: extraTotal, noballs: 0, byes: 0, legbyes: 0, total: extraTotal },
      chip: extraTotal > 1 ? `${extraTotal}Wd` : 'Wd',
      isFour: false,
      isSix: false,
    };
  }

  if (extraType === 'noball') {
    const total = 1 + rawRuns;
    return {
      isLegal: false,
      totalRuns: total,
      batterRuns: rawRuns,
      batterBallFaced: true,
      bowlerRuns: total,
      extrasDelta: { wides: 0, noballs: 1, byes: 0, legbyes: 0, total: 1 },
      chip: rawRuns > 0 ? `${rawRuns}Nb` : 'Nb',
      isFour: rawRuns === 4,
      isSix: rawRuns === 6,
    };
  }

  if (extraType === 'bye' || extraType === 'legbye') {
    const tag = extraType === 'bye' ? 'B' : 'Lb';
    return {
      isLegal: true,
      totalRuns: rawRuns,
      batterRuns: 0,
      batterBallFaced: true,
      bowlerRuns: 0,
      extrasDelta: {
        wides: 0,
        noballs: 0,
        byes: extraType === 'bye' ? rawRuns : 0,
        legbyes: extraType === 'legbye' ? rawRuns : 0,
        total: rawRuns,
      },
      chip: ball.wicket ? 'W' : `${rawRuns}${tag}`,
      isFour: false,
      isSix: false,
    };
  }

  return {
    isLegal: legal,
    totalRuns: rawRuns,
    batterRuns: rawRuns,
    batterBallFaced: true,
    bowlerRuns: rawRuns,
    extrasDelta: { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 },
    chip: ball.wicket ? 'W' : String(rawRuns),
    isFour: rawRuns === 4,
    isSix: rawRuns === 6,
  };
}

/**
 * Returns the 1-indexed over label & display string for the NEXT delivery before it is bowled.
 */
export function nextDeliveryPosition(legalBallsSoFar) {
  const over = Math.floor(legalBallsSoFar / 6) + 1; // 1-indexed
  const ballInOver = (legalBallsSoFar % 6) + 1; // 1..6
  const displayOver = `${Math.floor(legalBallsSoFar / 6)}.${ballInOver}`;
  return { over, ballInOver, displayOver };
}

/**
 * Computes full innings scoreboard and player statistics strictly from an ordered list of balls.
 */
export function computeInningsState(balls, inningsNumber, teamInfo, oversPerInnings) {
  const inningsBalls = balls.filter((b) => b.innings === inningsNumber);
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dots = 0;
  const extras = { wides: 0, noballs: 0, byes: 0, legbyes: 0, total: 0 };

  const battersMap = new Map();
  const bowlersMap = new Map();
  const oversMap = new Map();
  const fallOfWickets = [];

  let partnershipRuns = 0;
  let partnershipBalls = 0;
  let lastBatter = null;
  let lastNonStriker = null;
  let lastBowler = null;

  const ensureBatter = (name) => {
    if (!name) return null;
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        strikeRate: 0,
        out: false,
        dismissal: 'not out',
        order: battersMap.size + 1,
      });
    }
    return battersMap.get(name);
  };

  const ensureBowler = (name) => {
    if (!name) return null;
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        overs: '0.0',
        runs: 0,
        wickets: 0,
        dots: 0,
        wides: 0,
        noballs: 0,
        economy: 0,
      });
    }
    return bowlersMap.get(name);
  };

  const ensureOver = (overNum) => {
    if (!oversMap.has(overNum)) {
      oversMap.set(overNum, {
        over: overNum,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        completed: false,
        balls: [],
        bowler: null,
        bucket: null,
      });
    }
    return oversMap.get(overNum);
  };

  for (const ball of inningsBalls) {
    const info = classifyDelivery(ball);
    runs += info.totalRuns;
    extras.wides += info.extrasDelta.wides;
    extras.noballs += info.extrasDelta.noballs;
    extras.byes += info.extrasDelta.byes;
    extras.legbyes += info.extrasDelta.legbyes;
    extras.total += info.extrasDelta.total;

    if (info.isFour) fours += 1;
    if (info.isSix) sixes += 1;
    if (info.isLegal && info.totalRuns === 0 && !ball.wicket) dots += 1;
    if (info.isLegal) legalBalls += 1;

    const batter = ensureBatter(ball.batter);
    const nonStriker = ensureBatter(ball.nonStriker);
    const bowler = ensureBowler(ball.bowler);

    if (batter) {
      batter.runs += info.batterRuns;
      if (info.batterBallFaced) batter.balls += 1;
      if (info.isFour) batter.fours += 1;
      if (info.isSix) batter.sixes += 1;
      batter.strikeRate = calculateStrikeRate(batter.runs, batter.balls);
    }

    if (bowler) {
      bowler.runs += info.bowlerRuns;
      if (info.isLegal) bowler.legalBalls += 1;
      if (info.isLegal && info.totalRuns === 0 && !ball.wicket) bowler.dots += 1;
      if (ball.extra === 'wide') bowler.wides += 1;
      if (ball.extra === 'noball') bowler.noballs += 1;
      bowler.overs = formatOvers(bowler.legalBalls);
      bowler.economy = calculateEconomy(bowler.runs, bowler.legalBalls);
    }

    const overEntry = ensureOver(ball.over);
    overEntry.runs += info.totalRuns;
    if (info.isLegal) overEntry.legalBalls += 1;
    if (overEntry.legalBalls >= 6) {
      overEntry.completed = true;
      overEntry.bucket = bucketForRuns(overEntry.runs);
    }
    overEntry.bowler = ball.bowler;
    overEntry.balls.push({
      seq: ball.seq,
      chip: info.chip,
      runs: info.totalRuns,
      wicket: Boolean(ball.wicket),
      extra: ball.extra || null,
    });

    partnershipRuns += info.totalRuns;
    if (info.isLegal) partnershipBalls += 1;

    if (ball.wicket) {
      wickets += 1;
      overEntry.wickets += 1;
      const outName = ball.playerOut || ball.batter;
      const outBatter = ensureBatter(outName);
      if (outBatter) {
        outBatter.out = true;
        const kind = ball.wicketType || 'caught';
        if (kind === 'bowled') outBatter.dismissal = `b ${ball.bowler}`;
        else if (kind === 'lbw') outBatter.dismissal = `lbw b ${ball.bowler}`;
        else if (kind === 'run out') outBatter.dismissal = 'run out';
        else if (kind === 'stumped') outBatter.dismissal = `st b ${ball.bowler}`;
        else outBatter.dismissal = `c & b ${ball.bowler}`;
      }
      const countsForBowler = ball.wicketType !== 'run out';
      if (bowler && countsForBowler) bowler.wickets += 1;

      fallOfWickets.push({
        wicket: wickets,
        runs,
        overs: formatOvers(legalBalls),
        batter: outName,
        bowler: ball.bowler,
        wicketType: ball.wicketType || 'caught',
        seq: ball.seq,
      });

      partnershipRuns = 0;
      partnershipBalls = 0;
    }

    lastBatter = ball.batter;
    lastNonStriker = ball.nonStriker || (nonStriker ? nonStriker.name : null);
    lastBowler = ball.bowler;
  }

  const maxLegalBalls = oversPerInnings * 6;
  const completed = inningsBalls.length > 0 && (wickets >= 10 || legalBalls >= maxLegalBalls);

  // If innings finished mid-over (all out), finalize the last over bucket too.
  const oversList = [...oversMap.values()].sort((a, b) => a.over - b.over);
  if (completed && oversList.length > 0) {
    const lastOver = oversList[oversList.length - 1];
    if (!lastOver.completed) {
      lastOver.completed = true;
      lastOver.bucket = bucketForRuns(lastOver.runs);
    }
  }

  const batters = [...battersMap.values()].sort((a, b) => a.order - b.order);
  const bowlers = [...bowlersMap.values()];
  const notOutBatters = batters.filter((b) => !b.out);

  let striker = null;
  let nonStrikerObj = null;
  if (notOutBatters.length > 0) {
    striker = notOutBatters.find((b) => b.name === lastBatter) || notOutBatters[0];
    nonStrikerObj =
      notOutBatters.find((b) => b.name === lastNonStriker && b.name !== striker.name) ||
      notOutBatters.find((b) => b.name !== striker.name) ||
      null;
  }

  const currentOverNum = Math.floor(legalBalls / 6) + 1;
  const thisOver = oversMap.get(currentOverNum)?.balls || (oversList.length > 0 ? oversList[oversList.length - 1].balls : []);

  return {
    innings: inningsNumber,
    battingTeam: teamInfo.name,
    battingCode: teamInfo.code,
    color: teamInfo.color,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    maxOvers: oversPerInnings,
    runRate: calculateRunRate(runs, legalBalls),
    fours,
    sixes,
    dots,
    extras,
    completed,
    totalDeliveries: inningsBalls.length,
    batters,
    bowlers,
    currentBatters: [striker, nonStrikerObj].filter(Boolean),
    currentBowler: lastBowler ? bowlersMap.get(lastBowler) || null : null,
    partnership: {
      runs: partnershipRuns,
      balls: partnershipBalls,
    },
    fallOfWickets,
    oversBreakdown: oversList,
    thisOver,
  };
}

/**
 * Computes the complete match scoreboard and match status from ordered cycle balls.
 */
export function computeMatchScoreboard(match, cycleBalls) {
  const sorted = [...cycleBalls].sort((a, b) => a.seq - b.seq);
  const oversPerInnings = match.oversPerInnings || 10;
  const teamA = { name: match.teamA, code: match.teamACode, color: match.teamAColor || '#22c55e' };
  const teamB = { name: match.teamB, code: match.teamBCode, color: match.teamBColor || '#38bdf8' };

  const innings1 = computeInningsState(sorted, 1, teamA, oversPerInnings);
  const innings2 = computeInningsState(sorted, 2, teamB, oversPerInnings);

  const target = innings1.completed ? innings1.runs + 1 : null;
  const chasedDown = target !== null && innings2.runs >= target;
  if (chasedDown) {
    innings2.completed = true;
  }

  let status = 'live';
  let resultText = null;
  let activeInnings = 1;

  if (sorted.length === 0) {
    status = 'upcoming';
    activeInnings = 1;
  } else if (!innings1.completed) {
    activeInnings = 1;
    status = 'live';
  } else if (innings2.totalDeliveries === 0) {
    activeInnings = 2;
    status = 'innings_break';
  } else if (!innings2.completed) {
    activeInnings = 2;
    status = 'live';
  } else {
    activeInnings = 2;
    status = 'completed';
    if (innings2.runs >= target) {
      const wicketsLeft = Math.max(0, 10 - innings2.wickets);
      resultText = `${teamB.code} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}`;
    } else if (innings2.runs === innings1.runs) {
      resultText = 'Match tied!';
    } else {
      const margin = innings1.runs - innings2.runs;
      resultText = `${teamA.code} won by ${margin} run${margin === 1 ? '' : 's'}`;
    }
  }

  const current = activeInnings === 1 ? innings1 : innings2;
  let requiredRate = null;
  let runsNeeded = null;
  let ballsRemaining = null;
  if (activeInnings === 2 && target !== null && !innings2.completed) {
    runsNeeded = Math.max(0, target - innings2.runs);
    ballsRemaining = Math.max(0, oversPerInnings * 6 - innings2.legalBalls);
    requiredRate = ballsRemaining > 0 ? Math.round((runsNeeded / (ballsRemaining / 6)) * 100) / 100 : null;
  }

  const nextPos = nextDeliveryPosition(current.legalBalls);
  const lastBall = sorted.length > 0 ? sorted[sorted.length - 1] : null;
  const recentBalls = sorted.slice(-12).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    over: b.over,
    ballInOver: b.ballInOver,
    displayOver: b.displayOver,
    chip: classifyDelivery(b).chip,
    runs: totalBallRuns(b),
    extra: b.extra || null,
    wicket: Boolean(b.wicket),
  }));

  // Prediction window: fans can predict the next unstarted over in the active innings
  const startedOvers = new Set(current.oversBreakdown.map((o) => o.over));
  let openPredictionOver = null;
  if (status !== 'completed') {
    for (let o = 1; o <= oversPerInnings; o += 1) {
      if (!startedOvers.has(o)) {
        openPredictionOver = { innings: activeInnings, over: o };
        break;
      }
    }
  }

  return {
    matchId: match.id,
    title: match.title,
    venue: match.venue,
    format: match.format || 'T10',
    oversPerInnings,
    cycle: lastBall ? lastBall.cycle || 1 : 1,
    status,
    resultText,
    activeInnings,
    latestSeq: lastBall ? lastBall.seq : 0,
    score: `${current.runs}/${current.wickets}`,
    runs: current.runs,
    wickets: current.wickets,
    legalBalls: current.legalBalls,
    overs: current.overs,
    runRate: current.runRate,
    extras: current.extras,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRate,
    battingTeam: current.battingTeam,
    battingCode: current.battingCode,
    bowlingTeam: activeInnings === 1 ? teamB.name : teamA.name,
    bowlingCode: activeInnings === 1 ? teamB.code : teamA.code,
    currentBatters: current.currentBatters,
    currentBowler: current.currentBowler,
    partnership: current.partnership,
    thisOver: current.thisOver,
    recentBalls,
    openPredictionOver,
    innings: [innings1, innings2],
    lastBall: lastBall
      ? {
          seq: lastBall.seq,
          displayOver: lastBall.displayOver,
          batter: lastBall.batter,
          bowler: lastBall.bowler,
          runs: totalBallRuns(lastBall),
          chip: classifyDelivery(lastBall).chip,
          wicket: Boolean(lastBall.wicket),
          extra: lastBall.extra || null,
          commentary: lastBall.commentary || null,
        }
      : null,
  };
}

/**
 * Builds a compact, strictly verified stats snapshot used to ground AI Q&A and innings summaries.
 */
export function buildMatchStatsSnapshot(match, cycleBalls) {
  const scoreboard = computeMatchScoreboard(match, cycleBalls);
  const allBatters = [];
  const allBowlers = [];
  for (const inn of scoreboard.innings) {
    for (const b of inn.batters) {
      allBatters.push({ ...b, innings: inn.innings, team: inn.battingCode });
    }
    for (const bw of inn.bowlers) {
      allBowlers.push({ ...bw, innings: inn.innings, bowlingTeam: inn.innings === 1 ? match.teamBCode : match.teamACode });
    }
  }

  const topScorer = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topWicketTaker = [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const qualifiedSR = allBatters.filter((b) => b.balls >= 3);
  const highestStrikeRate = [...(qualifiedSR.length ? qualifiedSR : allBatters)].sort(
    (a, b) => b.strikeRate - a.strikeRate || b.runs - a.runs
  )[0] || null;
  const qualifiedEcon = allBowlers.filter((b) => b.legalBalls >= 6);
  const bestEconomy = [...(qualifiedEcon.length ? qualifiedEcon : allBowlers.filter((b) => b.legalBalls > 0))].sort(
    (a, b) => a.economy - b.economy || b.wickets - a.wickets
  )[0] || null;

  const totalFours = scoreboard.innings.reduce((acc, i) => acc + i.fours, 0);
  const totalSixes = scoreboard.innings.reduce((acc, i) => acc + i.sixes, 0);
  const totalWickets = scoreboard.innings.reduce((acc, i) => acc + i.wickets, 0);
  const totalRuns = scoreboard.innings.reduce((acc, i) => acc + i.runs, 0);
  const totalExtras = scoreboard.innings.reduce((acc, i) => acc + i.extras.total, 0);

  return {
    matchId: match.id,
    title: match.title,
    teamA: match.teamA,
    teamACode: match.teamACode,
    teamB: match.teamB,
    teamBCode: match.teamBCode,
    status: scoreboard.status,
    resultText: scoreboard.resultText,
    activeInnings: scoreboard.activeInnings,
    score: scoreboard.score,
    runs: scoreboard.runs,
    wickets: scoreboard.wickets,
    overs: scoreboard.overs,
    runRate: scoreboard.runRate,
    target: scoreboard.target,
    runsNeeded: scoreboard.runsNeeded,
    ballsRemaining: scoreboard.ballsRemaining,
    requiredRate: scoreboard.requiredRate,
    totals: {
      runs: totalRuns,
      wickets: totalWickets,
      fours: totalFours,
      sixes: totalSixes,
      extras: totalExtras,
      ballsRecorded: cycleBalls.length,
    },
    topScorer,
    topWicketTaker,
    highestStrikeRate,
    bestEconomy,
    allBatters,
    allBowlers,
    currentBatters: scoreboard.currentBatters,
    currentBowler: scoreboard.currentBowler,
    partnership: scoreboard.partnership,
    inningsSummaries: scoreboard.innings.map((inn) => ({
      innings: inn.innings,
      team: inn.battingTeam,
      code: inn.battingCode,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      fours: inn.fours,
      sixes: inn.sixes,
      extras: inn.extras,
      completed: inn.completed,
      fallOfWickets: inn.fallOfWickets,
      oversBreakdown: inn.oversBreakdown.map((o) => ({
        over: o.over,
        runs: o.runs,
        wickets: o.wickets,
        bowler: o.bowler,
        completed: o.completed,
      })),
    })),
    lastBall: scoreboard.lastBall,
    scoreboard,
  };
}
