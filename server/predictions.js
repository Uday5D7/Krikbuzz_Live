import { VALID_BUCKETS, bucketForRuns } from './cricket.js';

export function isValidBucket(bucket) {
  return VALID_BUCKETS.includes(bucket);
}

export function bucketIndex(bucket) {
  return VALID_BUCKETS.indexOf(bucket);
}

/**
 * Scoring rules (M4):
 * - 10 points for exact bucket match
 * - 3 points for the adjacent ("next") bucket
 * - 0 points otherwise
 */
export function scorePrediction(predictedBucket, actualRuns) {
  const actualBucket = bucketForRuns(actualRuns);
  const pIdx = bucketIndex(predictedBucket);
  const aIdx = bucketIndex(actualBucket);

  if (pIdx === -1 || aIdx === -1) {
    return { points: 0, outcome: 'invalid', actualBucket };
  }
  const distance = Math.abs(pIdx - aIdx);
  if (distance === 0) {
    return { points: 10, outcome: 'exact', actualBucket };
  }
  if (distance === 1) {
    return { points: 3, outcome: 'near', actualBucket };
  }
  return { points: 0, outcome: 'miss', actualBucket };
}

/**
 * Checks whether an over is still open for predictions (must have zero balls bowled yet).
 */
export function isOverLocked({ innings, over, activeInnings, oversPerInnings, startedOversForInnings, matchStatus }) {
  if (matchStatus === 'completed') {
    return { locked: true, reason: 'Match cycle is already completed.' };
  }
  if (innings < activeInnings) {
    return { locked: true, reason: `Innings ${innings} is already finished.` };
  }
  if (over < 1 || over > oversPerInnings) {
    return { locked: true, reason: `Over must be between 1 and ${oversPerInnings}.` };
  }
  if (startedOversForInnings.has(over)) {
    return { locked: true, reason: `Over ${over} has already started and is locked.` };
  }
  return { locked: false, reason: null };
}
