import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Redis from 'ioredis';
import pg from 'pg';

const envFile = fileURLToPath(new URL('../../../.env', import.meta.url));
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

const { POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB } = process.env;
const databaseUrl =
  process.env.DATABASE_URL ??
  (POSTGRES_USER && POSTGRES_PASSWORD && POSTGRES_DB
    ? `postgresql://${encodeURIComponent(POSTGRES_USER)}:${encodeURIComponent(POSTGRES_PASSWORD)}@127.0.0.1:5432/${encodeURIComponent(POSTGRES_DB)}`
    : undefined);
const redisUrl = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

if (!databaseUrl) {
  throw new Error(
    'Set DATABASE_URL or POSTGRES_USER, POSTGRES_PASSWORD, and POSTGRES_DB in the root .env file',
  );
}

const client = new pg.Client({ connectionString: databaseUrl });
const redis = new Redis(redisUrl, { maxRetriesPerRequest: 1, retryStrategy: () => null });

try {
  await client.connect();
  const result = await client.query('SELECT 1 AS ready');
  if (result.rows[0]?.ready !== 1) {
    throw new Error('PostgreSQL readiness query returned an unexpected result');
  }

  const pong = await redis.ping();
  if (pong !== 'PONG') {
    throw new Error('Redis readiness query returned an unexpected result');
  }
} finally {
  await Promise.allSettled([client.end(), redis.quit()]);
}
