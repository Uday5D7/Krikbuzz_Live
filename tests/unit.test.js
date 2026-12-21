import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bucketForRuns,
  buildMatchStatsSnapshot,
  calculateRunRate,
  computeMatchScoreboard,
  formatOvers,
  isLegalDelivery,
} from '../server/cricket.js';
import { isOverLocked, isValidBucket, scorePrediction } from '../server/predictions.js';
import { hashPassword, signToken, verifyPassword, verifyToken } from '../server/auth.js';
import { SlidingWindowRateLimiter } from '../server/ratelimit.js';
import { deterministicModeration } from '../server/moderation.js';
import {
  answerMatchQuestionDeterministic,
  collectAllowedNumbers,
  generateTemplateCommentary,
  verifyNumericGrounding,
} from '../server/ai.js';

const MOCK_MATCH = {
  id: 'demo',
  title: 'Test XI vs Demo XI',
  venue: 'Test Ground',
  teamA: 'Test XI',
  teamACode: 'TST',
  teamB: 'Demo XI',
  teamBCode: 'DMO',
  oversPerInnings: 4,
};

test('cricket: legal ball counting excludes wides and noballs, includes byes and legbyes', () => {
  assert.equal(isLegalDelivery({ extra: null }), true);
  assert.equal(isLegalDelivery({ extra: 'bye' }), true);
  assert.equal(isLegalDelivery({ extra: 'legbye' }), true);
  assert.equal(isLegalDelivery({ extra: 'wide' }), false);
  assert.equal(isLegalDelivery({ extra: 'noball' }), false);

  assert.equal(formatOvers(0), '0.0');
  assert.equal(formatOvers(5), '0.5');
  assert.equal(formatOvers(6), '1.0');
  assert.equal(formatOvers(14), '2.2');
  assert.equal(calculateRunRate(18, 12), 9);
  assert.equal(calculateRunRate(10, 0), 0);
});

test('cricket: scoreboard computes runs, wickets, overs, extras and run rate to the exact ball', () => {
  const balls = [
    { seq: 1, cycle: 1, innings: 1, over: 1, ballInOver: 1, displayOver: '0.1', batter: 'A', nonStriker: 'B', bowler: 'X', runs: 4, extra: null, totalRuns: 4, wicket: false },
    { seq: 2, cycle: 1, innings: 1, over: 1, ballInOver: 2, displayOver: '0.2', batter: 'A', nonStriker: 'B', bowler: 'X', runs: 0, extra: 'wide', totalRuns: 1, wicket: false },
    { seq: 3, cycle: 1, innings: 1, over: 1, ballInOver: 2, displayOver: '0.2', batter: 'A', nonStriker: 'B', bowler: 'X', runs: 6, extra: 'noball', totalRuns: 7, wicket: false },
    { seq: 4, cycle: 1, innings: 1, over: 1, ballInOver: 2, displayOver: '0.2', batter: 'A', nonStriker: 'B', bowler: 'X', runs: 1, extra: 'legbye', totalRuns: 1, wicket: false },
    { seq: 5, cycle: 1, innings: 1, over: 1, ballInOver: 3, displayOver: '0.3', batter: 'B', nonStriker: 'A', bowler: 'X', runs: 0, extra: null, totalRuns: 0, wicket: true, wicketType: 'bowled', playerOut: 'B' },
  ];

  const sb = computeMatchScoreboard(MOCK_MATCH, balls);
  assert.equal(sb.runs, 13);
  assert.equal(sb.wickets, 1);
  assert.equal(sb.legalBalls, 3); // seq 1, 4, 5 only
  assert.equal(sb.overs, '0.3');
  assert.equal(sb.runRate, 26); // 13 / 0.5 overs
  assert.equal(sb.extras.wides, 1);
  assert.equal(sb.extras.noballs, 1);
  assert.equal(sb.extras.legbyes, 1);
  assert.equal(sb.extras.total, 3);

  const inn1 = sb.innings[0];
  const batterA = inn1.batters.find((b) => b.name === 'A');
  assert.equal(batterA.runs, 10); // 4 + 6 (noball bat runs)
  assert.equal(batterA.balls, 3); // seq 1, 3 (nb faced), 4 (lb faced)
  const bowlerX = inn1.bowlers.find((b) => b.name === 'X');
  assert.equal(bowlerX.wickets, 1);
  assert.equal(bowlerX.runs, 12); // legbye not charged to bowler
  assert.equal(bowlerX.overs, '0.3');
});

test('predictions: validation, locking, and 10 / 3 / 0 scoring rules', () => {
  assert.equal(isValidBucket('0-5'), true);
  assert.equal(isValidBucket('6-10'), true);
  assert.equal(isValidBucket('11+'), true);
  assert.equal(isValidBucket('12-15'), false);

  assert.equal(bucketForRuns(0), '0-5');
  assert.equal(bucketForRuns(5), '0-5');
  assert.equal(bucketForRuns(6), '6-10');
  assert.equal(bucketForRuns(10), '6-10');
  assert.equal(bucketForRuns(11), '11+');

  // Exact = 10
  assert.equal(scorePrediction('6-10', 8).points, 10);
  assert.equal(scorePrediction('0-5', 5).outcome, 'exact');
  assert.equal(scorePrediction('11+', 16).points, 10);

  // Adjacent = 3
  assert.equal(scorePrediction('0-5', 6).points, 3);
  assert.equal(scorePrediction('6-10', 4).points, 3);
  assert.equal(scorePrediction('6-10', 12).points, 3);
  assert.equal(scorePrediction('11+', 9).outcome, 'near');

  // Non-adjacent = 0
  assert.equal(scorePrediction('0-5', 14).points, 0);
  assert.equal(scorePrediction('11+', 3).outcome, 'miss');

  // Locking
  assert.equal(
    isOverLocked({ innings: 1, over: 2, activeInnings: 1, oversPerInnings: 10, startedOversForInnings: new Set([1]), matchStatus: 'live' }).locked,
    false
  );
  assert.equal(
    isOverLocked({ innings: 1, over: 1, activeInnings: 1, oversPerInnings: 10, startedOversForInnings: new Set([1]), matchStatus: 'live' }).locked,
    true
  );
});

test('auth: scrypt hashing and HS256 JWT verification reject tampering', () => {
  const hash = hashPassword('SuperSecret123');
  assert.equal(verifyPassword('SuperSecret123', hash), true);
  assert.equal(verifyPassword('WrongPassword', hash), false);

  const secret = 'unit-test-secret';
  const token = signToken({ id: 'u1', email: 'fan@test.com', name: 'Fan', role: 'fan' }, secret, 60);
  const decoded = verifyToken(token, secret);
  assert.equal(decoded.sub, 'u1');
  assert.equal(decoded.role, 'fan');

  assert.equal(verifyToken(`${token}tampered`, secret), null);
  assert.equal(verifyToken(token, 'wrong-secret'), null);

  const expired = signToken({ id: 'u1', email: 'fan@test.com', name: 'Fan', role: 'fan' }, secret, -10);
  assert.equal(verifyToken(expired, secret), null);
});

test('ratelimit: allows 5 messages per 10 seconds and blocks the 6th', () => {
  const rl = new SlidingWindowRateLimiter({ maxRequests: 5, windowMs: 10_000 });
  const t0 = 1_000_000;
  for (let i = 0; i < 5; i += 1) {
    assert.equal(rl.check('u1', t0 + i * 500).allowed, true);
  }
  const blocked = rl.check('u1', t0 + 3000);
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSeconds >= 1);

  // Other user unaffected
  assert.equal(rl.check('u2', t0 + 3000).allowed, true);
  // After 10s window slides past first message, allowed again
  assert.equal(rl.check('u1', t0 + 10_001).allowed, true);
});

test('moderation: blocks abusive language & obfuscations while allowing cricket banter', () => {
  assert.equal(deterministicModeration('What a brilliant six by Kohli!').flagged, false);
  assert.equal(deterministicModeration('Bowler got smashed that over, come on!').flagged, false);
  assert.equal(deterministicModeration('You are a total idiot').flagged, true);
  assert.equal(deterministicModeration('f u c k you').flagged, true);
  assert.equal(deterministicModeration('go d1e loser').flagged, true); // leetspeak obfuscation caught
  assert.equal(deterministicModeration('kill yourself right now').flagged, true);
  assert.equal(deterministicModeration('aaaaaaaaaaaaaaa').flagged, true);
});

test('AI grounding: numeric verifier blocks hallucinations and Q&A refuses unanswerable questions', () => {
  const balls = [
    { seq: 1, cycle: 1, innings: 1, over: 1, ballInOver: 1, displayOver: '0.1', batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'J. Bumrah', runs: 6, extra: null, totalRuns: 6, wicket: false },
    { seq: 2, cycle: 1, innings: 1, over: 1, ballInOver: 2, displayOver: '0.2', batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'J. Bumrah', runs: 4, extra: null, totalRuns: 4, wicket: false },
    { seq: 3, cycle: 1, innings: 1, over: 1, ballInOver: 3, displayOver: '0.3', batter: 'V. Kohli', nonStriker: 'R. Sharma', bowler: 'J. Bumrah', runs: 0, extra: null, totalRuns: 0, wicket: true, wicketType: 'bowled', playerOut: 'V. Kohli' },
  ];
  const snap = buildMatchStatsSnapshot(MOCK_MATCH, balls);
  const allowed = collectAllowedNumbers({ topScorer: snap.topScorer, score: snap.score });
  assert.equal(verifyNumericGrounding('V. Kohli scored 10 runs off 3 balls.', allowed).valid, true);
  assert.equal(verifyNumericGrounding('V. Kohli scored 74 runs at 182.5 kmph.', allowed).valid, false);

  const topAns = answerMatchQuestionDeterministic('Who is the top scorer?', snap);
  assert.equal(topAns.refused, false);
  assert.match(topAns.answer, /V\. Kohli/);
  assert.match(topAns.answer, /10/);

  const weatherAns = answerMatchQuestionDeterministic('What is the weather forecast at the stadium?', snap);
  assert.equal(weatherAns.refused, true);

  const winAns = answerMatchQuestionDeterministic('Who will win the match?', snap);
  assert.equal(winAns.refused, true);

  const comm = generateTemplateCommentary(balls[0], snap.scoreboard);
  assert.match(comm, /SIX/i);
  assert.match(comm, /V\. Kohli/);
});
