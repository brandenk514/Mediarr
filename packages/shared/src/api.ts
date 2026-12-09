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

export const MEDIA_SERVER_TYPE = z.enum(['plex', 'jellyfin']);
export type MediaServerType = z.infer<typeof MEDIA_SERVER_TYPE>;

/** `message` is always a static reason code, never a response body or URL. */
export const MEDIA_SERVER_TEST_RESULT = z.object({
  ok: z.boolean(),
  serverName: z.string().optional(),
  version: z.string().optional(),
  message: z.string().optional(),
});
export type MediaServerTestResult = z.infer<typeof MEDIA_SERVER_TEST_RESULT>;

/** The last probe outcome persisted for a server, stamped with when. */
export const MEDIA_SERVER_HEALTH = MEDIA_SERVER_TEST_RESULT.extend({
  checkedAt: z.string(),
});
export type MediaServerHealth = z.infer<typeof MEDIA_SERVER_HEALTH>;

/** Never carries the credential — only the fact that one is configured. */
export const MEDIA_SERVER_DTO = z.object({
  id: z.string(),
  name: z.string(),
  type: MEDIA_SERVER_TYPE,
  url: z.string(),
  createdAt: z.string(),
  /** Last health-check outcome, or null when never checked. */
  health: MEDIA_SERVER_HEALTH.nullable(),
});
export type MediaServerDto = z.infer<typeof MEDIA_SERVER_DTO>;

/**
 * Add/edit request. Plex requires `token` (X-Plex-Token). Jellyfin requires
 * either `token` (API key) or `username` + `password`, which the server
 * exchanges for an API token at save time — only the token is ever stored.
 * On edit, omitting all credential fields keeps the stored credential.
 */
export const MEDIA_SERVER_REQUEST = z.object({
  name: z.string().min(1).max(100),
  type: MEDIA_SERVER_TYPE,
  url: z.url(),
  token: z.string().min(1).max(4096).optional(),
  username: z.string().min(1).max(100).optional(),
  password: z.string().min(1).max(1024).optional(),
});
export type MediaServerRequest = z.infer<typeof MEDIA_SERVER_REQUEST>;

export const ERROR_RESPONSE = z.object({
  error: z.string(),
  message: z.string().optional(),
});
export type ErrorResponse = z.infer<typeof ERROR_RESPONSE>;