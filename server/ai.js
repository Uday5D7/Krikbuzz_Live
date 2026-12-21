import { classifyDelivery, totalBallRuns } from './cricket.js';

/**
 * Extracts text from Gemini v1/interactions response payload.
 */
function extractInteractionText(data) {
  if (!data) return '';
  if (typeof data.output_text === 'string') return data.output_text.trim();
  const steps = Array.isArray(data.steps) ? data.steps : [];
  for (let i = steps.length - 1; i >= 0; i -= 1) {
    const step = steps[i];
    if (step?.type === 'model_output' && Array.isArray(step.content)) {
      const texts = step.content.filter((c) => c?.type === 'text' && c.text).map((c) => c.text);
      if (texts.length) return texts.join('').trim();
    }
  }
  return '';
}

async function callGemini({ config, model, systemInstruction, input, timeoutMs }) {
  if (!config?.geminiApiKey) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || config.geminiTimeoutMs || 4500);
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.geminiApiKey,
      },
      body: JSON.stringify({
        model: model || config.geminiModel || 'gemini-3.5-flash-lite',
        store: false,
        system_instruction: systemInstruction,
        input,
      }),
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const text = extractInteractionText(data);
    return text || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Collects every numeric token that legitimately appears inside a structured object.
 * Used as a hard post-generation verifier to stop the LLM from inventing stats.
 */
export function collectAllowedNumbers(value, set = new Set()) {
  if (value === null || value === undefined) return set;
  if (typeof value === 'number' && Number.isFinite(value)) {
    set.add(String(value));
    set.add(String(Math.round(value)));
    set.add(value.toFixed(1));
    set.add(value.toFixed(2));
    // Also strip trailing .0 / .00
    set.add(String(Number(value.toFixed(2))));
    return set;
  }
  if (typeof value === 'string') {
    const matches = value.match(/\d+(?:\.\d+)?/g);
    if (matches) {
      for (const m of matches) {
        set.add(m);
        const n = Number(m);
        if (Number.isFinite(n)) {
          set.add(String(n));
          set.add(n.toFixed(1));
          set.add(n.toFixed(2));
        }
      }
    }
    return set;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectAllowedNumbers(item, set);
    return set;
  }
  if (typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'seq' || k === 'cycle') continue;
      collectAllowedNumbers(v, set);
    }
  }
  return set;
}

/**
 * Verifies that every numeric claim in `answer` exists in `allowedNumbers`.
 * Returns { valid: boolean, ungrounded: string[] }.
 */
export function verifyNumericGrounding(answer, allowedNumbers) {
  const tokens = String(answer).match(/\d+(?:\.\d+)?/g) || [];
  const ungrounded = [];
  for (const tok of tokens) {
    const num = Number(tok);
    const normalized = Number.isFinite(num) ? String(num) : tok;
    const isSmallCount = num === 1 || num === 2 || num === 3 || num === 4 || num === 6 || num === 0;
    if (allowedNumbers.has(tok) || allowedNumbers.has(normalized)) continue;
    // Allow formatting like 10.0 vs 10 or 8.50 vs 8.5
    if (Number.isFinite(num) && (allowedNumbers.has(num.toFixed(1)) || allowedNumbers.has(num.toFixed(2)))) continue;
    // Strictly reject any invented stat number (except common literal cricket terms like "1st" handled safely)
    if (!isSmallCount || tok.includes('.')) {
      ungrounded.push(tok);
    }
  }
  return { valid: ungrounded.length === 0, ungrounded };
}

/**
 * Deterministic grounded commentary generator (zero hallucination, instant).
 */
export function generateTemplateCommentary(ball, scoreboardAfter) {
  const info = classifyDelivery(ball);
  const runs = totalBallRuns(ball);
  const score = scoreboardAfter ? `${scoreboardAfter.runs}/${scoreboardAfter.wickets}` : null;
  const overLabel = ball.displayOver || `${ball.over - 1}.${ball.ballInOver}`;

  if (ball.wicket) {
    const kind = ball.wicketType || 'caught';
    const outText =
      kind === 'bowled'
        ? 'cleans him up!'
        : kind === 'lbw'
          ? 'trapped plumb in front, LBW!'
          : kind === 'run out'
            ? 'direct hit and caught short — run out!'
            : kind === 'stumped'
              ? 'beaten in flight and stumped!'
              : 'straight to the fielder — gone!';
    return `${overLabel} WICKET! ${ball.bowler} strikes as ${ball.batter} departs (${kind}) — ${outText}${score ? ` Score ${score}.` : ''}`;
  }

  if (ball.extra === 'wide') {
    return `${overLabel} Wide from ${ball.bowler}, ${runs} extra run${runs === 1 ? '' : 's'} added to the total.${score ? ` Now ${score}.` : ''}`;
  }

  if (ball.extra === 'noball') {
    return `${overLabel} No-ball by ${ball.bowler}! ${ball.batter} takes ${ball.runs} off the bat (${runs} total added). Free hit coming up!`;
  }

  if (ball.extra === 'bye' || ball.extra === 'legbye') {
    const label = ball.extra === 'bye' ? 'bye' : 'leg bye';
    return `${overLabel} ${runs} ${label}${runs === 1 ? '' : 's'} off ${ball.bowler}, ${ball.batter} and partner scamper through.`;
  }

  if (ball.runs === 6) {
    const verbs = ['launches it deep into the stands', 'sends it soaring over the rope', 'clobbers a huge maximum'];
    const v = verbs[ball.seq % verbs.length];
    return `${overLabel} SIX! ${ball.batter} ${v} off ${ball.bowler}!${score ? ` Score ${score}.` : ''}`;
  }
  if (ball.runs === 4) {
    const verbs = ['cracks it through the gap for four', 'threads the infield cleanly to the fence', 'punches it away for a crisp boundary'];
    const v = verbs[ball.seq % verbs.length];
    return `${overLabel} FOUR! ${ball.batter} ${v} off ${ball.bowler}!`;
  }
  if (ball.runs === 0) {
    return `${overLabel} Dot ball — tidy line from ${ball.bowler}, ${ball.batter} respects it for no run.`;
  }
  if (ball.runs === 1) {
    return `${overLabel} ${ball.batter} works ${ball.bowler} for a quick single to keep the board ticking.`;
  }
  if (ball.runs === 2) {
    return `${overLabel} Well placed by ${ball.batter} off ${ball.bowler}, they come back comfortably for 2.`;
  }
  if (ball.runs === 3) {
    return `${overLabel} Great running! ${ball.batter} pushes ${ball.bowler} into the deep and picks up 3.`;
  }
  return `${overLabel} ${runs} run${runs === 1 ? '' : 's'} scored by ${ball.batter} off ${ball.bowler}.`;
}

/**
 * Generates a single line of AI commentary strictly from ball facts. Never throws.
 */
export async function generateBallCommentary(ball, scoreboardAfter, config) {
  const fallback = generateTemplateCommentary(ball, scoreboardAfter);
  if (!config?.geminiApiKey) {
    return { commentary: fallback, source: 'grounded-template' };
  }

  const factPacket = {
    over: ball.displayOver,
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runs,
    totalRunsOnBall: totalBallRuns(ball),
    extra: ball.extra || 'none',
    wicket: Boolean(ball.wicket),
    wicketType: ball.wicketType || null,
    scoreAfter: scoreboardAfter ? `${scoreboardAfter.runs}/${scoreboardAfter.wickets}` : null,
  };

  const allowed = collectAllowedNumbers(factPacket);
  const text = await callGemini({
    config,
    model: config.geminiModel,
    systemInstruction:
      'You are a crisp T20 cricket commentator. Write ONE exciting sentence (max 22 words) describing ONLY the provided delivery JSON. Never invent shot angles, stadium names, speeds, records, or numbers not in the JSON.',
    input: JSON.stringify(factPacket),
    timeoutMs: Math.min(config.geminiTimeoutMs || 4000, 4000),
  });

  if (!text) return { commentary: fallback, source: 'grounded-template' };
  const cleaned = text.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
  const check = verifyNumericGrounding(cleaned, allowed);
  if (!check.valid || cleaned.length > 220) {
    return { commentary: fallback, source: 'grounded-template-guarded' };
  }
  return { commentary: cleaned, source: 'gemini' };
}

/**
 * Detects questions that cannot be answered from stored ball-by-ball match data.
 */
const UNANSWERABLE_PATTERNS = [
  { regex: /\b(who will win|predict|prediction|win probability|odds|betting|dream11|fantasy|chances of winning|likely to win)\b/i, reason: 'future predictions or win probabilities' },
  { regex: /\b(weather|rain|temperature|humidity|forecast|pitch report|dew|wind speed|stadium capacity|boundary size|ground dimensions)\b/i, reason: 'weather, pitch, or venue conditions' },
  { regex: /\b(salary|net worth|age|birthday|wife|married|girlfriend|height|weight|coach|owner|sponsor|umpire|referee|commentator|ticket|tv channel|broadcast|streaming)\b/i, reason: 'off-field, personal, or broadcast metadata' },
  { regex: /\b(career|world cup|ipl history|last season|all[- ]time|head[- ]to[- ]head|yesterday|previous match|next match|ranking|icc)\b/i, reason: 'historical or external tournament records' },
  { regex: /\b(injur|fitness|speed|kmph|mph|pace|spin turn|hawkeye|ball tracking|drs|toss|playing xi)\b/i, reason: 'telemetry, toss, or medical information' },
  { regex: /\b(capital of|president|recipe|code|python|javascript|math|joke|poem|story|meaning of life)\b/i, reason: 'topics outside this cricket match' },
];

/**
 * Deterministic grounded answer engine for "Ask the match" (M6b).
 * Strictly answers ONLY from `snapshot`, never invents a number, and refuses unsupported questions.
 */
export function answerMatchQuestionDeterministic(question, snapshot) {
  const q = String(question || '').trim();
  const lower = q.toLowerCase();

  if (!q) {
    return {
      answer: 'Please ask a question about the current match (for example: "Who is the top scorer?", "What is the current run rate?", or "Who has the most wickets?").',
      refused: true,
      factsUsed: [],
    };
  }

  for (const rule of UNANSWERABLE_PATTERNS) {
    if (rule.regex.test(lower)) {
      return {
        answer: `I can't answer questions about ${rule.reason} because only ball-by-ball data from this match is stored. Try asking about the score, top scorer, wickets, run rate, extras, or individual player stats.`,
        refused: true,
        factsUsed: ['scope_guard'],
      };
    }
  }

  if (snapshot.totals.ballsRecorded === 0) {
    return {
      answer: 'No balls have been bowled yet in this match cycle, so I do not have stats to report yet.',
      refused: true,
      factsUsed: ['empty_match'],
    };
  }

  // Specific player lookup (match full name or last name)
  const mentionedBatter = snapshot.allBatters.find((b) => {
    const parts = b.name.toLowerCase().split(/\s+/);
    return lower.includes(b.name.toLowerCase()) || parts.some((p) => p.length >= 4 && new RegExp(`\\b${p}\\b`).test(lower));
  });
  const mentionedBowler = snapshot.allBowlers.find((b) => {
    const parts = b.name.toLowerCase().split(/\s+/);
    return lower.includes(b.name.toLowerCase()) || parts.some((p) => p.length >= 4 && new RegExp(`\\b${p}\\b`).test(lower));
  });

  // Top scorer
  if (/(top|highest|leading|best|most).*(scorer|run|batsman|batter)/.test(lower) || /who (scored|has) the most runs/.test(lower)) {
    const ts = snapshot.topScorer;
    if (!ts) return { answer: 'No batting data is available yet.', refused: true, factsUsed: [] };
    return {
      answer: `${ts.name} (${ts.team}) is the top scorer with ${ts.runs} run${ts.runs === 1 ? '' : 's'} off ${ts.balls} ball${ts.balls === 1 ? '' : 's'} (${ts.fours} fours, ${ts.sixes} sixes, SR ${ts.strikeRate}).`,
      refused: false,
      factsUsed: ['topScorer'],
    };
  }

  // Leading wicket-taker / best bowler
  if (/(top|most|leading|highest|best).*(wicket|bowler|bowling)/.test(lower) || /who took the most wickets/.test(lower)) {
    const tw = snapshot.topWicketTaker;
    if (!tw || tw.wickets === 0) {
      return {
        answer: 'No wickets have been taken by a bowler yet in the recorded match data.',
        refused: false,
        factsUsed: ['topWicketTaker'],
      };
    }
    return {
      answer: `${tw.name} (${tw.bowlingTeam}) leads the bowling with ${tw.wickets} wicket${tw.wickets === 1 ? '' : 's'} for ${tw.runs} runs in ${tw.overs} overs (economy ${tw.economy}).`,
      refused: false,
      factsUsed: ['topWicketTaker'],
    };
  }

  // Highest strike rate
  if (/strike rate/.test(lower)) {
    if (mentionedBatter) {
      return {
        answer: `${mentionedBatter.name} (${mentionedBatter.team}) has a strike rate of ${mentionedBatter.strikeRate} (${mentionedBatter.runs} runs off ${mentionedBatter.balls} balls).`,
        refused: false,
        factsUsed: ['batter_stats'],
      };
    }
    const sr = snapshot.highestStrikeRate;
    if (!sr) return { answer: 'No batter strike rate data is available yet.', refused: true, factsUsed: [] };
    return {
      answer: `${sr.name} (${sr.team}) has the highest strike rate at ${sr.strikeRate} with ${sr.runs} runs off ${sr.balls} balls.`,
      refused: false,
      factsUsed: ['highestStrikeRate'],
    };
  }

  // Best economy
  if (/economy/.test(lower)) {
    if (mentionedBowler) {
      return {
        answer: `${mentionedBowler.name} (${mentionedBowler.bowlingTeam}) has an economy rate of ${mentionedBowler.economy} (${mentionedBowler.wickets}/${mentionedBowler.runs} in ${mentionedBowler.overs} overs).`,
        refused: false,
        factsUsed: ['bowler_stats'],
      };
    }
    const be = snapshot.bestEconomy;
    if (!be) return { answer: 'No bowling economy data is available yet.', refused: true, factsUsed: [] };
    return {
      answer: `${be.name} (${be.bowlingTeam}) has the best economy rate at ${be.economy} (${be.wickets}/${be.runs} in ${be.overs} overs).`,
      refused: false,
      factsUsed: ['bestEconomy'],
    };
  }

  // Extras
  if (/extra|wide|no.?ball|bye/.test(lower)) {
    const active = snapshot.inningsSummaries[snapshot.activeInnings - 1];
    return {
      answer: `In innings ${active.innings} (${active.code}), there are ${active.extras.total} extras (${active.extras.wides} wides, ${active.extras.noballs} no-balls, ${active.extras.byes} byes, ${active.extras.legbyes} leg byes). Across the match so far: ${snapshot.totals.extras} total extras.`,
      refused: false,
      factsUsed: ['extras'],
    };
  }

  // Sixes / fours / boundaries
  if (/six|four|boundar/.test(lower)) {
    return {
      answer: `Across the recorded deliveries so far, there have been ${snapshot.totals.fours} four${snapshot.totals.fours === 1 ? '' : 's'} and ${snapshot.totals.sixes} six${snapshot.totals.sixes === 1 ? '' : 'es'} (${snapshot.totals.fours + snapshot.totals.sixes} total boundaries).`,
      refused: false,
      factsUsed: ['totals.fours', 'totals.sixes'],
    };
  }

  // Partnership
  if (/partnership/.test(lower)) {
    return {
      answer: `The current partnership is ${snapshot.partnership.runs} run${snapshot.partnership.runs === 1 ? '' : 's'} from ${snapshot.partnership.balls} legal ball${snapshot.partnership.balls === 1 ? '' : 's'}.`,
      refused: false,
      factsUsed: ['partnership'],
    };
  }

  // Target / chase
  if (/target|need|chase|required/.test(lower)) {
    if (snapshot.target === null) {
      return {
        answer: `The target has not been set yet — ${snapshot.teamACode} is still batting in innings 1 (${snapshot.score} in ${snapshot.overs} overs).`,
        refused: false,
        factsUsed: ['target'],
      };
    }
    if (snapshot.status === 'completed') {
      return {
        answer: `The target was ${snapshot.target}. Final result: ${snapshot.resultText}.`,
        refused: false,
        factsUsed: ['target', 'resultText'],
      };
    }
    return {
      answer: `${snapshot.teamBCode} need ${snapshot.runsNeeded} run${snapshot.runsNeeded === 1 ? '' : 's'} from ${snapshot.ballsRemaining} legal ball${snapshot.ballsRemaining === 1 ? '' : 's'} to reach the target of ${snapshot.target} (required rate ${snapshot.requiredRate}).`,
      refused: false,
      factsUsed: ['target', 'runsNeeded', 'ballsRemaining', 'requiredRate'],
    };
  }

  // Last ball
  if (/last ball|previous ball|latest ball|just happened/.test(lower) && snapshot.lastBall) {
    const lb = snapshot.lastBall;
    return {
      answer: `On ball ${lb.displayOver}, ${lb.bowler} bowled to ${lb.batter}: ${lb.commentary || `${lb.runs} run(s) (${lb.chip})`}`,
      refused: false,
      factsUsed: ['lastBall'],
    };
  }

  // Current batters / crease
  if (/batting|crease|striker|who is playing|who.*at the crease/.test(lower)) {
    const list = snapshot.currentBatters.map((b) => `${b.name} ${b.runs} (${b.balls})`).join(' and ');
    return {
      answer: list
        ? `At the crease for ${snapshot.inningsSummaries[snapshot.activeInnings - 1].code}: ${list}.`
        : 'No active batters are currently at the crease.',
      refused: false,
      factsUsed: ['currentBatters'],
    };
  }

  // Current bowler
  if (/who is bowling|current bowler|bowling now/.test(lower)) {
    const bw = snapshot.currentBowler;
    return bw
      ? {
          answer: `${bw.name} is the current bowler with figures of ${bw.wickets}/${bw.runs} in ${bw.overs} overs (economy ${bw.economy}).`,
          refused: false,
          factsUsed: ['currentBowler'],
        }
      : { answer: 'No bowling data is recorded yet.', refused: true, factsUsed: [] };
  }

  // Specific player stats (when name mentioned)
  if (mentionedBatter && (!mentionedBowler || /run|bat|score|out|four|six/.test(lower))) {
    return {
      answer: `${mentionedBatter.name} (${mentionedBatter.team}): ${mentionedBatter.runs} runs off ${mentionedBatter.balls} balls (${mentionedBatter.fours} fours, ${mentionedBatter.sixes} sixes, SR ${mentionedBatter.strikeRate}) — ${mentionedBatter.dismissal}.`,
      refused: false,
      factsUsed: ['batter_stats'],
    };
  }
  if (mentionedBowler) {
    return {
      answer: `${mentionedBowler.name} (${mentionedBowler.bowlingTeam}): ${mentionedBowler.wickets} wicket${mentionedBowler.wickets === 1 ? '' : 's'} for ${mentionedBowler.runs} runs in ${mentionedBowler.overs} overs (economy ${mentionedBowler.economy}).`,
      refused: false,
      factsUsed: ['bowler_stats'],
    };
  }

  // Current score / overs / run rate / status / summary
  if (/(score|overs|run rate|summary|status|update|how is|what happened|match)/.test(lower)) {
    const active = snapshot.inningsSummaries[snapshot.activeInnings - 1];
    let text = `${snapshot.title}: ${active.code} is ${active.runs}/${active.wickets} in ${active.overs} overs (RR ${active.runRate}).`;
    if (snapshot.target !== null && snapshot.status !== 'completed') {
      text += ` Target ${snapshot.target}; need ${snapshot.runsNeeded} off ${snapshot.ballsRemaining} balls.`;
    }
    if (snapshot.resultText) text += ` Result: ${snapshot.resultText}.`;
    if (snapshot.topScorer) {
      text += ` Top scorer: ${snapshot.topScorer.name} (${snapshot.topScorer.runs} off ${snapshot.topScorer.balls}).`;
    }
    return {
      answer: text,
      refused: false,
      factsUsed: ['scoreboard', 'topScorer'],
    };
  }

  // Fall of wickets / wickets count
  if (/wicket/.test(lower)) {
    const active = snapshot.inningsSummaries[snapshot.activeInnings - 1];
    if (active.fallOfWickets.length === 0) {
      return {
        answer: `No wickets have fallen in innings ${active.innings} (${active.code}) yet.`,
        refused: false,
        factsUsed: ['fallOfWickets'],
      };
    }
    const summary = active.fallOfWickets.map((f) => `${f.runs}/${f.wicket} (${f.batter}, ${f.overs})`).join(', ');
    return {
      answer: `Fall of wickets for ${active.code}: ${summary}.`,
      refused: false,
      factsUsed: ['fallOfWickets'],
    };
  }

  // Anything else not grounded in stored data → safe explicit refusal
  return {
    answer: `I can't answer that from the stored match data alone. I can only answer questions about recorded scores, overs, run rate, batters, bowlers, wickets, extras, boundaries, and partnerships for ${snapshot.title}.`,
    refused: true,
    factsUsed: ['unknown_intent_guard'],
  };
}

/**
 * Full "Ask the match" handler:
 * - Deterministic refusal gate first for out-of-scope questions.
 * - Optional Gemini answer grounded strictly in JSON snapshot + numeric grounding verifier.
 * - Automatic safe fallback to deterministic answer if LLM times out, fails, or invents any number.
 */
export async function askTheMatch(question, snapshot, config) {
  const det = answerMatchQuestionDeterministic(question, snapshot);
  // If deterministic scope guard refused an unanswerable question, do NOT call the LLM.
  if (det.refused && (det.factsUsed.includes('scope_guard') || det.factsUsed.includes('empty_match'))) {
    return { ...det, grounded: true, source: 'guardrail' };
  }

  if (!config?.geminiApiKey) {
    return { ...det, grounded: true, source: 'grounded-engine' };
  }

  // Compact context object without internal fields or duplicate scoreboard tree
  const context = {
    title: snapshot.title,
    status: snapshot.status,
    resultText: snapshot.resultText,
    score: snapshot.score,
    runs: snapshot.runs,
    wickets: snapshot.wickets,
    overs: snapshot.overs,
    runRate: snapshot.runRate,
    target: snapshot.target,
    runsNeeded: snapshot.runsNeeded,
    ballsRemaining: snapshot.ballsRemaining,
    requiredRate: snapshot.requiredRate,
    totals: snapshot.totals,
    topScorer: snapshot.topScorer,
    topWicketTaker: snapshot.topWicketTaker,
    highestStrikeRate: snapshot.highestStrikeRate,
    bestEconomy: snapshot.bestEconomy,
    allBatters: snapshot.allBatters,
    allBowlers: snapshot.allBowlers,
    currentBatters: snapshot.currentBatters,
    currentBowler: snapshot.currentBowler,
    partnership: snapshot.partnership,
    inningsSummaries: snapshot.inningsSummaries,
  };

  const allowed = collectAllowedNumbers(context);
  const llmAnswer = await callGemini({
    config,
    model: config.geminiQaModel || config.geminiModel,
    systemInstruction: [
      'You are Krikbuzz Live Match Analyst.',
      'Answer the user question ONLY using the JSON match data provided.',
      'CRITICAL RULES:',
      '1. Never invent, estimate, or extrapolate ANY number, player stat, weather detail, prediction, or historical fact.',
      '2. If the JSON data cannot answer the question, explicitly say you cannot answer it from the stored match data.',
      '3. Keep answers concise (1 to 3 sentences).',
    ].join('\n'),
    input: `Match data JSON:\n${JSON.stringify(context)}\n\nQuestion: ${question}`,
    timeoutMs: config.geminiTimeoutMs || 4500,
  });

  if (!llmAnswer) {
    return { ...det, grounded: true, source: 'grounded-engine' };
  }

  const verification = verifyNumericGrounding(llmAnswer, allowed);
  if (!verification.valid) {
    // Reject hallucinated number and fall back to verified deterministic answer!
    return {
      ...det,
      grounded: true,
      source: 'grounded-engine-hallucination-blocked',
      blockedNumbers: verification.ungrounded,
    };
  }

  const looksRefused = /can'?t answer|cannot answer|not available|no data|do not have/i.test(llmAnswer);
  return {
    answer: llmAnswer.trim(),
    refused: looksRefused,
    grounded: true,
    source: 'gemini-verified',
    factsUsed: ['gemini_json_snapshot'],
  };
}

/**
 * G2: Generates an AI innings summary with 3 grounded highlights when an innings ends.
 */
export async function generateInningsSummary(inningsState, match, config) {
  const topBatter = [...inningsState.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topBowler = [...inningsState.bowlers].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)[0] || null;
  const bestOver = [...inningsState.oversBreakdown].sort((a, b) => b.runs - a.runs)[0] || null;

  const deterministicHighlights = [
    topBatter
      ? `${topBatter.name} anchored the innings with ${topBatter.runs} runs off ${topBatter.balls} balls (${topBatter.fours}x4, ${topBatter.sixes}x6, SR ${topBatter.strikeRate}).`
      : `${inningsState.battingCode} posted ${inningsState.runs}/${inningsState.wickets} in ${inningsState.overs} overs.`,
    topBowler && topBowler.wickets > 0
      ? `${topBowler.name} led the attack with ${topBowler.wickets}/${topBowler.runs} in ${topBowler.overs} overs (economy ${topBowler.economy}).`
      : `Boundary tally: ${inningsState.fours} fours and ${inningsState.sixes} sixes with ${inningsState.extras.total} extras.`,
    bestOver
      ? `Momentum spike came in over ${bestOver.over}, producing ${bestOver.runs} runs${bestOver.wickets ? ` and ${bestOver.wickets} wicket(s)` : ''}.`
      : `Run rate finished at ${inningsState.runRate} per over.`,
  ];

  const fallback = {
    innings: inningsState.innings,
    team: inningsState.battingTeam,
    code: inningsState.battingCode,
    score: `${inningsState.runs}/${inningsState.wickets}`,
    overs: inningsState.overs,
    runRate: inningsState.runRate,
    headline: `${inningsState.battingCode} finish on ${inningsState.runs}/${inningsState.wickets} (${inningsState.overs} ov)`,
    highlights: deterministicHighlights.slice(0, 3),
    source: 'grounded-template',
  };

  if (!config?.geminiApiKey) return fallback;

  const facts = {
    match: match.title,
    innings: inningsState.innings,
    team: inningsState.battingCode,
    runs: inningsState.runs,
    wickets: inningsState.wickets,
    overs: inningsState.overs,
    runRate: inningsState.runRate,
    fours: inningsState.fours,
    sixes: inningsState.sixes,
    extras: inningsState.extras.total,
    topBatter,
    topBowler,
    bestOver: bestOver ? { over: bestOver.over, runs: bestOver.runs, wickets: bestOver.wickets } : null,
  };

  const allowed = collectAllowedNumbers(facts);
  const raw = await callGemini({
    config,
    model: config.geminiModel,
    systemInstruction:
      'Summarize this completed cricket innings with EXACTLY 3 concise highlight bullet points using ONLY numbers from the JSON. Reply ONLY with valid JSON: {"headline":"...","highlights":["...","...","..."]}.',
    input: JSON.stringify(facts),
    timeoutMs: config.geminiTimeoutMs || 4500,
  });

  if (!raw) return fallback;
  try {
    const parsed = JSON.parse(raw.replace(/```json|```/g, '').trim());
    if (!Array.isArray(parsed.highlights) || parsed.highlights.length !== 3) return fallback;
    const allText = `${parsed.headline || ''} ${parsed.highlights.join(' ')}`;
    if (!verifyNumericGrounding(allText, allowed).valid) return fallback;
    return {
      ...fallback,
      headline: String(parsed.headline || fallback.headline),
      highlights: parsed.highlights.map((h) => String(h).trim()),
      source: 'gemini-verified',
    };
  } catch {
    return fallback;
  }
}
