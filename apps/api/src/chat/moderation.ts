const BLOCKED_TERMS = [
  'fuck',
  'shit',
  'bitch',
  'bastard',
  'asshole',
  'idiot',
  'moron',
  'loser',
  'kill yourself',
  'kys',
  'scam link',
  'free crypto',
  'madarchod',
  'bhenchod',
  'chutiya',
  'harami',
  'slur',
];

function normalizeForModeration(input: string): string {
  return input
    .toLowerCase()
    .replace(/0/g, 'o')
    .replace(/1/g, 'i')
    .replace(/3/g, 'e')
    .replace(/4/g, 'a')
    .replace(/5/g, 's')
    .replace(/@/g, 'a')
    .replace(/\$/g, 's')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function moderateChatMessage(text: string): { allowed: boolean; reason?: string } {
  const normalized = normalizeForModeration(text);
  for (const term of BLOCKED_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(^|\\s)${escaped}(\\s|$)`, 'i');
    if (regex.test(normalized)) {
      return { allowed: false, reason: 'Message violates community guidelines (abusive language).' };
    }
  }
  if (/(https?:\/\/|bit\.ly|t\.me\/)/i.test(text)) {
    return { allowed: false, reason: 'External links are not allowed in live fan chat.' };
  }
  if (/(.)\1{9,}/.test(text)) {
    return { allowed: false, reason: 'Please avoid spamming repeated characters.' };
  }
  return { allowed: true };
}
