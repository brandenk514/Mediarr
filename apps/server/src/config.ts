import { z } from 'zod';

const EnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z
    .string()
    .min(1)
    .default('postgres://mediarr:mediarr@localhost:5432/mediarr'),
  REDIS_URL: z.string().min(1).default('redis://localhost:6379'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().min(1).default(10),
  LOGIN_RATE_LIMIT_WINDOW_SECONDS: z.coerce.number().int().min(10).default(900),
  // Escalating username lockout (issue #15): the first attempt beyond
  // LOGIN_RATE_LIMIT_MAX waits this long, each further attempt doubles it,
  // capped at LOGIN_LOCKOUT_MAX_SECONDS.
  LOGIN_LOCKOUT_BASE_SECONDS: z.coerce.number().int().min(1).default(60),
  LOGIN_LOCKOUT_MAX_SECONDS: z.coerce.number().int().min(1).default(3600),
  ADMIN_USERNAME: z.string().min(3).max(64).optional(),
  ADMIN_PASSWORD: z.string().min(8).max(1024).optional(),
  // 32-byte key as hex, used to encrypt stored media-server credentials (M2).
  CREDENTIAL_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'CREDENTIAL_KEY must be 64 hex characters (openssl rand -hex 32)')
    .optional(),
  // TMDB API key (v3 key or v4 read token) for TV metadata lookups
  // (issue #23). Optional: without it the TV module's metadata routes answer
  // provider_not_configured. An empty value counts as unset — compose always
  // exports the variable.
  TMDB_API_KEY: z.preprocess(
    (value) => (typeof value === 'string' && value.trim() === '' ? undefined : value),
    z.string().trim().min(1).max(256).optional(),
  ),
});

export interface ServerConfig {
  nodeEnv: 'development' | 'production' | 'test';
  port: number;
  databaseUrl: string;
  redisUrl: string;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace';
  loginRateLimitMax: number;
  loginRateLimitWindowSeconds: number;
  loginLockoutBaseSeconds: number;
  loginLockoutMaxSeconds: number;
  adminUsername?: string;
  adminPassword?: string;
  credentialKey?: string;
  tmdbApiKey?: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.safeParse(env);
  if (!parsed.success) {
    // Deliberately static: validation errors derived from env values can carry
    // secrets (connection strings, credentials) into logs. The variable names
    // are documented in README.md instead.
    throw new Error('Invalid environment configuration — see the configuration table in README.md');
  }
  const e = parsed.data;
  return {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    databaseUrl: e.DATABASE_URL,
    redisUrl: e.REDIS_URL,
    logLevel: e.LOG_LEVEL,
    loginRateLimitMax: e.LOGIN_RATE_LIMIT_MAX,
    loginRateLimitWindowSeconds: e.LOGIN_RATE_LIMIT_WINDOW_SECONDS,
    loginLockoutBaseSeconds: e.LOGIN_LOCKOUT_BASE_SECONDS,
    loginLockoutMaxSeconds: e.LOGIN_LOCKOUT_MAX_SECONDS,
    adminUsername: e.ADMIN_USERNAME,
    adminPassword: e.ADMIN_PASSWORD,
    credentialKey: e.CREDENTIAL_KEY,
    tmdbApiKey: e.TMDB_API_KEY,
  };
}