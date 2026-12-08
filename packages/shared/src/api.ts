import { z } from 'zod';

export const API_PREFIX = '/api/v1';
export const SESSION_COOKIE = 'mediarr_session';
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 7;

export const USER_ROLE = z.enum(['admin', 'user']);

export const HEALTH_RESPONSE = z.object({
  status: z.enum(['ok', 'degraded']),
  version: z.string(),
  uptimeSeconds: z.number(),
  checks: z.object({
    database: z.enum(['up', 'down']),
    redis: z.enum(['up', 'down']),
  }),
});
export type HealthResponse = z.infer<typeof HEALTH_RESPONSE>;

export const LOGIN_REQUEST = z.object({
  username: z.string().min(1).max(64),
  password: z.string().min(1).max(1024),
});
export type LoginRequest = z.infer<typeof LOGIN_REQUEST>;

export const USER_DTO = z.object({
  id: z.string(),
  username: z.string(),
  role: USER_ROLE,
  createdAt: z.string(),
});
export type UserDto = z.infer<typeof USER_DTO>;

export const MODULE_DTO = z.object({
  id: z.string(),
  name: z.string(),
  version: z.string(),
  description: z.string(),
  path: z.string(),
});
export type ModuleDto = z.infer<typeof MODULE_DTO>;

export const ERROR_RESPONSE = z.object({
  error: z.string(),
  message: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ERROR_RESPONSE>;