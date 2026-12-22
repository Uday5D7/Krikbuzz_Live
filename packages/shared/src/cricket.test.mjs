import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateInningsScore,
  calculateOverBucket,
  computeScoreboard,
  formatBallBadge,
  formatOvers,
  scorePrediction,
} from './cricket.ts';

test('scoreboard counts only legal deliveries toward overs and run rate', () => {
  const score = calculateInningsScore([
    { totalRuns: 1, wicket: false, legal: true },
    { totalRuns: 5, wicket: false, legal: false },
    { totalRuns: 0, wicket: true, legal: true },
    { totalRuns: 4, wicket: false, legal: true },
  ]);

  assert.deepEqual(score, {
    runs: 10,
    wickets: 1,
    legalBalls: 3,
    overs: '0.3',
    runRate: 20,
  });
});

test('empty innings has zero overs and a finite zero run rate', () => {
  assert.deepEqual(calculateInningsScore([]), {
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    overs: '0.0',
    runRate: 0,
  });
});

test('rejects invalid run totals instead of producing an invalid score', () => {
  assert.throws(
    () => calculateInningsScore([{ totalRuns: -1, wicket: false, legal: true }]),
    RangeError,
  );
});

test('prediction buckets and 10/3/0 scoring match the contract', () => {
  assert.equal(calculateOverBucket(0), '0-5');
  assert.equal(calculateOverBucket(5), '0-5');
  assert.equal(calculateOverBucket(6), '6-10');
  assert.equal(calculateOverBucket(10), '6-10');
  assert.equal(calculateOverBucket(11), '11+');

  assert.deepEqual(scorePrediction('0-5', 4), {
    actualBucket: '0-5',
    points: 10,
    outcome: 'exact',
  });
  assert.deepEqual(scorePrediction('0-5', 8), {
    actualBucket: '6-10',
    points: 3,
    outcome: 'near',
  });
  assert.deepEqual(scorePrediction('0-5', 14), {
    actualBucket: '11+',
    points: 0,
    outcome: 'miss',
  });
});

test('formatOvers and formatBallBadge handle wides, no-balls, byes, and wickets', () => {
  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(11), '1.5');

  const base = {
    seq: 1,
    matchId: 'demo',
    cycleId: 'c1',
    innings: 1,
    over: 1,
    ballInOver: 1,
    displayOver: '0.1',
    batter: 'A',
    nonStriker: 'B',
    bowler: 'C',
    runs: 0,
    extra: 'none',
    extraRuns: 0,
    totalRuns: 0,
    legal: true,
    wicket: false,
    wicketType: 'none',
    playerOut: null,
    commentary: '',
    commentarySource: 'template',
    createdAt: '2026-12-21T00:00:00.000Z',
  };

  assert.equal(formatBallBadge(base), '•');
  assert.equal(formatBallBadge({ ...base, runs: 4, totalRuns: 4 }), '4');
  assert.equal(formatBallBadge({ ...base, wicket: true, wicketType: 'bowled' }), 'W');
  assert.equal(formatBallBadge({ ...base, extra: 'wide', extraRuns: 1, totalRuns: 1, legal: false }), 'wd');
  assert.equal(formatBallBadge({ ...base, extra: 'noball', runs: 4, extraRuns: 1, totalRuns: 5, legal: false }), '4nb');
  assert.equal(formatBallBadge({ ...base, extra: 'legbye', extraRuns: 2, totalRuns: 2 }), '2lb');
});

test('computeScoreboard accurately tracks extras, chase target, and required rate', () => {
  const match = {
    id: 'demo',
    title: 'India vs Australia',
    competition: 'INTERNATIONAL T20',
    venue: 'Wankhede Stadium, Mumbai',
    format: 'T20',
    oversPerInnings: 1,
    teamA: { name: 'India', shortName: 'IND', color: '#f2c88b' },
    teamB: { name: 'Australia', shortName: 'AUS', color: '#a9c1ff' },
    toss: 'India chose to bat',
    status: 'live',
    source: 'simulator',
    currentCycleId: 'c1',
    cycleNumber: 1,
    lastSeq: 8,
  };

  const mk = (seq, innings, over, ballInOver, batter, nonStriker, bowler, runs, extra, extraRuns, legal, wicket = false) => ({
    seq,
    matchId: 'demo',
    cycleId: 'c1',
    innings,
    over,
    ballInOver,
    displayOver: `${over - 1}.${ballInOver}`,
    batter,
    nonStriker,
    bowler,
    runs,
    extra,
    extraRuns,
    totalRuns: runs + extraRuns,
    legal,
    wicket,
    wicketType: wicket ? 'caught' : 'none',
    playerOut: wicket ? batter : null,
    commentary: 'test',
    commentarySource: 'template',
    createdAt: '2026-12-21T00:00:00.000Z',
  });

  const balls = [
    mk(1, 1, 1, 1, 'Rohit', 'Gill', 'Starc', 4, 'none', 0, true),
    mk(2, 1, 1, 2, 'Rohit', 'Gill', 'Starc', 0, 'wide', 1, false),
    mk(3, 1, 1, 2, 'Rohit', 'Gill', 'Starc', 6, 'none', 0, true),
    mk(4, 1, 1, 3, 'Rohit', 'Gill', 'Starc', 0, 'none', 0, true, true),
    mk(5, 1, 1, 4, 'Kohli', 'Gill', 'Starc', 0, 'bye', 1, true),
    mk(6, 1, 1, 5, 'Gill', 'Kohli', 'Starc', 2, 'none', 0, true),
    mk(7, 1, 1, 6, 'Gill', 'Kohli', 'Starc', 1, 'none', 0, true),
    // Innings 2 started
    mk(8, 2, 1, 1, 'Head', 'Marsh', 'Bumrah', 4, 'none', 0, true),
  ];

  const board = computeScoreboard(match, balls);
  assert.equal(board.innings.length, 2);
  assert.equal(board.innings[0].runs, 15);
  assert.equal(board.innings[0].wickets, 1);
  assert.equal(board.innings[0].overs, '1.0');
  assert.deepEqual(board.innings[0].extras, {
    wides: 1,
    noBalls: 0,
    byes: 1,
    legByes: 0,
    total: 2,
  });
  // Bowler is charged 14 (bye excluded)
  assert.equal(board.innings[0].bowlers[0].runsConceded, 14);
  assert.equal(board.innings[0].bowlers[0].wickets, 1);
  // Chase math
  assert.equal(board.target, 16);
  assert.equal(board.requiredRuns, 12);
  assert.equal(board.ballsRemaining, 5);
  assert.equal(board.status, 'live');
  assert.match(board.statusText, /Australia need 12 runs from 5 balls/);
});
