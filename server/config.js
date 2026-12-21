import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Minimal .env loader (no external dependency). Never overrides existing env vars.
 */
function loadDotEnv(filePath = path.resolve(process.cwd(), '.env')) {
  if (!fs.existsSync(filePath)) return;
  const content = fs.readFileSync(filePath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eqIdx = line.indexOf('=');
    if (eqIdx === -1) continue;
    const key = line.slice(0, eqIdx).trim();
    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) {
      process.env[key] = value;
    }
  }
}

export function loadConfig(overrides = {}) {
  loadDotEnv();
  const env = process.env;
  const config = {
    port: Number(env.PORT || 3000),
    host: env.HOST || '0.0.0.0',
    nodeEnv: env.NODE_ENV || 'development',
    databasePath: env.DATABASE_PATH || path.resolve(process.cwd(), 'data', 'krikbuzz.db'),
    jwtSecret: env.JWT_SECRET || crypto.createHash('sha256').update(`krikbuzz-dev-${process.cwd()}`).digest('hex'),
    jwtTtlSeconds: Number(env.JWT_TTL_SECONDS || 60 * 60 * 24 * 7),
    adminEmail: (env.ADMIN_EMAIL || 'admin@krikbuzz.live').toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD || 'Admin@123',
    adminName: env.ADMIN_NAME || 'Match Admin',
    enableSimulator: env.ENABLE_SIMULATOR !== 'false',
    simulatorIntervalMs: Math.max(500, Number(env.SIMULATOR_INTERVAL_MS || 2500)),
    demoOvers: Math.max(2, Number(env.DEMO_OVERS || 10)),
    loopPauseMs: Math.max(500, Number(env.LOOP_PAUSE_MS || 8000)),
    geminiApiKey: env.GEMINI_API_KEY || '',
    geminiModel: env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    geminiQaModel: env.GEMINI_QA_MODEL || 'gemini-4-hydrogen',
    geminiTimeoutMs: Math.max(1000, Number(env.GEMINI_TIMEOUT_MS || 4500)),
    redisUrl: env.REDIS_URL || '',
    instanceId: env.INSTANCE_ID || `instance-${process.pid}`,
    rateLimitMaxMessages: 5,
    rateLimitWindowMs: 10_000,
    ...overrides,
  };
  return config;
}
