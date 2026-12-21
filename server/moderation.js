/**
 * Two-stage chat moderation:
 * 1. Fast deterministic filter (profanity, slurs, harassment, threats, doxxing, leetspeak obfuscation).
 * 2. Optional Gemini API moderation (v1/interactions) for nuanced abuse/hate/Hinglish harassment.
 */

const HARD_PATTERNS = [
  { regex: /\b(kill\s+yourself|kys|go\s+die|murder\s+you|i\s+will\s+kill|shoot\s+you|rape\s+you)\b/i, reason: 'Violent threat or self-harm language detected.' },
  { regex: /\b(idiot|moron|stupid\s+bitch|fucking\s+idiot|bastard|asshole|motherfucker|bitch|cunt|slut|whore|dickhead|piece\s+of\s+shit|scumbag|retard|retarded|faggot|nigger|chutiya|madarchod|behenchod|bhenchod|bhosdike|harami|randi|gandu|kamina|mc\s+bc|bc\s+mc)\b/i, reason: 'Abusive language or profanity detected.' },
  { regex: /\b(hate\s+all\s+\w+|terrorist\s+scum|go\s+back\s+to\s+your\s+country)\b/i, reason: 'Hate speech or harassment detected.' },
  { regex: /\b(fuck\s+you|fuck\s+off|shut\s+the\s+fuck\s+up|stfu|eat\s+shit)\b/i, reason: 'Abusive language directed at others.' },
  { regex: /\b(scam\s+link|free\s+crypto|whatsapp\s+\+?\d{8,}|telegram\s+@\w+)\b/i, reason: 'Spam or suspicious promotional link detected.' },
];

const LEET_MAP = {
  '0': 'o',
  '1': 'i',
  '3': 'e',
  '4': 'a',
  '5': 's',
  '7': 't',
  '@': 'a',
  '$': 's',
  '!': 'i',
  '*': '',
};

function normalizeForCheck(text) {
  const lowered = text.toLowerCase();
  const deLeeted = lowered.replace(/[013457@$!*]/g, (ch) => LEET_MAP[ch] ?? ch);
  // Collapse spaced-out obfuscations like "f u c k" or "b.i.t.c.h"
  const dePunct = deLeeted.replace(/[._\-~`]+/g, '');
  const collapsed = dePunct.replace(/\b([a-z])\s+(?=[a-z]\b)/g, '$1');
  return `${lowered} ${deLeeted} ${collapsed}`;
}

export function deterministicModeration(text) {
  const normalized = normalizeForCheck(text);
  for (const rule of HARD_PATTERNS) {
    if (rule.regex.test(normalized)) {
      return {
        flagged: true,
        reason: rule.reason,
        source: 'rules',
      };
    }
  }
  // Excessive shouting / spam repetition check
  if (/(.)\1{9,}/i.test(text)) {
    return {
      flagged: true,
      reason: 'Message flagged as repetitive spam.',
      source: 'rules',
    };
  }
  return { flagged: false, reason: null, source: 'rules' };
}

/**
 * Extract trailing model_output text from Gemini v1/interactions response.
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

export async function moderateMessage(text, config = {}) {
  const fastResult = deterministicModeration(text);
  if (fastResult.flagged) return fastResult;

  if (!config.geminiApiKey) {
    return fastResult;
  }

  // Stage 2: optional Gemini moderation for nuanced abuse/harassment/hate
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(config.geminiTimeoutMs || 3500, 3500));
    const res = await fetch('https://generativelanguage.googleapis.com/v1/interactions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': config.geminiApiKey,
      },
      body: JSON.stringify({
        model: config.geminiModel || 'gemini-3.5-flash-lite',
        store: false,
        system_instruction:
          'You are a strict live-sports chat moderator. Allow enthusiastic banter, cheering, cricket criticism, and Hinglish excitement. Block hate speech, slurs, profanity, harassment, violent threats, sexual harassment, doxxing, or spam. Reply ONLY with compact JSON: {"flagged":true|false,"reason":"short reason"}.',
        input: `Chat message: ${JSON.stringify(text)}`,
      }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return { flagged: false, reason: null, source: 'rules-fallback' };
    const data = await res.json();
    const raw = extractInteractionText(data).replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(raw);
    if (parsed && parsed.flagged === true) {
      return {
        flagged: true,
        reason: String(parsed.reason || 'Message flagged as abusive by AI moderator.'),
        source: 'gemini',
      };
    }
    return { flagged: false, reason: null, source: 'gemini' };
  } catch {
    return { flagged: false, reason: null, source: 'rules-fallback' };
  }
}
