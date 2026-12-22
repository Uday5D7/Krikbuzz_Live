export type MatchFormat = 'T20' | 'ODI' | 'TEST';
export type MatchStatus = 'live' | 'innings_break' | 'completed' | 'upcoming';
export type FeedSource = 'simulator' | 'licensed_feed';
export type ExtraType = 'none' | 'wide' | 'noball' | 'bye' | 'legbye';
export type WicketType = 'none' | 'bowled' | 'caught' | 'lbw' | 'runout' | 'stumped';
export type PredictionBucket = '0-5' | '6-10' | '11+';
export type PredictionOutcome = 'pending' | 'exact' | 'near' | 'miss';
export type UserRole = 'fan' | 'admin';

export interface TeamInfo {
  name: string;
  shortName: string;
  color: string;
}

export interface MatchMetadata {
  id: string;
  title: string;
  competition: string;
  venue: string;
  format: MatchFormat;
  oversPerInnings: number;
  teamA: TeamInfo;
  teamB: TeamInfo;
  toss: string;
  status: MatchStatus;
  source: FeedSource;
  currentCycleId: string;
  cycleNumber: number;
  lastSeq: number;
}

export interface Delivery {
  seq: number;
  matchId: string;
  cycleId: string;
  innings: 1 | 2;
  over: number;
  ballInOver: number;
  displayOver: string;
  batter: string;
  nonStriker: string;
  bowler: string;
  runs: number;
  extra: ExtraType;
  extraRuns: number;
  totalRuns: number;
  legal: boolean;
  wicket: boolean;
  wicketType: WicketType;
  playerOut: string | null;
  commentary: string;
  commentarySource: 'template' | 'gemini' | 'feed';
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  out: boolean;
  dismissal: string;
  onStrike: boolean;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  maidens: number;
  runsConceded: number;
  wickets: number;
  economy: number;
  wides: number;
  noBalls: number;
}

export interface ExtrasBreakdown {
  wides: number;
  noBalls: number;
  byes: number;
  legByes: number;
  total: number;
}

export interface FallOfWicket {
  wicketNumber: number;
  score: number;
  overs: string;
  playerOut: string;
  bowler: string;
  dismissal: string;
}

export interface Partnership {
  batterA: string;
  batterB: string;
  runs: number;
  balls: number;
}

export interface InningsScoreboard {
  innings: 1 | 2;
  battingTeam: TeamInfo;
  bowlingTeam: TeamInfo;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  extras: ExtrasBreakdown;
  batters: BatterStats[];
  bowlers: BowlerStats[];
  fallOfWickets: FallOfWicket[];
  currentPartnership: Partnership | null;
  currentOverBalls: string[];
  recentBalls: Delivery[];
}

export interface Scoreboard {
  matchId: string;
  cycleId: string;
  lastSeq: number;
  currentInnings: 1 | 2;
  status: MatchStatus;
  target: number | null;
  requiredRuns: number | null;
  ballsRemaining: number | null;
  requiredRunRate: number | null;
  statusText: string;
  activeStriker: BatterStats | null;
  activeNonStriker: BatterStats | null;
  activeBowler: BowlerStats | null;
  innings: InningsScoreboard[];
}

export interface InningsSummary {
  innings: 1 | 2;
  headline: string;
  highlights: string[];
  source: 'template' | 'gemini';
  createdAt: string;
}

export interface MatchSummary {
  match: MatchMetadata;
  scoreboard: Scoreboard;
}

export interface MatchDetail extends MatchSummary {
  summaries: InningsSummary[];
  recentBalls: Delivery[];
}

export interface UserPublic {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  mutedUntil: string | null;
  createdAt: string;
}

export interface PredictionRecord {
  id: string;
  matchId: string;
  cycleId: string;
  userId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  actualRuns: number | null;
  actualBucket: PredictionBucket | null;
  points: number | null;
  outcome: PredictionOutcome;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  points: number;
  exact: number;
  near: number;
  misses: number;
  total: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  userRole: UserRole;
  text: string;
  createdAt: string;
}

export interface ChatReport {
  id: string;
  messageId: string;
  messageText: string;
  messageUserId: string;
  messageUserName: string;
  reporterId: string;
  reason: string;
  status: 'open' | 'reviewed' | 'dismissed' | 'actioned';
  createdAt: string;
}

export type WsServerMessage =
  | { type: 'ball'; seq: number; data: Delivery; scoreboard: Scoreboard }
  | { type: 'commentary'; seq: number; matchId: string; commentary: string; source: 'template' | 'gemini' | 'feed' }
  | { type: 'sync_complete'; matchId: string; lastSeq: number; replayedCount: number }
  | { type: 'leaderboard'; matchId: string; entries: LeaderboardEntry[] }
  | { type: 'chat'; matchId: string; message: ChatMessage }
  | { type: 'chat_deleted'; matchId: string; messageId: string }
  | { type: 'summary'; matchId: string; summary: InningsSummary }
  | { type: 'cycle_reset'; matchId: string; cycleId: string; cycleNumber: number; lastSeq: number }
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string };
