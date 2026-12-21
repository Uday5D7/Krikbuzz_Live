import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { hashPassword } from './auth.js';
import { bucketForRuns } from './cricket.js';
import { scorePrediction } from './predictions.js';

export function createDatabase(dbPath, config = {}) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  if (dbPath !== ':memory:') {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK(role IN ('fan', 'admin')) DEFAULT 'fan',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      venue TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'T10',
      team_a TEXT NOT NULL,
      team_a_code TEXT NOT NULL,
      team_a_color TEXT NOT NULL DEFAULT '#22c55e',
      team_b TEXT NOT NULL,
      team_b_code TEXT NOT NULL,
      team_b_color TEXT NOT NULL DEFAULT '#38bdf8',
      overs_per_innings INTEGER NOT NULL DEFAULT 10,
      current_cycle INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'live',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS balls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      cycle INTEGER NOT NULL DEFAULT 1,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      display_over TEXT NOT NULL,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      extra TEXT,
      extra_runs INTEGER NOT NULL DEFAULT 0,
      total_runs INTEGER NOT NULL DEFAULT 0,
      is_legal INTEGER NOT NULL DEFAULT 1,
      wicket INTEGER NOT NULL DEFAULT 0,
      wicket_type TEXT,
      player_out TEXT,
      commentary TEXT,
      commentary_source TEXT,
      created_at INTEGER NOT NULL,
      UNIQUE(match_id, seq),
      FOREIGN KEY(match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_cycle ON balls(match_id, cycle, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL DEFAULT 1,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK(bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points INTEGER,
      outcome TEXT NOT NULL DEFAULT 'pending',
      created_at INTEGER NOT NULL,
      scored_at INTEGER,
      UNIQUE(match_id, cycle, user_id, innings, over_num),
      FOREIGN KEY(match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, cycle, innings, over_num);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL DEFAULT 'fan',
      text TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      FOREIGN KEY(match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_time ON chat_messages(match_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id TEXT PRIMARY KEY,
      match_id TEXT NOT NULL,
      cycle INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      headline TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      score TEXT NOT NULL,
      overs TEXT NOT NULL,
      run_rate REAL NOT NULL,
      source TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE(match_id, cycle, innings),
      FOREIGN KEY(match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS push_subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      endpoint TEXT UNIQUE NOT NULL,
      keys_json TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  // Seed admin user if absent
  const adminEmail = (config.adminEmail || 'admin@krikbuzz.live').toLowerCase();
  const existingAdmin = db.prepare('SELECT id FROM users WHERE email = ?').get(adminEmail);
  if (!existingAdmin) {
    db.prepare(
      'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(
      'usr_admin',
      adminEmail,
      config.adminName || 'Match Admin',
      hashPassword(config.adminPassword || 'Admin@123'),
      'admin',
      Date.now()
    );
  }

  // Seed always-live `demo` match if absent
  const existingDemo = db.prepare('SELECT id FROM matches WHERE id = ?').get('demo');
  if (!existingDemo) {
    db.prepare(`
      INSERT INTO matches (
        id, title, venue, format, team_a, team_a_code, team_a_color,
        team_b, team_b_code, team_b_color, overs_per_innings, current_cycle, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'demo',
      'Mumbai Mavericks vs Bengaluru Blazers',
      'Wankhede Stadium, Mumbai',
      `T${config.demoOvers || 10}`,
      'Mumbai Mavericks',
      'MUM',
      '#38bdf8',
      'Bengaluru Blazers',
      'BLR',
      '#f43f5e',
      Number(config.demoOvers || 10),
      1,
      'live',
      Date.now()
    );
  }

  // Seed a second match for testing multi-match room isolation
  const existingClassic = db.prepare('SELECT id FROM matches WHERE id = ?').get('classic-t20');
  if (!existingClassic) {
    db.prepare(`
      INSERT INTO matches (
        id, title, venue, format, team_a, team_a_code, team_a_color,
        team_b, team_b_code, team_b_color, overs_per_innings, current_cycle, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'classic-t20',
      'Chennai Super Kingsmen vs Kolkata Knights',
      'MA Chidambaram Stadium, Chennai',
      'T20',
      'Chennai Super Kingsmen',
      'CSK',
      '#facc15',
      'Kolkata Knights',
      'KKR',
      '#a855f7',
      20,
      1,
      'upcoming',
      Date.now()
    );
  }

  const mapMatch = (row) => {
    if (!row) return null;
    return {
      id: row.id,
      title: row.title,
      venue: row.venue,
      format: row.format,
      teamA: row.team_a,
      teamACode: row.team_a_code,
      teamAColor: row.team_a_color,
      teamB: row.team_b,
      teamBCode: row.team_b_code,
      teamBColor: row.team_b_color,
      oversPerInnings: row.overs_per_innings,
      currentCycle: row.current_cycle,
      status: row.status,
      createdAt: row.created_at,
    };
  };

  const mapBall = (row) => {
    if (!row) return null;
    return {
      seq: row.seq,
      matchId: row.match_id,
      cycle: row.cycle,
      innings: row.innings,
      over: row.over_num,
      ballInOver: row.ball_in_over,
      displayOver: row.display_over,
      batter: row.batter,
      nonStriker: row.non_striker,
      bowler: row.bowler,
      runs: row.runs,
      extra: row.extra || null,
      extraRuns: row.extra_runs || 0,
      totalRuns: row.total_runs,
      isLegal: Boolean(row.is_legal),
      wicket: Boolean(row.wicket),
      wicketType: row.wicket_type || null,
      playerOut: row.player_out || null,
      commentary: row.commentary || null,
      commentarySource: row.commentary_source || null,
      createdAt: row.created_at,
    };
  };

  const mapPrediction = (row) => ({
    id: row.id,
    matchId: row.match_id,
    cycle: row.cycle,
    userId: row.user_id,
    userName: row.user_name,
    innings: row.innings,
    over: row.over_num,
    bucket: row.bucket,
    actualRuns: row.actual_runs,
    actualBucket: row.actual_bucket,
    points: row.points,
    outcome: row.outcome,
    createdAt: row.created_at,
    scoredAt: row.scored_at,
  });

  const store = {
    raw: db,

    close() {
      db.close();
    },

    // --- Users ---
    createUser({ email, name, passwordHash, role = 'fan' }) {
      const id = `usr_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = Date.now();
      const safeRole = role === 'admin' ? 'admin' : 'fan';
      db.prepare(
        'INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(id, email.toLowerCase(), name.trim(), passwordHash, safeRole, now);
      return { id, email: email.toLowerCase(), name: name.trim(), role: safeRole, created_at: now };
    },

    findUserByEmail(email) {
      return db.prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase()) || null;
    },

    findUserById(id) {
      return db.prepare('SELECT * FROM users WHERE id = ?').get(id) || null;
    },

    // --- Matches ---
    listMatches() {
      return db.prepare('SELECT * FROM matches ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, created_at ASC').all('demo').map(mapMatch);
    },

    getMatch(matchId) {
      return mapMatch(db.prepare('SELECT * FROM matches WHERE id = ?').get(matchId));
    },

    advanceMatchCycle(matchId) {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('UPDATE matches SET current_cycle = current_cycle + 1, status = ? WHERE id = ?').run('live', matchId);
        const updated = db.prepare('SELECT current_cycle FROM matches WHERE id = ?').get(matchId);
        db.exec('COMMIT');
        return updated?.current_cycle || 1;
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    // --- Balls ---
    getLatestSeq(matchId) {
      const row = db.prepare('SELECT MAX(seq) AS max_seq FROM balls WHERE match_id = ?').get(matchId);
      return row?.max_seq || 0;
    },

    getBallsSince(matchId, sinceSeq = 0, limit = 2000) {
      return db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?')
        .all(matchId, Number(sinceSeq) || 0, limit)
        .map(mapBall);
    },

    getCycleBalls(matchId, cycle) {
      return db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq ASC')
        .all(matchId, cycle)
        .map(mapBall);
    },

    getRecentBalls(matchId, cycle, limit = 30) {
      const rows = db
        .prepare('SELECT * FROM balls WHERE match_id = ? AND cycle = ? ORDER BY seq DESC LIMIT ?')
        .all(matchId, cycle, limit);
      return rows.reverse().map(mapBall);
    },

    /**
     * Atomically assigns the next strictly increasing sequence number for `matchId` and inserts the ball.
     */
    insertBall(ballData) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const row = db.prepare('SELECT COALESCE(MAX(seq), 0) + 1 AS next_seq FROM balls WHERE match_id = ?').get(ballData.matchId);
        const seq = row.next_seq;
        const now = Date.now();
        db.prepare(`
          INSERT INTO balls (
            match_id, seq, cycle, innings, over_num, ball_in_over, display_over,
            batter, non_striker, bowler, runs, extra, extra_runs, total_runs,
            is_legal, wicket, wicket_type, player_out, commentary, commentary_source, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          ballData.matchId,
          seq,
          ballData.cycle || 1,
          ballData.innings,
          ballData.over,
          ballData.ballInOver,
          ballData.displayOver,
          ballData.batter,
          ballData.nonStriker,
          ballData.bowler,
          ballData.runs || 0,
          ballData.extra || null,
          ballData.extraRuns || 0,
          ballData.totalRuns,
          ballData.isLegal ? 1 : 0,
          ballData.wicket ? 1 : 0,
          ballData.wicketType || null,
          ballData.playerOut || null,
          ballData.commentary || null,
          ballData.commentarySource || null,
          now
        );
        db.exec('COMMIT');
        return mapBall(db.prepare('SELECT * FROM balls WHERE match_id = ? AND seq = ?').get(ballData.matchId, seq));
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    },

    updateBallCommentary(matchId, seq, commentary, source) {
      db.prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?').run(
        commentary,
        source,
        matchId,
        seq
      );
    },

    // --- Predictions ---
    createPrediction({ matchId, cycle, userId, userName, innings, over, bucket }) {
      const id = `prd_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = Date.now();
      db.prepare(`
        INSERT INTO predictions (
          id, match_id, cycle, user_id, user_name, innings, over_num, bucket, outcome, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
      `).run(id, matchId, cycle, userId, userName, innings, over, bucket, now);
      return mapPrediction(db.prepare('SELECT * FROM predictions WHERE id = ?').get(id));
    },

    getUserPredictions(matchId, cycle, userId) {
      return db
        .prepare('SELECT * FROM predictions WHERE match_id = ? AND cycle = ? AND user_id = ? ORDER BY innings DESC, over_num DESC')
        .all(matchId, cycle, userId)
        .map(mapPrediction);
    },

    scoreOverPredictions(matchId, cycle, innings, overNum, actualRuns) {
      const pending = db
        .prepare(
          'SELECT * FROM predictions WHERE match_id = ? AND cycle = ? AND innings = ? AND over_num = ? AND outcome = ?'
        )
        .all(matchId, cycle, innings, overNum, 'pending');
      if (pending.length === 0) return [];

      const now = Date.now();
      const updateStmt = db.prepare(
        'UPDATE predictions SET actual_runs = ?, actual_bucket = ?, points = ?, outcome = ?, scored_at = ? WHERE id = ?'
      );
      const scored = [];
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const p of pending) {
          const result = scorePrediction(p.bucket, actualRuns);
          updateStmt.run(actualRuns, result.actualBucket, result.points, result.outcome, now, p.id);
          scored.push({
            ...mapPrediction(p),
            actualRuns,
            actualBucket: result.actualBucket,
            points: result.points,
            outcome: result.outcome,
            scoredAt: now,
          });
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return scored;
    },

    getLeaderboard(matchId, limit = 50) {
      const rows = db
        .prepare(`
          SELECT
            user_id AS userId,
            MAX(user_name) AS name,
            COALESCE(SUM(COALESCE(points, 0)), 0) AS points,
            SUM(CASE WHEN outcome = 'exact' THEN 1 ELSE 0 END) AS exactHits,
            SUM(CASE WHEN outcome = 'near' THEN 1 ELSE 0 END) AS nearHits,
            SUM(CASE WHEN outcome = 'miss' THEN 1 ELSE 0 END) AS misses,
            SUM(CASE WHEN outcome = 'pending' THEN 1 ELSE 0 END) AS pendingPredictions,
            COUNT(*) AS totalPredictions
          FROM predictions
          WHERE match_id = ?
          GROUP BY user_id
          ORDER BY points DESC, exactHits DESC, nearHits DESC, name ASC
          LIMIT ?
        `)
        .all(matchId, limit);

      return rows.map((row, idx) => ({
        rank: idx + 1,
        userId: row.userId,
        name: row.name,
        points: Number(row.points || 0),
        exactHits: Number(row.exactHits || 0),
        nearHits: Number(row.nearHits || 0),
        misses: Number(row.misses || 0),
        pendingPredictions: Number(row.pendingPredictions || 0),
        totalPredictions: Number(row.totalPredictions || 0),
      }));
    },

    // --- Chat ---
    insertChatMessage({ matchId, userId, userName, userRole, text }) {
      const id = `msg_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = Date.now();
      db.prepare(
        'INSERT INTO chat_messages (id, match_id, user_id, user_name, user_role, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).run(id, matchId, userId, userName, userRole || 'fan', text, now);
      return {
        id,
        matchId,
        userId,
        userName,
        userRole: userRole || 'fan',
        text,
        createdAt: now,
      };
    },

    getRecentChatMessages(matchId, limit = 50) {
      const rows = db
        .prepare('SELECT * FROM chat_messages WHERE match_id = ? ORDER BY created_at DESC LIMIT ?')
        .all(matchId, limit);
      return rows.reverse().map((r) => ({
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        userName: r.user_name,
        userRole: r.user_role,
        text: r.text,
        createdAt: r.created_at,
      }));
    },

    // --- Innings summaries (G2) ---
    saveInningsSummary({ matchId, cycle, innings, headline, highlights, score, overs, runRate, source }) {
      const id = `sum_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = Date.now();
      db.prepare(`
        INSERT OR REPLACE INTO innings_summaries (
          id, match_id, cycle, innings, headline, highlights_json, score, overs, run_rate, source, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, matchId, cycle, innings, headline, JSON.stringify(highlights), score, overs, runRate, source, now);
      return {
        id,
        matchId,
        cycle,
        innings,
        headline,
        highlights,
        score,
        overs,
        runRate,
        source,
        createdAt: now,
      };
    },

    getInningsSummaries(matchId, cycle) {
      return db
        .prepare('SELECT * FROM innings_summaries WHERE match_id = ? AND cycle = ? ORDER BY innings ASC')
        .all(matchId, cycle)
        .map((r) => ({
          id: r.id,
          matchId: r.match_id,
          cycle: r.cycle,
          innings: r.innings,
          headline: r.headline,
          highlights: JSON.parse(r.highlights_json),
          score: r.score,
          overs: r.overs,
          runRate: r.run_rate,
          source: r.source,
          createdAt: r.created_at,
        }));
    },

    // --- Push subscriptions (Bonus) ---
    savePushSubscription({ userId, endpoint, keys }) {
      const id = `sub_${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
      const now = Date.now();
      db.prepare(`
        INSERT INTO push_subscriptions (id, user_id, endpoint, keys_json, created_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, keys_json = excluded.keys_json
      `).run(id, userId || null, endpoint, JSON.stringify(keys || {}), now);
      return { id, endpoint, createdAt: now };
    },

    countPushSubscriptions() {
      return db.prepare('SELECT COUNT(*) AS cnt FROM push_subscriptions').get()?.cnt || 0;
    },
  };

  return store;
}
