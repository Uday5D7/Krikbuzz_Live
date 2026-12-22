import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const rootEnvFile = resolve(currentDir, '../../../.env');
if (existsSync(rootEnvFile)) {
  try {
    process.loadEnvFile(rootEnvFile);
  } catch {
    // Env already provided by container/runtime
  }
}

export interface AppConfig {
  port: number;
  nodeEnv: string;
  instanceId: string;
  allowedOrigins: string[];
  jwtSecret: string;
  accessTokenTtlSec: number;
  refreshTokenTtlSec: number;
  databaseUrl: string | null;
  databasePath: string;
  redisUrl: string | null;
  enableSimulator: boolean;
  simulatorIntervalMs: number;
  demoOvers: number;
  adminEmail: string;
  adminPassword: string;
  cricketApiKey: string | null;
  cricketApiBaseUrl: string;
  geminiApiKey: string | null;
  geminiModel: string;
  aiDailyBudgetUsd: number;
}

export function parseAllowedOrigins(raw: string | undefined, nodeEnv = 'development'): string[] {
  const defaults = ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://localhost:8080'];
  const parsed =
    raw && raw.trim() !== ''
      ? raw
          .split(',')
          .map((origin) => origin.trim())
          .filter((origin) => origin.length > 0)
      : defaults;
  const result = parsed.length > 0 ? parsed : defaults;
  if (nodeEnv !== 'production') {
    const withLoopback = new Set(result);
    if (withLoopback.has('http://localhost:3000')) withLoopback.add('http://127.0.0.1:3000');
    if (withLoopback.has('http://localhost:8080')) withLoopback.add('http://127.0.0.1:8080');
    return Array.from(withLoopback);
  }
  return result;
}

export function loadConfig(): AppConfig {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  const port = Number(process.env.PORT ?? 3001);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT value: ${process.env.PORT}`);
  }

  const jwtSecret =
    process.env.JWT_SECRET && process.env.JWT_SECRET.trim().length >= 16
      ? process.env.JWT_SECRET.trim()
      : 'krikbuzz-local-dev-secret-change-in-production-min-32-chars';

  const simulatorIntervalMs = Math.max(
    500,
    Number(process.env.SIMULATOR_INTERVAL_MS ?? 2500) || 2500,
  );
  const demoOvers = Math.max(2, Math.min(50, Number(process.env.DEMO_OVERS ?? 10) || 10));
  const aiDailyBudgetUsd = Math.max(0, Number(process.env.AI_DAILY_BUDGET_USD ?? 1) || 0);

  return {
    port,
    nodeEnv,
    instanceId: process.env.INSTANCE_ID?.trim() || `api-${process.pid}`,
    allowedOrigins: parseAllowedOrigins(process.env.ALLOWED_ORIGINS, nodeEnv),
    jwtSecret,
    accessTokenTtlSec: Number(process.env.ACCESS_TOKEN_TTL_SEC ?? 900) || 900,
    refreshTokenTtlSec: Number(process.env.REFRESH_TOKEN_TTL_SEC ?? 60 * 60 * 24 * 7) || 604800,
    databaseUrl: process.env.DATABASE_URL?.trim() || null,
    databasePath: process.env.DATABASE_PATH?.trim() || resolve(currentDir, '../../../data/krikbuzz.db'),
    redisUrl: process.env.REDIS_URL?.trim() || null,
    enableSimulator: (process.env.ENABLE_SIMULATOR ?? 'true').toLowerCase() !== 'false',
    simulatorIntervalMs,
    demoOvers,
    adminEmail: (process.env.ADMIN_EMAIL?.trim() || 'admin@krikbuzz.live').toLowerCase(),
    adminPassword: process.env.ADMIN_PASSWORD?.trim() || 'Admin@123',
    cricketApiKey: process.env.CRICKET_API_KEY?.trim() || null,
    cricketApiBaseUrl: (process.env.CRICKET_API_BASE_URL?.trim() || 'https://api.cricapi.com/v1').replace(/\/+$/, ''),
    geminiApiKey: process.env.GEMINI_API_KEY?.trim() || null,
    geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    aiDailyBudgetUsd,
  };
}

export const config: AppConfig = loadConfig();
