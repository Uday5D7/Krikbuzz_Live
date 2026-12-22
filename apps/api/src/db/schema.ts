import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';

export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull().unique(),
    name: text('name').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').notNull().default('fan'),
    mutedUntil: timestamp('muted_until', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [check('users_role_check', sql`${t.role} IN ('fan', 'admin')`)],
);

export const refreshTokens = pgTable('refresh_tokens', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const matches = pgTable('matches', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  competition: text('competition').notNull(),
  venue: text('venue').notNull(),
  format: text('format').notNull(),
  teamAName: text('team_a_name').notNull(),
  teamAShort: text('team_a_short').notNull(),
  teamAColor: text('team_a_color').notNull(),
  teamBName: text('team_b_name').notNull(),
  teamBShort: text('team_b_short').notNull(),
  teamBColor: text('team_b_color').notNull(),
  toss: text('toss').notNull(),
  oversPerInnings: integer('overs_per_innings').notNull(),
  currentCycleId: uuid('current_cycle_id').notNull(),
  status: text('status').notNull(),
  providerType: text('provider_type').notNull(),
});

export const matchCycles = pgTable(
  'match_cycles',
  {
    id: uuid('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleNumber: integer('cycle_number').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true }).defaultNow().notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }),
  },
  (t) => [unique('match_cycles_match_cycle_unique').on(t.matchId, t.cycleNumber)],
);

export const matchSequences = pgTable('match_sequences', {
  matchId: text('match_id')
    .primaryKey()
    .references(() => matches.id, { onDelete: 'cascade' }),
  lastSeq: bigint('last_seq', { mode: 'number' }).notNull().default(0),
});

export const balls = pgTable(
  'balls',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => matchCycles.id, { onDelete: 'cascade' }),
    seq: bigint('seq', { mode: 'number' }).notNull(),
    innings: integer('innings').notNull(),
    overNum: integer('over_num').notNull(),
    ballInOver: integer('ball_in_over').notNull(),
    displayOver: text('display_over').notNull(),
    batter: text('batter').notNull(),
    nonStriker: text('non_striker').notNull(),
    bowler: text('bowler').notNull(),
    runs: integer('runs').notNull(),
    extra: text('extra').notNull(),
    extraRuns: integer('extra_runs').notNull(),
    totalRuns: integer('total_runs').notNull(),
    isLegal: boolean('is_legal').notNull(),
    wicket: boolean('wicket').notNull(),
    wicketType: text('wicket_type').notNull(),
    playerOut: text('player_out'),
    commentary: text('commentary').notNull(),
    commentarySource: text('commentary_source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('balls_match_seq_unique').on(t.matchId, t.seq),
    check('balls_innings_check', sql`${t.innings} IN (1, 2)`),
  ],
);

export const predictions = pgTable(
  'predictions',
  {
    id: uuid('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => matchCycles.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    overNum: integer('over_num').notNull(),
    bucket: text('bucket').notNull(),
    actualRuns: integer('actual_runs'),
    actualBucket: text('actual_bucket'),
    points: integer('points'),
    outcome: text('outcome').notNull().default('pending'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('predictions_unique_user_over').on(t.matchId, t.cycleId, t.userId, t.innings, t.overNum),
    check('predictions_bucket_check', sql`${t.bucket} IN ('0-5', '6-10', '11+')`),
    check('predictions_outcome_check', sql`${t.outcome} IN ('pending', 'exact', 'near', 'miss')`),
  ],
);

export const chatMessages = pgTable('chat_messages', {
  id: uuid('id').primaryKey(),
  matchId: text('match_id')
    .notNull()
    .references(() => matches.id, { onDelete: 'cascade' }),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  text: text('text').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedBy: uuid('deleted_by'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const chatReports = pgTable(
  'chat_reports',
  {
    id: uuid('id').primaryKey(),
    messageId: uuid('message_id')
      .notNull()
      .references(() => chatMessages.id, { onDelete: 'cascade' }),
    reporterId: uuid('reporter_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    reason: text('reason').notNull(),
    status: text('status').notNull().default('open'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    unique('chat_reports_unique_pair').on(t.messageId, t.reporterId),
    check('chat_reports_status_check', sql`${t.status} IN ('open', 'reviewed', 'dismissed', 'actioned')`),
  ],
);

export const userBlocks = pgTable(
  'user_blocks',
  {
    blockerId: uuid('blocker_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blockedId: uuid('blocked_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [primaryKey({ columns: [t.blockerId, t.blockedId] })],
);

export const inningsSummaries = pgTable(
  'innings_summaries',
  {
    id: uuid('id').primaryKey(),
    matchId: text('match_id')
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    cycleId: uuid('cycle_id')
      .notNull()
      .references(() => matchCycles.id, { onDelete: 'cascade' }),
    innings: integer('innings').notNull(),
    headline: text('headline').notNull(),
    highlights: jsonb('highlights').$type<string[]>().notNull(),
    source: text('source').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [unique('innings_summaries_unique').on(t.matchId, t.cycleId, t.innings)],
);

export const aiUsageLog = pgTable('ai_usage_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  day: date('day').notNull(),
  feature: text('feature').notNull(),
  provider: text('provider').notNull(),
  model: text('model').notNull(),
  inputTokens: integer('input_tokens').notNull().default(0),
  outputTokens: integer('output_tokens').notNull().default(0),
  estimatedCostMicrousd: integer('estimated_cost_microusd').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const auditLog = pgTable('audit_log', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  actorId: text('actor_id'),
  action: text('action').notNull(),
  targetType: text('target_type').notNull(),
  targetId: text('target_id').notNull(),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
