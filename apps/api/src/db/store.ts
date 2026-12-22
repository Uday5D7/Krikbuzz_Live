import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type {
  ChatMessage,
  ChatReport,
  Delivery,
  ExtraType,
  FeedSource,
  InningsSummary,
  LeaderboardEntry,
  MatchFormat,
  MatchMetadata,
  MatchStatus,
  PredictionBucket,
  PredictionOutcome,
  PredictionRecord,
  UserPublic,
  UserRole,
  WicketType,
} from '@krikbuzz/shared';
import { config } from '../config.js';

export interface UserRow extends UserPublic {
  passwordHash: string;
  deletedAt: string | null;
}

export interface NewDeliveryInput {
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
}

interface RawMatchRow {
  id: string;
  title: string;
  competition: string;
  venue: string;
  format: string;
  team_a_name: string;
  team_a_short: string;
  team_a_color: string;
  team_b_name: string;
  team_b_short: string;
  team_b_color: string;
  toss: string;
  overs_per_innings: number;
  current_cycle_id: string;
  cycle_number: number;
  status: string;
  provider_type: string;
  last_seq: number;
}

interface RawBallRow {
  seq: number;
  match_id: string;
  cycle_id: string;
  innings: number;
  over_num: number;
  ball_in_over: number;
  display_over: string;
  batter: string;
  non_striker: string;
  bowler: string;
  runs: number;
  extra: string;
  extra_runs: number;
  total_runs: number;
  is_legal: number;
  wicket: number;
  wicket_type: string;
  player_out: string | null;
  commentary: string;
  commentary_source: string;
  created_at: string;
}

interface RawUserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: string;
  muted_until: string | null;
  deleted_at: string | null;
  created_at: string;
}

function mapMatch(row: RawMatchRow): MatchMetadata {
  return {
    id: row.id,
    title: row.title,
    competition: row.competition,
    venue: row.venue,
    format: row.format as MatchFormat,
    oversPerInnings: row.overs_per_innings,
    teamA: { name: row.team_a_name, shortName: row.team_a_short, color: row.team_a_color },
    teamB: { name: row.team_b_name, shortName: row.team_b_short, color: row.team_b_color },
    toss: row.toss,
    status: row.status as MatchStatus,
    source: row.provider_type as FeedSource,
    currentCycleId: row.current_cycle_id,
    cycleNumber: row.cycle_number,
    lastSeq: row.last_seq,
  };
}

function mapBall(row: RawBallRow): Delivery {
  return {
    seq: row.seq,
    matchId: row.match_id,
    cycleId: row.cycle_id,
    innings: row.innings as 1 | 2,
    over: row.over_num,
    ballInOver: row.ball_in_over,
    displayOver: row.display_over,
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    runs: row.runs,
    extra: row.extra as ExtraType,
    extraRuns: row.extra_runs,
    totalRuns: row.total_runs,
    legal: Boolean(row.is_legal),
    wicket: Boolean(row.wicket),
    wicketType: row.wicket_type as WicketType,
    playerOut: row.player_out,
    commentary: row.commentary,
    commentarySource: row.commentary_source as 'template' | 'gemini' | 'feed',
    createdAt: row.created_at,
  };
}

function mapUser(row: RawUserRow): UserRow {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    passwordHash: row.password_hash,
    role: row.role as UserRole,
    mutedUntil: row.muted_until,
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
  };
}

@Injectable()
export class StoreService implements OnModuleDestroy {
  readonly db: DatabaseSync;

  constructor() {
    const dbPath = config.databasePath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.initSchema();
  }

  onModuleDestroy(): void {
    try {
      this.db.close();
    } catch {
      // ignore close errors on shutdown
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
        muted_until TEXT,
        deleted_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS refresh_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        revoked_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS matches (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        competition TEXT NOT NULL,
        venue TEXT NOT NULL,
        format TEXT NOT NULL,
        team_a_name TEXT NOT NULL,
        team_a_short TEXT NOT NULL,
        team_a_color TEXT NOT NULL,
        team_b_name TEXT NOT NULL,
        team_b_short TEXT NOT NULL,
        team_b_color TEXT NOT NULL,
        toss TEXT NOT NULL,
        overs_per_innings INTEGER NOT NULL,
        current_cycle_id TEXT NOT NULL,
        status TEXT NOT NULL,
        provider_type TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS match_cycles (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle_number INTEGER NOT NULL,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        UNIQUE (match_id, cycle_number)
      );

      CREATE TABLE IF NOT EXISTS match_sequences (
        match_id TEXT PRIMARY KEY REFERENCES matches(id) ON DELETE CASCADE,
        last_seq INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS balls (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle_id TEXT NOT NULL REFERENCES match_cycles(id) ON DELETE CASCADE,
        seq INTEGER NOT NULL,
        innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
        over_num INTEGER NOT NULL,
        ball_in_over INTEGER NOT NULL,
        display_over TEXT NOT NULL,
        batter TEXT NOT NULL,
        non_striker TEXT NOT NULL,
        bowler TEXT NOT NULL,
        runs INTEGER NOT NULL,
        extra TEXT NOT NULL,
        extra_runs INTEGER NOT NULL,
        total_runs INTEGER NOT NULL,
        is_legal INTEGER NOT NULL,
        wicket INTEGER NOT NULL,
        wicket_type TEXT NOT NULL,
        player_out TEXT,
        commentary TEXT NOT NULL,
        commentary_source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (match_id, seq)
      );

      CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
      CREATE INDEX IF NOT EXISTS idx_balls_cycle_innings ON balls (match_id, cycle_id, innings, seq);

      CREATE TABLE IF NOT EXISTS predictions (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle_id TEXT NOT NULL REFERENCES match_cycles(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
        over_num INTEGER NOT NULL,
        bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
        actual_runs INTEGER,
        actual_bucket TEXT,
        points INTEGER,
        outcome TEXT NOT NULL DEFAULT 'pending' CHECK (outcome IN ('pending', 'exact', 'near', 'miss')),
        created_at TEXT NOT NULL,
        UNIQUE (match_id, cycle_id, user_id, innings, over_num)
      );

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        text TEXT NOT NULL,
        deleted_at TEXT,
        deleted_by TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages (match_id, created_at);

      CREATE TABLE IF NOT EXISTS chat_reports (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
        reporter_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        reason TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'reviewed', 'dismissed', 'actioned')),
        created_at TEXT NOT NULL,
        UNIQUE (message_id, reporter_id)
      );

      CREATE TABLE IF NOT EXISTS user_blocks (
        blocker_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        blocked_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY (blocker_id, blocked_id)
      );

      CREATE TABLE IF NOT EXISTS innings_summaries (
        id TEXT PRIMARY KEY,
        match_id TEXT NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
        cycle_id TEXT NOT NULL REFERENCES match_cycles(id) ON DELETE CASCADE,
        innings INTEGER NOT NULL CHECK (innings IN (1, 2)),
        headline TEXT NOT NULL,
        highlights_json TEXT NOT NULL,
        source TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (match_id, cycle_id, innings)
      );

      CREATE TABLE IF NOT EXISTS ai_usage_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        day TEXT NOT NULL,
        feature TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT NOT NULL,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        estimated_cost_microusd INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        actor_id TEXT,
        action TEXT NOT NULL,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS kv_cache (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
  }

  getCache<T>(key: string): { value: T; updatedAt: string } | null {
    const row = this.db
      .prepare('SELECT value_json, updated_at FROM kv_cache WHERE key = ?')
      .get(key) as { value_json: string; updated_at: string } | undefined;
    if (!row) return null;
    try {
      return { value: JSON.parse(row.value_json) as T, updatedAt: row.updated_at };
    } catch {
      return null;
    }
  }

  setCache<T>(key: string, value: T): string {
    const updatedAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO kv_cache (key, value_json, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), updatedAt);
    return updatedAt;
  }

  ping(): boolean {
    const row = this.db.prepare('SELECT 1 AS ok').get() as { ok: number } | undefined;
    return row?.ok === 1;
  }

  // ---- Users & Auth ----
  findUserByEmail(email: string): UserRow | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL')
      .get(email.toLowerCase()) as RawUserRow | undefined;
    return row ? mapUser(row) : null;
  }

  findUserById(id: string): UserRow | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE id = ? AND deleted_at IS NULL')
      .get(id) as RawUserRow | undefined;
    return row ? mapUser(row) : null;
  }

  createUser(params: { email: string; name: string; passwordHash: string; role: UserRole }): UserRow {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, params.email.toLowerCase(), params.name.trim(), params.passwordHash, params.role, createdAt);
    return {
      id,
      email: params.email.toLowerCase(),
      name: params.name.trim(),
      passwordHash: params.passwordHash,
      role: params.role,
      mutedUntil: null,
      deletedAt: null,
      createdAt,
    };
  }

  updateUserPassword(userId: string, passwordHash: string): void {
    this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(passwordHash, userId);
  }

  muteUser(userId: string, mutedUntil: string | null): void {
    this.db.prepare('UPDATE users SET muted_until = ? WHERE id = ?').run(mutedUntil, userId);
  }

  anonymizeAndDeleteUser(userId: string): void {
    const deletedAt = new Date().toISOString();
    const anonEmail = `deleted-${userId}@deleted.local`;
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          "UPDATE users SET email = ?, name = 'Deleted Fan', password_hash = 'revoked', deleted_at = ? WHERE id = ?",
        )
        .run(anonEmail, deletedAt, userId);
      this.db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(userId);
      this.db.prepare('DELETE FROM password_reset_tokens WHERE user_id = ?').run(userId);
      this.db
        .prepare('DELETE FROM user_blocks WHERE blocker_id = ? OR blocked_id = ?')
        .run(userId, userId);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  storeRefreshToken(userId: string, tokenHash: string, expiresAt: string): void {
    this.db
      .prepare(
        'INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), userId, tokenHash, expiresAt, new Date().toISOString());
  }

  consumeRefreshToken(tokenHash: string): { userId: string } | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        'SELECT id, user_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = ?',
      )
      .get(tokenHash) as
      | { id: string; user_id: string; expires_at: string; revoked_at: string | null }
      | undefined;
    if (!row || row.revoked_at || row.expires_at <= now) return null;
    this.db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ?').run(now, row.id);
    return { userId: row.user_id };
  }

  revokeAllRefreshTokensForUser(userId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL')
      .run(now, userId);
  }

  storePasswordResetToken(userId: string, tokenHash: string, expiresAt: string): void {
    this.db
      .prepare(
        'INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(randomUUID(), userId, tokenHash, expiresAt, new Date().toISOString());
  }

  consumePasswordResetToken(tokenHash: string): { userId: string } | null {
    const now = new Date().toISOString();
    const row = this.db
      .prepare(
        'SELECT id, user_id, expires_at, used_at FROM password_reset_tokens WHERE token_hash = ?',
      )
      .get(tokenHash) as
      | { id: string; user_id: string; expires_at: string; used_at: string | null }
      | undefined;
    if (!row || row.used_at || row.expires_at <= now) return null;
    this.db.prepare('UPDATE password_reset_tokens SET used_at = ? WHERE id = ?').run(now, row.id);
    return { userId: row.user_id };
  }

  // ---- Matches, Cycles, Balls ----
  upsertMatch(meta: Omit<MatchMetadata, 'currentCycleId' | 'cycleNumber' | 'lastSeq'>): MatchMetadata {
    const existing = this.getMatch(meta.id);
    if (existing) {
      this.db
        .prepare(
          `UPDATE matches SET title=?, competition=?, venue=?, format=?,
           team_a_name=?, team_a_short=?, team_a_color=?,
           team_b_name=?, team_b_short=?, team_b_color=?,
           toss=?, overs_per_innings=?, status=?, provider_type=?
           WHERE id=?`,
        )
        .run(
          meta.title,
          meta.competition,
          meta.venue,
          meta.format,
          meta.teamA.name,
          meta.teamA.shortName,
          meta.teamA.color,
          meta.teamB.name,
          meta.teamB.shortName,
          meta.teamB.color,
          meta.toss,
          meta.oversPerInnings,
          meta.status,
          meta.source,
          meta.id,
        );
      return this.getMatch(meta.id)!;
    }

    const cycleId = randomUUID();
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO matches (
            id, title, competition, venue, format,
            team_a_name, team_a_short, team_a_color,
            team_b_name, team_b_short, team_b_color,
            toss, overs_per_innings, current_cycle_id, status, provider_type
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          meta.id,
          meta.title,
          meta.competition,
          meta.venue,
          meta.format,
          meta.teamA.name,
          meta.teamA.shortName,
          meta.teamA.color,
          meta.teamB.name,
          meta.teamB.shortName,
          meta.teamB.color,
          meta.toss,
          meta.oversPerInnings,
          cycleId,
          meta.status,
          meta.source,
        );
      this.db
        .prepare('INSERT INTO match_cycles (id, match_id, cycle_number, started_at) VALUES (?, ?, 1, ?)')
        .run(cycleId, meta.id, now);
      this.db
        .prepare('INSERT INTO match_sequences (match_id, last_seq) VALUES (?, 0)')
        .run(meta.id);
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
    return this.getMatch(meta.id)!;
  }

  listMatches(): MatchMetadata[] {
    const rows = this.db
      .prepare(
        `SELECT m.*, c.cycle_number, s.last_seq
         FROM matches m
         JOIN match_cycles c ON c.id = m.current_cycle_id
         JOIN match_sequences s ON s.match_id = m.id
         ORDER BY CASE m.id WHEN 'demo' THEN 0 ELSE 1 END, m.id ASC`,
      )
      .all() as unknown as RawMatchRow[];
    return rows.map(mapMatch);
  }

  getMatch(id: string): MatchMetadata | null {
    const row = this.db
      .prepare(
        `SELECT m.*, c.cycle_number, s.last_seq
         FROM matches m
         JOIN match_cycles c ON c.id = m.current_cycle_id
         JOIN match_sequences s ON s.match_id = m.id
         WHERE m.id = ?`,
      )
      .get(id) as unknown as RawMatchRow | undefined;
    return row ? mapMatch(row) : null;
  }

  startNewCycle(matchId: string): { cycleId: string; cycleNumber: number; lastSeq: number } {
    const now = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const match = this.db
        .prepare('SELECT current_cycle_id FROM matches WHERE id = ?')
        .get(matchId) as { current_cycle_id: string } | undefined;
      if (!match) throw new Error(`Match not found: ${matchId}`);

      const maxRow = this.db
        .prepare('SELECT MAX(cycle_number) AS max_num FROM match_cycles WHERE match_id = ?')
        .get(matchId) as { max_num: number | null };
      const nextNum = (maxRow?.max_num ?? 0) + 1;
      const newCycleId = randomUUID();

      this.db
        .prepare('UPDATE match_cycles SET ended_at = ? WHERE id = ?')
        .run(now, match.current_cycle_id);
      this.db
        .prepare('INSERT INTO match_cycles (id, match_id, cycle_number, started_at) VALUES (?, ?, ?, ?)')
        .run(newCycleId, matchId, nextNum, now);
      this.db
        .prepare('UPDATE matches SET current_cycle_id = ?, status = ? WHERE id = ?')
        .run(newCycleId, 'live', matchId);

      const seqRow = this.db
        .prepare('SELECT last_seq FROM match_sequences WHERE match_id = ?')
        .get(matchId) as { last_seq: number };
      this.db.exec('COMMIT');
      return { cycleId: newCycleId, cycleNumber: nextNum, lastSeq: seqRow.last_seq };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  insertBall(input: NewDeliveryInput): Delivery {
    const createdAt = new Date().toISOString();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE match_sequences SET last_seq = last_seq + 1 WHERE match_id = ?')
        .run(input.matchId);
      const seqRow = this.db
        .prepare('SELECT last_seq FROM match_sequences WHERE match_id = ?')
        .get(input.matchId) as { last_seq: number } | undefined;
      if (!seqRow) throw new Error(`Sequence missing for match ${input.matchId}`);
      const seq = seqRow.last_seq;

      this.db
        .prepare(
          `INSERT INTO balls (
            match_id, cycle_id, seq, innings, over_num, ball_in_over, display_over,
            batter, non_striker, bowler, runs, extra, extra_runs, total_runs,
            is_legal, wicket, wicket_type, player_out, commentary, commentary_source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.matchId,
          input.cycleId,
          seq,
          input.innings,
          input.over,
          input.ballInOver,
          input.displayOver,
          input.batter,
          input.nonStriker,
          input.bowler,
          input.runs,
          input.extra,
          input.extraRuns,
          input.totalRuns,
          input.legal ? 1 : 0,
          input.wicket ? 1 : 0,
          input.wicketType,
          input.playerOut,
          input.commentary,
          input.commentarySource,
          createdAt,
        );
      this.db.exec('COMMIT');

      return {
        seq,
        ...input,
        createdAt,
      };
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string,
    source: 'template' | 'gemini' | 'feed',
  ): void {
    this.db
      .prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?')
      .run(commentary, source, matchId, seq);
  }

  getBallsSince(matchId: string, sinceSeq: number, limit = 500): Delivery[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?',
      )
      .all(matchId, sinceSeq, limit) as unknown as RawBallRow[];
    return rows.map(mapBall);
  }

  getBallsForCycle(matchId: string, cycleId: string): Delivery[] {
    const rows = this.db
      .prepare(
        'SELECT * FROM balls WHERE match_id = ? AND cycle_id = ? ORDER BY seq ASC',
      )
      .all(matchId, cycleId) as unknown as RawBallRow[];
    return rows.map(mapBall);
  }

  // ---- Innings Summaries ----
  saveInningsSummary(params: {
    matchId: string;
    cycleId: string;
    innings: 1 | 2;
    headline: string;
    highlights: string[];
    source: 'template' | 'gemini';
  }): InningsSummary {
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT OR IGNORE INTO innings_summaries (
          id, match_id, cycle_id, innings, headline, highlights_json, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        randomUUID(),
        params.matchId,
        params.cycleId,
        params.innings,
        params.headline,
        JSON.stringify(params.highlights),
        params.source,
        createdAt,
      );
    const row = this.db
      .prepare(
        'SELECT innings, headline, highlights_json, source, created_at FROM innings_summaries WHERE match_id = ? AND cycle_id = ? AND innings = ?',
      )
      .get(params.matchId, params.cycleId, params.innings) as {
      innings: number;
      headline: string;
      highlights_json: string;
      source: string;
      created_at: string;
    };
    return {
      innings: row.innings as 1 | 2,
      headline: row.headline,
      highlights: JSON.parse(row.highlights_json) as string[],
      source: row.source as 'template' | 'gemini',
      createdAt: row.created_at,
    };
  }

  getInningsSummaries(matchId: string, cycleId: string): InningsSummary[] {
    const rows = this.db
      .prepare(
        'SELECT innings, headline, highlights_json, source, created_at FROM innings_summaries WHERE match_id = ? AND cycle_id = ? ORDER BY innings ASC',
      )
      .all(matchId, cycleId) as Array<{
      innings: number;
      headline: string;
      highlights_json: string;
      source: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      innings: r.innings as 1 | 2,
      headline: r.headline,
      highlights: JSON.parse(r.highlights_json) as string[],
      source: r.source as 'template' | 'gemini',
      createdAt: r.created_at,
    }));
  }

  // ---- Predictions & Leaderboard ----
  createPrediction(params: {
    matchId: string;
    cycleId: string;
    userId: string;
    innings: 1 | 2;
    over: number;
    bucket: PredictionBucket;
  }): PredictionRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO predictions (
          id, match_id, cycle_id, user_id, innings, over_num, bucket, outcome, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      )
      .run(
        id,
        params.matchId,
        params.cycleId,
        params.userId,
        params.innings,
        params.over,
        params.bucket,
        createdAt,
      );
    return {
      id,
      matchId: params.matchId,
      cycleId: params.cycleId,
      userId: params.userId,
      innings: params.innings,
      over: params.over,
      bucket: params.bucket,
      actualRuns: null,
      actualBucket: null,
      points: null,
      outcome: 'pending',
      createdAt,
    };
  }

  getUserPredictions(matchId: string, cycleId: string, userId: string): PredictionRecord[] {
    const rows = this.db
      .prepare(
        `SELECT * FROM predictions
         WHERE match_id = ? AND cycle_id = ? AND user_id = ?
         ORDER BY innings ASC, over_num ASC`,
      )
      .all(matchId, cycleId, userId) as Array<{
      id: string;
      match_id: string;
      cycle_id: string;
      user_id: string;
      innings: number;
      over_num: number;
      bucket: string;
      actual_runs: number | null;
      actual_bucket: string | null;
      points: number | null;
      outcome: string;
      created_at: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      matchId: r.match_id,
      cycleId: r.cycle_id,
      userId: r.user_id,
      innings: r.innings as 1 | 2,
      over: r.over_num,
      bucket: r.bucket as PredictionBucket,
      actualRuns: r.actual_runs,
      actualBucket: r.actual_bucket as PredictionBucket | null,
      points: r.points,
      outcome: r.outcome as PredictionOutcome,
      createdAt: r.created_at,
    }));
  }

  getPendingPredictionsForOver(
    matchId: string,
    cycleId: string,
    innings: 1 | 2,
    over: number,
  ): Array<{ id: string; bucket: PredictionBucket }> {
    const rows = this.db
      .prepare(
        `SELECT id, bucket FROM predictions
         WHERE match_id = ? AND cycle_id = ? AND innings = ? AND over_num = ? AND outcome = 'pending'`,
      )
      .all(matchId, cycleId, innings, over) as Array<{ id: string; bucket: string }>;
    return rows.map((r) => ({ id: r.id, bucket: r.bucket as PredictionBucket }));
  }

  settlePrediction(
    id: string,
    actualRuns: number,
    actualBucket: PredictionBucket,
    points: number,
    outcome: Exclude<PredictionOutcome, 'pending'>,
  ): void {
    this.db
      .prepare(
        'UPDATE predictions SET actual_runs = ?, actual_bucket = ?, points = ?, outcome = ? WHERE id = ?',
      )
      .run(actualRuns, actualBucket, points, outcome, id);
  }

  getLeaderboard(matchId: string, cycleId: string): LeaderboardEntry[] {
    const rows = this.db
      .prepare(
        `SELECT
           p.user_id,
           u.name,
           COALESCE(SUM(COALESCE(p.points, 0)), 0) AS points,
           SUM(CASE WHEN p.outcome = 'exact' THEN 1 ELSE 0 END) AS exact_count,
           SUM(CASE WHEN p.outcome = 'near' THEN 1 ELSE 0 END) AS near_count,
           SUM(CASE WHEN p.outcome = 'miss' THEN 1 ELSE 0 END) AS miss_count,
           COUNT(*) AS total
         FROM predictions p
         JOIN users u ON u.id = p.user_id
         WHERE p.match_id = ? AND p.cycle_id = ? AND u.deleted_at IS NULL
         GROUP BY p.user_id, u.name
         ORDER BY points DESC, exact_count DESC, u.name ASC`,
      )
      .all(matchId, cycleId) as Array<{
      user_id: string;
      name: string;
      points: number;
      exact_count: number;
      near_count: number;
      miss_count: number;
      total: number;
    }>;
    return rows.map((r, i) => ({
      rank: i + 1,
      userId: r.user_id,
      name: r.name,
      points: r.points,
      exact: r.exact_count,
      near: r.near_count,
      misses: r.miss_count,
      total: r.total,
    }));
  }

  // ---- Chat, Reports, Blocks ----
  createChatMessage(matchId: string, userId: string, text: string): ChatMessage {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare('INSERT INTO chat_messages (id, match_id, user_id, text, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, matchId, userId, text, createdAt);
    const user = this.findUserById(userId);
    return {
      id,
      matchId,
      userId,
      userName: user?.name ?? 'Fan',
      userRole: user?.role ?? 'fan',
      text,
      createdAt,
    };
  }

  getChatMessages(matchId: string, viewerUserId: string | null, limit = 80): ChatMessage[] {
    const blocked = viewerUserId ? this.getBlockedUserIds(viewerUserId) : new Set<string>();
    const rows = this.db
      .prepare(
        `SELECT c.id, c.match_id, c.user_id, u.name AS user_name, u.role AS user_role, c.text, c.created_at
         FROM chat_messages c
         JOIN users u ON u.id = c.user_id
         WHERE c.match_id = ? AND c.deleted_at IS NULL
         ORDER BY c.created_at DESC
         LIMIT ?`,
      )
      .all(matchId, limit) as Array<{
      id: string;
      match_id: string;
      user_id: string;
      user_name: string;
      user_role: string;
      text: string;
      created_at: string;
    }>;
    return rows
      .filter((r) => !blocked.has(r.user_id))
      .reverse()
      .map((r) => ({
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        userName: r.user_name,
        userRole: r.user_role as UserRole,
        text: r.text,
        createdAt: r.created_at,
      }));
  }

  softDeleteChatMessage(messageId: string, actorId: string): { matchId: string } | null {
    const existing = this.db
      .prepare('SELECT match_id FROM chat_messages WHERE id = ? AND deleted_at IS NULL')
      .get(messageId) as { match_id: string } | undefined;
    if (!existing) return null;
    this.db
      .prepare('UPDATE chat_messages SET deleted_at = ?, deleted_by = ? WHERE id = ?')
      .run(new Date().toISOString(), actorId, messageId);
    return { matchId: existing.match_id };
  }

  createChatReport(messageId: string, reporterId: string, reason: string): ChatReport {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO chat_reports (id, message_id, reporter_id, reason, status, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, messageId, reporterId, reason, 'open', createdAt);
    const row = this.db
      .prepare(
        `SELECT r.*, c.text AS msg_text, c.user_id AS msg_user_id, u.name AS msg_user_name
         FROM chat_reports r
         JOIN chat_messages c ON c.id = r.message_id
         JOIN users u ON u.id = c.user_id
         WHERE r.id = ?`,
      )
      .get(id) as {
      id: string;
      message_id: string;
      msg_text: string;
      msg_user_id: string;
      msg_user_name: string;
      reporter_id: string;
      reason: string;
      status: string;
      created_at: string;
    };
    return {
      id: row.id,
      messageId: row.message_id,
      messageText: row.msg_text,
      messageUserId: row.msg_user_id,
      messageUserName: row.msg_user_name,
      reporterId: row.reporter_id,
      reason: row.reason,
      status: row.status as ChatReport['status'],
      createdAt: row.created_at,
    };
  }

  listChatReports(): ChatReport[] {
    const rows = this.db
      .prepare(
        `SELECT r.*, c.text AS msg_text, c.user_id AS msg_user_id, u.name AS msg_user_name
         FROM chat_reports r
         JOIN chat_messages c ON c.id = r.message_id
         JOIN users u ON u.id = c.user_id
         ORDER BY r.created_at DESC
         LIMIT 100`,
      )
      .all() as Array<{
      id: string;
      message_id: string;
      msg_text: string;
      msg_user_id: string;
      msg_user_name: string;
      reporter_id: string;
      reason: string;
      status: string;
      created_at: string;
    }>;
    return rows.map((row) => ({
      id: row.id,
      messageId: row.message_id,
      messageText: row.msg_text,
      messageUserId: row.msg_user_id,
      messageUserName: row.msg_user_name,
      reporterId: row.reporter_id,
      reason: row.reason,
      status: row.status as ChatReport['status'],
      createdAt: row.created_at,
    }));
  }

  blockUser(blockerId: string, blockedId: string): void {
    this.db
      .prepare('INSERT OR IGNORE INTO user_blocks (blocker_id, blocked_id, created_at) VALUES (?, ?, ?)')
      .run(blockerId, blockedId, new Date().toISOString());
  }

  unblockUser(blockerId: string, blockedId: string): void {
    this.db
      .prepare('DELETE FROM user_blocks WHERE blocker_id = ? AND blocked_id = ?')
      .run(blockerId, blockedId);
  }

  getBlockedUserIds(blockerId: string): Set<string> {
    const rows = this.db
      .prepare('SELECT blocked_id FROM user_blocks WHERE blocker_id = ?')
      .all(blockerId) as Array<{ blocked_id: string }>;
    return new Set(rows.map((r) => r.blocked_id));
  }

  // ---- AI Spend & Audit ----
  getDailyAiSpendMicrousd(day: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(SUM(estimated_cost_microusd), 0) AS total FROM ai_usage_log WHERE day = ?')
      .get(day) as { total: number };
    return row?.total ?? 0;
  }

  recordAiUsage(params: {
    feature: string;
    provider: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    estimatedCostMicrousd: number;
  }): void {
    const day = new Date().toISOString().slice(0, 10);
    this.db
      .prepare(
        `INSERT INTO ai_usage_log (day, feature, provider, model, input_tokens, output_tokens, estimated_cost_microusd, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        day,
        params.feature,
        params.provider,
        params.model,
        params.inputTokens,
        params.outputTokens,
        params.estimatedCostMicrousd,
        new Date().toISOString(),
      );
  }

  recordAudit(
    actorId: string | null,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown> = {},
  ): void {
    this.db
      .prepare(
        'INSERT INTO audit_log (actor_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(actorId, action, targetType, targetId, JSON.stringify(metadata), new Date().toISOString());
  }
}
