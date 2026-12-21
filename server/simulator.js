import { classifyDelivery, computeMatchScoreboard, nextDeliveryPosition } from './cricket.js';
import { generateBallCommentary, generateInningsSummary } from './ai.js';

const TEAM_ROSTERS = {
  MUM: {
    batters: [
      'R. Sharma',
      'I. Kishan',
      'S. Yadav',
      'T. Varma',
      'H. Pandya',
      'T. David',
      'N. Wadhera',
      'P. Chawla',
      'J. Bumrah',
      'T. Boult',
      'A. Madhwal',
    ],
    bowlers: ['J. Bumrah', 'T. Boult', 'H. Pandya', 'P. Chawla', 'A. Madhwal'],
  },
  BLR: {
    batters: [
      'V. Kohli',
      'F. du Plessis',
      'R. Patidar',
      'G. Maxwell',
      'C. Green',
      'D. Karthik',
      'M. Lomror',
      'M. Siraj',
      'J. Hazlewood',
      'Y. Dayal',
      'K. Sharma',
    ],
    bowlers: ['M. Siraj', 'J. Hazlewood', 'G. Maxwell', 'Y. Dayal', 'K. Sharma'],
  },
  CSK: {
    batters: [
      'R. Gaikwad',
      'D. Conway',
      'A. Rahane',
      'S. Dube',
      'R. Jadeja',
      'M. Dhoni',
      'M. Ali',
      'D. Chahar',
      'M. Pathirana',
      'T. Deshpande',
      'M. Theekshana',
    ],
    bowlers: ['D. Chahar', 'M. Pathirana', 'R. Jadeja', 'T. Deshpande', 'M. Theekshana'],
  },
  KKR: {
    batters: [
      'S. Narine',
      'P. Salt',
      'S. Iyer',
      'V. Iyer',
      'R. Singh',
      'A. Russell',
      'R. Singh Jr',
      'M. Starc',
      'V. Chakravarthy',
      'H. Rana',
      'S. Sharma',
    ],
    bowlers: ['M. Starc', 'S. Narine', 'V. Chakravarthy', 'H. Rana', 'A. Russell'],
  },
};

function getRoster(code, fallbackName) {
  if (TEAM_ROSTERS[code]) return TEAM_ROSTERS[code];
  return {
    batters: Array.from({ length: 11 }, (_, i) => `${fallbackName} Batter ${i + 1}`),
    bowlers: Array.from({ length: 5 }, (_, i) => `${fallbackName} Bowler ${i + 1}`),
  };
}

function weightedRandomOutcome(inningsState, isLastOver, overrides = null) {
  if (overrides && typeof overrides === 'object') {
    return {
      runs: Number(overrides.runs ?? 0),
      extra: overrides.extra || null,
      extraRuns: Number(overrides.extraRuns ?? 0),
      wicket: Boolean(overrides.wicket),
      wicketType: overrides.wicket ? overrides.wicketType || 'caught' : null,
    };
  }

  // Dramatic T10/T20 scoring weights (slightly higher scoring in final overs)
  const roll = Math.random();
  if (roll < 0.055) return { runs: 0, extra: 'wide', extraRuns: 0, wicket: false, wicketType: null };
  if (roll < 0.075) return { runs: Math.random() < 0.45 ? 1 : Math.random() < 0.8 ? 4 : 0, extra: 'noball', extraRuns: 0, wicket: false, wicketType: null };
  if (roll < 0.09) return { runs: Math.random() < 0.7 ? 1 : 2, extra: Math.random() < 0.5 ? 'bye' : 'legbye', extraRuns: 0, wicket: false, wicketType: null };
  if (roll < (isLastOver ? 0.165 : 0.145) && inningsState.wickets < 9) {
    const kinds = ['caught', 'caught', 'bowled', 'lbw', 'run out', 'stumped'];
    return {
      runs: 0,
      extra: null,
      extraRuns: 0,
      wicket: true,
      wicketType: kinds[Math.floor(Math.random() * kinds.length)],
    };
  }
  const runRoll = Math.random();
  if (runRoll < 0.24) return { runs: 0, extra: null, extraRuns: 0, wicket: false, wicketType: null };
  if (runRoll < 0.55) return { runs: 1, extra: null, extraRuns: 0, wicket: false, wicketType: null };
  if (runRoll < 0.69) return { runs: 2, extra: null, extraRuns: 0, wicket: false, wicketType: null };
  if (runRoll < 0.71) return { runs: 3, extra: null, extraRuns: 0, wicket: false, wicketType: null };
  if (runRoll < 0.88) return { runs: 4, extra: null, extraRuns: 0, wicket: false, wicketType: null };
  return { runs: 6, extra: null, extraRuns: 0, wicket: false, wicketType: null };
}

/**
 * Determines striker, non-striker, and bowler for the NEXT ball from prior cycle deliveries.
 */
function pickPlayersForNextBall(match, inningsNum, inningsState, priorInningsBalls) {
  const battingCode = inningsNum === 1 ? match.teamACode : match.teamBCode;
  const bowlingCode = inningsNum === 1 ? match.teamBCode : match.teamACode;
  const battingRoster = getRoster(battingCode, inningsNum === 1 ? match.teamA : match.teamB);
  const bowlingRoster = getRoster(bowlingCode, inningsNum === 1 ? match.teamB : match.teamA);

  const pos = nextDeliveryPosition(inningsState.legalBalls);
  const bowler = bowlingRoster.bowlers[(pos.over - 1) % bowlingRoster.bowlers.length];

  if (priorInningsBalls.length === 0) {
    return {
      batter: battingRoster.batters[0],
      nonStriker: battingRoster.batters[1],
      bowler,
      nextBatterIndex: 2,
    };
  }

  const outSet = new Set(inningsState.fallOfWickets.map((f) => f.batter));
  const lastBall = priorInningsBalls[priorInningsBalls.length - 1];
  let striker = lastBall.batter;
  let nonStriker = lastBall.nonStriker;

  // Replace dismissed batter with next available player in batting order
  const pickNextBatter = () => {
    for (const name of battingRoster.batters) {
      if (!outSet.has(name) && name !== striker && name !== nonStriker) return name;
    }
    return battingRoster.batters[0];
  };

  if (lastBall.wicket) {
    const dismissed = lastBall.playerOut || lastBall.batter;
    if (dismissed === striker) striker = pickNextBatter();
    else if (dismissed === nonStriker) nonStriker = pickNextBatter();
  }

  // Strike rotation on odd runs (bat runs or byes/legbyes)
  const swapForRuns = !lastBall.wicket && lastBall.extra !== 'wide' && (lastBall.runs % 2 === 1);
  if (swapForRuns) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  // End of over strike swap (when previous ball completed a legal over)
  const prevWasEndOfOver = lastBall.isLegal && lastBall.ballInOver === 6;
  if (prevWasEndOfOver) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  if (!striker || outSet.has(striker)) striker = pickNextBatter();
  if (!nonStriker || outSet.has(nonStriker) || nonStriker === striker) nonStriker = pickNextBatter();

  return { batter: striker, nonStriker, bowler };
}

/**
 * Generates, persists, scores predictions, broadcasts over WS/PubSub, and asynchronously
 * attaches grounded AI commentary (and innings summary when an innings finishes).
 */
export async function simulateNextBall({ db, hub, config, matchId = 'demo', overrides = null, skipAsyncAI = false }) {
  const match = db.getMatch(matchId);
  if (!match) throw new Error(`Match ${matchId} not found`);

  let cycle = match.currentCycle;
  let cycleBalls = db.getCycleBalls(matchId, cycle);
  let scoreboard = computeMatchScoreboard(match, cycleBalls);

  // If the current cycle finished, loop cleanly into the next cycle while keeping `seq` monotonic forever!
  if (scoreboard.status === 'completed') {
    cycle = db.advanceMatchCycle(matchId);
    cycleBalls = [];
    scoreboard = computeMatchScoreboard({ ...match, currentCycle: cycle }, cycleBalls);
  }

  const inningsNum = scoreboard.activeInnings === 2 || scoreboard.innings[0].completed ? 2 : 1;
  const inningsState = scoreboard.innings[inningsNum - 1];
  const priorInningsBalls = cycleBalls.filter((b) => b.innings === inningsNum);
  const pos = nextDeliveryPosition(inningsState.legalBalls);
  const isLastOver = pos.over === match.oversPerInnings;

  const { batter, nonStriker, bowler } = pickPlayersForNextBall(match, inningsNum, inningsState, priorInningsBalls);
  const outcome = weightedRandomOutcome(inningsState, isLastOver, overrides);

  const deliveryDraft = {
    matchId,
    cycle,
    innings: inningsNum,
    over: pos.over,
    ballInOver: pos.ballInOver,
    displayOver: pos.displayOver,
    batter: overrides?.batter || batter,
    nonStriker: overrides?.nonStriker || nonStriker,
    bowler: overrides?.bowler || bowler,
    runs: outcome.runs,
    extra: outcome.extra,
    extraRuns: outcome.extraRuns,
    wicket: outcome.wicket,
    wicketType: outcome.wicketType,
    playerOut: outcome.wicket ? (overrides?.playerOut || overrides?.batter || batter) : null,
  };

  const classified = classifyDelivery(deliveryDraft);
  deliveryDraft.isLegal = classified.isLegal;
  deliveryDraft.totalRuns = classified.totalRuns;

  // 1. Persist ball atomically with strictly increasing `seq`.
  const savedBall = db.insertBall(deliveryDraft);

  // 2. Recompute exact ball-accurate scoreboard.
  const updatedCycleBalls = [...cycleBalls, savedBall];
  const updatedScoreboard = computeMatchScoreboard({ ...match, currentCycle: cycle }, updatedCycleBalls);
  const updatedInnings = updatedScoreboard.innings[inningsNum - 1];

  // 3. Score predictions if this over just completed (6 legal balls) or the innings ended mid-over.
  const overEntry = updatedInnings.oversBreakdown.find((o) => o.over === savedBall.over);
  let scoredPredictions = [];
  if (overEntry && overEntry.completed) {
    scoredPredictions = db.scoreOverPredictions(matchId, cycle, inningsNum, savedBall.over, overEntry.runs);
  }

  // 4. Broadcast live ball immediately (NEVER blocked by AI generation!).
  if (hub) {
    await hub.publish(matchId, {
      type: 'ball',
      seq: savedBall.seq,
      matchId,
      ball: savedBall,
      scoreboard: updatedScoreboard,
    });

    if (scoredPredictions.length > 0) {
      await hub.publish(matchId, {
        type: 'leaderboard',
        matchId,
        scoredOver: {
          innings: inningsNum,
          over: savedBall.over,
          actualRuns: overEntry.runs,
          actualBucket: overEntry.bucket,
          scoredCount: scoredPredictions.length,
        },
        leaderboard: db.getLeaderboard(matchId),
      });
    }
  }

  // 5. Async non-blocking AI commentary (M6a) and innings summary (G2).
  const runAsyncAI = async () => {
    try {
      const { commentary, source } = await generateBallCommentary(savedBall, updatedScoreboard, config);
      db.updateBallCommentary(matchId, savedBall.seq, commentary, source);
      if (hub) {
        await hub.publish(matchId, {
          type: 'commentary',
          matchId,
          seq: savedBall.seq,
          commentary,
          source,
        });
      }
    } catch {
      // Commentary must never crash live match loop
    }

    if (updatedInnings.completed) {
      try {
        const existing = db.getInningsSummaries(matchId, cycle).find((s) => s.innings === inningsNum);
        if (!existing) {
          const generated = await generateInningsSummary(updatedInnings, match, config);
          const saved = db.saveInningsSummary({
            matchId,
            cycle,
            innings: inningsNum,
            headline: generated.headline,
            highlights: generated.highlights,
            score: generated.score,
            overs: generated.overs,
            runRate: generated.runRate,
            source: generated.source,
          });
          if (hub) {
            await hub.publish(matchId, {
              type: 'innings_summary',
              matchId,
              summary: saved,
            });
          }
        }
      } catch {
        // Ignore summary errors
      }
    }
  };

  if (skipAsyncAI) {
    // No background timer leak in tight unit tests
    await runAsyncAI();
  } else {
    setImmediate(() => {
      runAsyncAI().catch(() => {});
    });
  }

  return {
    ball: savedBall,
    scoreboard: updatedScoreboard,
    scoredPredictions,
  };
}

/**
 * Seeds the always-live `demo` match with an exciting opening stretch so first-time visitors
 * immediately see a full scoreboard, wickets, batters, bowler, and AI commentary.
 */
export async function seedDemoMatchIfEmpty({ db, config, initialBalls = 14 }) {
  const match = db.getMatch('demo');
  if (!match) return;
  if (db.getLatestSeq('demo') > 0) return;

  for (let i = 0; i < initialBalls; i += 1) {
    await simulateNextBall({
      db,
      hub: null,
      config: { ...config, geminiApiKey: '' }, // Instant grounded template during boot seed
      matchId: 'demo',
      skipAsyncAI: true,
    });
  }
}

/**
 * Always-live background simulator loop for the `demo` match.
 * Drives >= 1 ball every `intervalMs` (default 2500ms), pausing briefly between completed matches
 * before starting a fresh cycle with strictly increasing `seq`.
 */
export function startDemoSimulator({ db, hub, config }) {
  let stopped = false;
  let timer = null;
  const intervalMs = config.simulatorIntervalMs || 2500;
  const pauseMs = config.loopPauseMs || 8000;

  const scheduleNext = (delay) => {
    if (stopped) return;
    timer = setTimeout(tick, delay);
    timer.unref?.();
  };

  const tick = async () => {
    if (stopped) return;
    try {
      const result = await simulateNextBall({ db, hub, config, matchId: 'demo' });
      const nextDelay = result.scoreboard.status === 'completed' ? pauseMs : intervalMs;
      scheduleNext(nextDelay);
    } catch (err) {
      console.error('[simulator] error:', err.message);
      scheduleNext(intervalMs);
    }
  };

  scheduleNext(intervalMs);

  return {
    stop() {
      stopped = true;
      if (timer) clearTimeout(timer);
    },
  };
}
