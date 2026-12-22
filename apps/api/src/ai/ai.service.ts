import { Inject, Injectable } from '@nestjs/common';
import { computeScoreboard, type Delivery, type InningsSummary, type MatchMetadata } from '@krikbuzz/shared';
import { config } from '../config.js';
import { StoreService } from '../db/store.js';

export interface AskResult {
  answer: string;
  grounded: boolean;
  refused: boolean;
  source: 'tool-grounded' | 'gemini' | 'refusal-gate';
  factsUsed?: string[];
}

const OFF_TOPIC_PATTERN =
  /\b(weather|rain tomorrow|forecast|stock|crypto|bitcoin|election|president|movie|recipe|code|python|javascript|salary|girlfriend|wife|age of|birthday|career|ipl 20\d\d|who will win|predict the winner|bet|odds|gambl)/i;

@Injectable()
export class AiService {
  constructor(@Inject(StoreService) private readonly store: StoreService) {}

  getMode(): 'gemini' | 'deterministic' {
    return config.geminiApiKey ? 'gemini' : 'deterministic';
  }

  private withinDailyBudget(): boolean {
    if (config.aiDailyBudgetUsd <= 0) return false;
    const today = new Date().toISOString().slice(0, 10);
    const spentMicro = this.store.getDailyAiSpendMicrousd(today);
    return spentMicro < config.aiDailyBudgetUsd * 1_000_000;
  }

  async enhanceCommentaryAsync(ball: Delivery, match: MatchMetadata): Promise<{
    commentary: string;
    source: 'template' | 'gemini';
  } | null> {
    if (!config.geminiApiKey || !this.withinDailyBudget()) return null;

    const prompt = [
      'Write exactly ONE crisp, broadcast-style cricket commentary line (max 20 words) strictly from this ball JSON.',
      'No hashtags, no emojis. Do NOT invent any numbers, fielders, speeds, or events not in the JSON.',
      JSON.stringify({
        match: match.title,
        over: ball.displayOver,
        batter: ball.batter,
        bowler: ball.bowler,
        runs: ball.runs,
        extra: ball.extra,
        extraRuns: ball.extraRuns,
        wicket: ball.wicket,
        wicketType: ball.wicketType,
      }),
    ].join('\n');

    const text = await this.callGemini(prompt, 'commentary');
    if (!text) return null;
    const oneLine = text.split(/\r?\n/)[0]?.replace(/\s+/g, ' ').trim().slice(0, 200) ?? '';
    if (!oneLine) return null;
    // Reject hallucinated numbers not present in delivery fields
    const allowedNumbers = new Set(
      [ball.runs, ball.extraRuns, ball.totalRuns, ball.over, ball.ballInOver, ball.innings]
        .map(String)
        .concat(ball.displayOver.split('.')),
    );
    const nums = oneLine.match(/\d+/g) ?? [];
    if (nums.some((n) => !allowedNumbers.has(n))) return null;
    const formatted = oneLine.startsWith(ball.displayOver)
      ? oneLine
      : `${ball.displayOver}: ${oneLine}`;
    return { commentary: formatted, source: 'gemini' };
  }

  buildInningsSummary(
    match: MatchMetadata,
    balls: readonly Delivery[],
    innings: 1 | 2,
  ): InningsSummary {
    const board = computeScoreboard(match, balls);
    const inn = board.innings.find((i) => i.innings === innings);
    if (!inn) {
      return {
        innings,
        headline: `Innings ${innings} complete`,
        highlights: ['No deliveries recorded yet.', 'Play continues shortly.', 'Follow live ball updates.'],
        source: 'template',
        createdAt: new Date().toISOString(),
      };
    }

    const topBatter = [...inn.batters].sort((a, b) => b.runs - a.runs)[0];
    const topBowler = [...inn.bowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0];
    const boundaries = inn.batters.reduce((sum, b) => sum + b.fours + b.sixes, 0);

    const headline = `${inn.battingTeam.name} posted ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate.toFixed(2)})`;
    const highlights = [
      topBatter
        ? `Top scorer: ${topBatter.name} with ${topBatter.runs} off ${topBatter.balls} balls (SR ${topBatter.strikeRate.toFixed(1)}).`
        : `Total runs scored: ${inn.runs} with ${inn.wickets} wickets lost.`,
      topBowler
        ? `Pick of the bowlers: ${topBowler.name} finished with ${topBowler.wickets}/${topBowler.runsConceded} in ${topBowler.overs} overs.`
        : `Bowling team conceded ${inn.extras.total} extras.`,
      `Boundaries hit: ${boundaries} total (extras: ${inn.extras.total} — ${inn.extras.wides}wd, ${inn.extras.noBalls}nb, ${inn.extras.byes}b, ${inn.extras.legByes}lb).`,
    ];

    return this.store.saveInningsSummary({
      matchId: match.id,
      cycleId: match.currentCycleId,
      innings,
      headline,
      highlights,
      source: 'template',
    });
  }

  async askMatch(match: MatchMetadata, rawQuestion: string): Promise<AskResult> {
    const question = rawQuestion.trim();
    if (!question) {
      return {
        answer: 'Ask me about the current score, top batters, wickets, extras, run rate, or last ball.',
        grounded: true,
        refused: true,
        source: 'refusal-gate',
      };
    }

    if (OFF_TOPIC_PATTERN.test(question)) {
      return {
        answer:
          'I can only answer questions strictly grounded in live facts from this match (score, batters, bowlers, wickets, extras, boundaries, or recent overs).',
        grounded: true,
        refused: true,
        source: 'refusal-gate',
      };
    }

    const balls = this.store.getBallsForCycle(match.id, match.currentCycleId);
    const board = computeScoreboard(match, balls);
    const activeInn = board.innings[board.innings.length - 1]!;
    const q = question.toLowerCase();

    // Predefined read-only fact extractors (mirroring the PG read-only query catalog)
    const facts: string[] = [];
    let answer = '';

    const allBatters = board.innings.flatMap((i) => i.batters);
    const allBowlers = board.innings.flatMap((i) => i.bowlers);

    // Specific batter lookup
    const namedBatter = allBatters.find((b) =>
      b.name
        .toLowerCase()
        .split(' ')
        .some((part) => part.length > 3 && q.includes(part)),
    );

    // Specific bowler lookup
    const namedBowler = allBowlers.find((b) =>
      b.name
        .toLowerCase()
        .split(' ')
        .some((part) => part.length > 3 && q.includes(part)),
    );

    if (/wicket|fall of|fow|bowler|bowling/.test(q) && !/top scorer|run/.test(q)) {
      const topBowlers = [...activeInn.bowlers]
        .sort((a, b) => b.wickets - a.wickets || a.economy - b.economy)
        .slice(0, 3);
      if (namedBowler && /figure|stat|how many|econom|overs/.test(q)) {
        facts.push(`${namedBowler.name}: ${namedBowler.wickets}/${namedBowler.runsConceded} (${namedBowler.overs} ov, econ ${namedBowler.economy})`);
        answer = `${namedBowler.name} has figures of ${namedBowler.wickets}/${namedBowler.runsConceded} in ${namedBowler.overs} overs (economy ${namedBowler.economy}).`;
      } else if (activeInn.fallOfWickets.length === 0) {
        answer = `No wickets have fallen yet in the current innings (${activeInn.battingTeam.name} ${activeInn.runs}/0 in ${activeInn.overs} overs).`;
      } else {
        const fow = activeInn.fallOfWickets.map((f) => `${f.wicketNumber}-${f.score} (${f.playerOut}, ${f.overs})`).join(', ');
        const bowlersText = topBowlers.map((b) => `${b.name} ${b.wickets}/${b.runsConceded} (${b.overs})`).join(', ');
        facts.push(`Wickets: ${activeInn.wickets}`, `Bowling: ${bowlersText}`);
        answer = `Bowling figures: ${bowlersText}. Fall of wickets: ${fow}.`;
      }
    } else if (/extra|wide|no.?ball|bye/.test(q)) {
      const e = activeInn.extras;
      facts.push(`Extras: ${e.total} (wd ${e.wides}, nb ${e.noBalls}, b ${e.byes}, lb ${e.legByes})`);
      answer = `${activeInn.bowlingTeam.name} have conceded ${e.total} extras in this innings: ${e.wides} wides, ${e.noBalls} no-balls, ${e.byes} byes, and ${e.legByes} leg-byes.`;
    } else if (/four|six|boundar/.test(q)) {
      const fours = activeInn.batters.reduce((s, b) => s + b.fours, 0);
      const sixes = activeInn.batters.reduce((s, b) => s + b.sixes, 0);
      facts.push(`Fours: ${fours}`, `Sixes: ${sixes}`);
      answer = `${activeInn.battingTeam.name} have hit ${fours} fours and ${sixes} sixes (${fours + sixes} total boundaries) in this innings.`;
    } else if (/partner/.test(q)) {
      const p = activeInn.currentPartnership;
      answer = p
        ? `The current partnership between ${p.batterA} and ${p.batterB} is worth ${p.runs} runs off ${p.balls} balls.`
        : 'A new batter has just come to the crease after the last wicket.';
    } else if (/last ball|latest|recent/.test(q)) {
      const last = balls.at(-1);
      answer = last ? `Last ball: ${last.commentary}` : 'No balls have been bowled yet in this cycle.';
    } else if (/top|highest|best|scorer|lead/.test(q)) {
      const top = [...activeInn.batters].sort((a, b) => b.runs - a.runs || a.balls - b.balls).slice(0, 3);
      if (top.length === 0) {
        answer = 'No batting stats are available yet in this innings.';
      } else {
        const list = top.map((b) => `${b.name} ${b.runs} (${b.balls}b, SR ${b.strikeRate})`).join('; ');
        facts.push(list);
        answer = `Top scorers for ${activeInn.battingTeam.name}: ${list}.`;
      }
    } else if (namedBatter) {
      facts.push(`${namedBatter.name}: ${namedBatter.runs} (${namedBatter.balls}b, ${namedBatter.fours}x4, ${namedBatter.sixes}x6, SR ${namedBatter.strikeRate})`);
      answer = `${namedBatter.name} is ${namedBatter.out ? `out (${namedBatter.dismissal})` : 'not out'} on ${namedBatter.runs} runs off ${namedBatter.balls} balls (${namedBatter.fours} fours, ${namedBatter.sixes} sixes, SR ${namedBatter.strikeRate}).`;
    } else if (/target|need|chase|require|rrr/.test(q)) {
      if (board.target === null) {
        answer = `We are still in the 1st innings: ${activeInn.battingTeam.name} are ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (RR ${activeInn.runRate}).`;
      } else {
        answer = `Target is ${board.target}. ${board.statusText}${board.requiredRunRate ? ` (RRR ${board.requiredRunRate})` : ''}.`;
      }
    } else if (/score|rate|over|status|who is batting|who's winning|summary/.test(q)) {
      const striker = board.activeStriker
        ? `${board.activeStriker.name} ${board.activeStriker.runs}* (${board.activeStriker.balls})`
        : 'none';
      const nonStriker = board.activeNonStriker
        ? `${board.activeNonStriker.name} ${board.activeNonStriker.runs}* (${board.activeNonStriker.balls})`
        : 'none';
      answer = `${activeInn.battingTeam.name} are ${activeInn.runs}/${activeInn.wickets} in ${activeInn.overs} overs (RR ${activeInn.runRate}). At the crease: ${striker} and ${nonStriker}. ${board.statusText}.`;
    } else {
      return {
        answer:
          'I could not map that to a live match stat. Try asking about the score, top scorers, wickets, bowler figures, extras, boundaries, partnership, target, or last ball.',
        grounded: true,
        refused: true,
        source: 'refusal-gate',
      };
    }

    return {
      answer,
      grounded: true,
      refused: false,
      source: 'tool-grounded',
      factsUsed: facts,
    };
  }

  private async callGemini(prompt: string, feature: string): Promise<string | null> {
    if (!config.geminiApiKey) return null;
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(config.geminiModel)}:generateContent?key=${encodeURIComponent(config.geminiApiKey)}`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.3, maxOutputTokens: 120 },
        }),
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const inputTokens = data.usageMetadata?.promptTokenCount ?? 150;
      const outputTokens = data.usageMetadata?.candidatesTokenCount ?? 40;
      const estMicrousd = Math.ceil(inputTokens * 0.1 + outputTokens * 0.4);
      this.store.recordAiUsage({
        feature,
        provider: 'gemini',
        model: config.geminiModel,
        inputTokens,
        outputTokens,
        estimatedCostMicrousd: estMicrousd,
      });
      return data.candidates?.[0]?.content?.parts?.[0]?.text ?? null;
    } catch {
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }
}
