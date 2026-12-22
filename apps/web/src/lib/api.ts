'use client';

import type {
  ChatMessage,
  ChatReport,
  Delivery,
  LeaderboardEntry,
  MatchDetail,
  MatchSummary,
  PredictionBucket,
  PredictionRecord,
  UserPublic,
} from '@krikbuzz/shared';

export interface LiveTeamInfo {
  name: string;
  shortName: string;
  img: string | null;
}

export interface LiveInningScore {
  runs: number;
  wickets: number;
  overs: number;
  inning: string;
  runRate: number;
}

export interface LiveWorldMatch {
  id: string;
  name: string;
  seriesName: string;
  matchType: 'T20' | 'ODI' | 'TEST';
  state: 'live' | 'upcoming' | 'recent';
  status: string;
  venue: string;
  date: string;
  dateTimeGMT: string | null;
  teams: LiveTeamInfo[];
  score: LiveInningScore[];
  seriesId: string | null;
  bbbEnabled: boolean;
  hasSquad: boolean;
  matchStarted: boolean;
  matchEnded: boolean;
  tossWinner: string | null;
  tossChoice: string | null;
  matchWinner: string | null;
}

export interface LiveFeedMeta {
  configured: boolean;
  provider: 'cricapi' | 'none';
  lastSyncedAt: string | null;
  nextAutoRefreshSec: number | null;
  hitsToday: number | null;
  hitsLimit: number | null;
  totalMatchesAvailable: number;
  error: string | null;
  stale: boolean;
}

export interface LiveScoreEvent {
  id: string;
  matchId: string;
  at: string;
  inning: string;
  runs: number;
  wickets: number;
  overs: number;
  runRate: number;
  deltaRuns: number;
  deltaWickets: number;
  summary: string;
}

export interface LiveFeedResponse {
  matches: LiveWorldMatch[];
  series: string[];
  counts: { all: number; live: number; upcoming: number; recent: number };
  meta: LiveFeedMeta;
}

export interface ScorecardSummaryInning {
  inning: string;
  runs: number;
  wickets: number;
  overs: number;
  legalBalls: number;
  maxOvers: number | null;
  progressPct: number | null;
  runRate: number;
  wicketsLeft: number;
}

export interface ScorecardSquad {
  slug: string;
  name: string;
  shortName: string;
  color: string;
  captain: string;
  captainNote?: string;
  updatedAt: string;
  players: SquadPlayer[];
}

export interface LiveScorecardResponse {
  matchId: string;
  available: boolean;
  message: string | null;
  innings: Array<{
    inning: string;
    batting: Array<{
      name: string;
      dismissal: string;
      runs: number;
      balls: number;
      fours: number;
      sixes: number;
      strikeRate: number;
    }>;
    bowling: Array<{
      name: string;
      overs: number;
      maidens: number;
      runs: number;
      wickets: number;
      noBalls: number;
      wides: number;
      economy: number;
    }>;
    extras: { r: number; b: number; lb: number; w: number; nb: number; p: number };
    totals: { r: number; w: number; o: number; rr?: number } | null;
    yetToBat?: string[];
    teamSlug?: string | null;
  }>;
  summary?: ScorecardSummaryInning[];
  squads?: ScorecardSquad[];
  tossWinner: string | null;
  tossChoice: string | null;
  matchWinner: string | null;
  cachedAt: string | null;
  hitsToday: number | null;
  hitsLimit: number | null;
}

export interface SquadPlayer {
  name: string;
  role: 'Batter' | 'All-Rounder' | 'Wicket-Keeper' | 'Bowler';
  battingStyle: string;
  bowlingStyle: string;
  tag?: 'C' | 'VC' | 'WK' | 'C/WK';
  jerseyNumber?: number;
}

export interface TeamSummary {
  slug: string;
  name: string;
  shortName: string;
  category: 'international' | 'women' | 'franchise';
  color: string;
  homeGround: string;
  captain: string;
  captainNote?: string | null;
  updatedAt?: string;
  playerCount: number;
  matchedPlayers: string[];
}

export interface TeamDetail {
  slug: string;
  name: string;
  shortName: string;
  category: 'international' | 'women' | 'franchise';
  color: string;
  homeGround: string;
  captain: string;
  captainNote?: string;
  updatedAt?: string;
  players: SquadPlayer[];
}

export interface ExternalMatchSnapshot {
  id: string;
  title: string;
  competition: string;
  venue: string;
  format: 'T20' | 'ODI' | 'TEST';
  status: string;
  score: Array<{ r: number; w: number; o: number; inning: string }>;
  teams: string[];
}

export interface AskResponse {
  answer: string;
  grounded: boolean;
  refused: boolean;
  source: 'tool-grounded' | 'gemini' | 'refusal-gate';
  factsUsed?: string[];
}

const TOKEN_KEY = 'krikbuzz_access_token';
const USER_KEY = 'krikbuzz_user';

export function getApiBase(): string {
  if (process.env.NEXT_PUBLIC_API_URL) {
    return process.env.NEXT_PUBLIC_API_URL.replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    if (window.location.port === '3000') {
      return `${window.location.protocol}//${window.location.hostname}:3001`;
    }
    return window.location.origin;
  }
  return 'http://127.0.0.1:3001';
}

export function getWsBase(): string {
  if (process.env.NEXT_PUBLIC_WS_URL) {
    return process.env.NEXT_PUBLIC_WS_URL.replace(/\/+$/, '');
  }
  const apiBase = getApiBase();
  return apiBase.replace(/^http/i, 'ws');
}

export function loadStoredAuth(): { token: string | null; user: UserPublic | null } {
  if (typeof window === 'undefined') return { token: null, user: null };
  try {
    const token = window.localStorage.getItem(TOKEN_KEY);
    const rawUser = window.localStorage.getItem(USER_KEY);
    return {
      token,
      user: rawUser ? (JSON.parse(rawUser) as UserPublic) : null,
    };
  } catch {
    return { token: null, user: null };
  }
}

export function saveStoredAuth(token: string | null, user: UserPublic | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token && user) {
      window.localStorage.setItem(TOKEN_KEY, token);
      window.localStorage.setItem(USER_KEY, JSON.stringify(user));
    } else {
      window.localStorage.removeItem(TOKEN_KEY);
      window.localStorage.removeItem(USER_KEY);
    }
    window.dispatchEvent(new Event('krikbuzz-auth-changed'));
  } catch {
    // ignore storage errors in private browsing
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null,
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(`${getApiBase()}${path}`, {
    ...options,
    headers,
    credentials: 'include',
    cache: 'no-store',
  });

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const errBody = (await res.json()) as { message?: string | string[] };
      if (Array.isArray(errBody.message)) message = errBody.message.join(', ');
      else if (errBody.message) message = errBody.message;
    } catch {
      // keep default error message
    }
    const err = new Error(message) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }

  return (await res.json()) as T;
}

export const api = {
  listTeams: (category?: string, q?: string) => {
    const params = new URLSearchParams();
    if (category && category !== 'all') params.set('category', category);
    if (q) params.set('q', q);
    const qs = params.toString();
    return apiFetch<{
      teams: TeamSummary[];
      counts: { all: number; international: number; women: number; franchise: number };
    }>(`/api/teams${qs ? `?${qs}` : ''}`);
  },

  getTeam: (slug: string) =>
    apiFetch<{ team: TeamDetail }>(`/api/teams/${encodeURIComponent(slug)}`),

  getLiveFeed: () => apiFetch<LiveFeedResponse>('/api/live/matches'),

  refreshLiveFeed: () => apiFetch<LiveFeedResponse>('/api/live/refresh', { method: 'POST' }),

  getLiveMatch: (id: string) =>
    apiFetch<{ match: LiveWorldMatch; meta: LiveFeedMeta }>(
      `/api/live/matches/${encodeURIComponent(id)}`,
    ),

  getLiveScorecard: (id: string, force = false) =>
    apiFetch<LiveScorecardResponse>(
      `/api/live/matches/${encodeURIComponent(id)}/scorecard${force ? '?force=true' : ''}`,
    ),

  getLiveTimeline: (id: string) =>
    apiFetch<{ matchId: string; events: LiveScoreEvent[] }>(
      `/api/live/matches/${encodeURIComponent(id)}/timeline`,
    ),

  listMatches: () =>
    apiFetch<{ matches: MatchSummary[]; externalLive: ExternalMatchSnapshot[] }>('/api/matches'),

  getMatch: (id: string) => apiFetch<MatchDetail>(`/api/matches/${encodeURIComponent(id)}`),

  getBallsSince: (id: string, since: number) =>
    apiFetch<{ balls: Delivery[] }>(`/api/matches/${encodeURIComponent(id)}/balls?since=${since}`),

  signup: (email: string, password: string, name: string) =>
    apiFetch<{ token: string; user: UserPublic }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify({ email, password, name }),
    }),

  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: UserPublic }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  refresh: () => apiFetch<{ token: string; user: UserPublic }>('/api/auth/refresh', { method: 'POST' }),

  forgotPassword: (email: string) =>
    apiFetch<{ ok: boolean; message: string; devResetToken?: string }>('/api/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  resetPassword: (token: string, password: string) =>
    apiFetch<{ ok: boolean }>('/api/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ token, password }),
    }),

  deleteAccount: (token: string) =>
    apiFetch<{ ok: boolean }>('/api/auth/me', { method: 'DELETE' }, token),

  submitPrediction: (
    matchId: string,
    token: string,
    payload: { innings: 1 | 2; over: number; bucket: PredictionBucket },
  ) =>
    apiFetch<{ prediction: PredictionRecord }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      { method: 'POST', body: JSON.stringify(payload) },
      token,
    ),

  getMyPredictions: (matchId: string, token: string) =>
    apiFetch<{ predictions: PredictionRecord[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {},
      token,
    ),

  getLeaderboard: (matchId: string) =>
    apiFetch<{ entries: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    ),

  getChat: (matchId: string, token?: string | null) =>
    apiFetch<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {},
      token,
    ),

  postChat: (matchId: string, token: string, text: string) =>
    apiFetch<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      { method: 'POST', body: JSON.stringify({ text }) },
      token,
    ),

  reportChat: (messageId: string, token: string, reason: string) =>
    apiFetch<{ report: ChatReport }>(
      `/api/chat/${encodeURIComponent(messageId)}/report`,
      { method: 'POST', body: JSON.stringify({ reason }) },
      token,
    ),

  blockUser: (userId: string, token: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/users/${encodeURIComponent(userId)}/block`,
      { method: 'POST' },
      token,
    ),

  adminMuteUser: (userId: string, token: string, minutes = 60) =>
    apiFetch<{ mutedUntil: string }>(
      `/api/admin/users/${encodeURIComponent(userId)}/mute`,
      { method: 'POST', body: JSON.stringify({ minutes }) },
      token,
    ),

  adminDeleteMessage: (messageId: string, token: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/admin/chat/${encodeURIComponent(messageId)}`,
      { method: 'DELETE' },
      token,
    ),

  adminSimulate: (
    matchId: string,
    token: string,
    body: { count?: number; runs?: number; extra?: string; wicket?: boolean; wicketType?: string },
  ) =>
    apiFetch<{ balls: Delivery[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/simulate`,
      { method: 'POST', body: JSON.stringify(body) },
      token,
    ),

  askMatch: (matchId: string, question: string) =>
    apiFetch<AskResponse>(`/api/matches/${encodeURIComponent(matchId)}/ask`, {
      method: 'POST',
      body: JSON.stringify({ question }),
    }),
};

export function saveMatchSnapshot(detail: MatchDetail): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`krikbuzz_snapshot_${detail.match.id}`, JSON.stringify(detail));
  } catch {
    // ignore quota errors
  }
}

export function loadMatchSnapshot(matchId: string): MatchDetail | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(`krikbuzz_snapshot_${matchId}`);
    return raw ? (JSON.parse(raw) as MatchDetail) : null;
  } catch {
    return null;
  }
}
