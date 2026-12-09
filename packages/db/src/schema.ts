import { pgEnum, pgTable, jsonb, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['admin', 'user']);
export const mediaServerTypeEnum = pgEnum('media_server_type', ['plex', 'jellyfin']);

export const users = pgTable('users', {
  id: uuid('id').primaryKey().defaultRandom(),
  username: text('username').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: userRoleEnum('role').notNull().default('user'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

// Populated in M2 (Plex & Jellyfin integration). Credentials are stored as
// AES-256-GCM ciphertext (base64, see apps/server/src/lib/crypto.ts).
export const mediaServers = pgTable('media_servers', {
  id: uuid('id').primaryKey().defaultRandom(),
  name: text('name').notNull(),
  type: mediaServerTypeEnum('type').notNull(),
  url: text('url').notNull(),
  credential: text('credential'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  // Last health-check outcome (MEDIA_SERVER_HEALTH shape from @mediarr/shared),
  // null until the first check runs. Written by the media-server.health job.
  health: jsonb('health'),
});

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});