import {
  pgEnum,
  pgTable,
  index,
  integer,
  jsonb,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';

export const userRoleEnum = pgEnum('user_role', ['admin', 'user']);
export const mediaServerTypeEnum = pgEnum('media_server_type', ['plex', 'jellyfin']);
export const mediaLibrarySyncStateEnum = pgEnum('media_library_sync_state', [
  'idle',
  'syncing',
  'error',
]);
// Mirrors ROOT_FOLDER_MODULE from @mediarr/shared (issue #22); keep in sync.
export const rootFolderModuleEnum = pgEnum('root_folder_module', ['tv', 'movies', 'music', 'books']);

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

// One row per library/section discovered on a media server (issue #20).
// contentType keeps the raw server value; moduleId is the mapped Mediarr
// module id ('tv', 'movies', ...) or null when no module matches.
export const mediaLibraries = pgTable(
  'media_libraries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaServerId: uuid('media_server_id')
      .notNull()
      .references(() => mediaServers.id, { onDelete: 'cascade' }),
    // Server-stable identifier: Plex section key / Jellyfin virtual-folder id.
    externalId: text('external_id').notNull(),
    contentType: text('content_type').notNull(),
    moduleId: text('module_id'),
    name: text('name').notNull(),
    // Jellyfin folder locations; null for Plex.
    path: text('path'),
    syncState: mediaLibrarySyncStateEnum('sync_state').notNull().default('idle'),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    // Static reason code only — never an upstream body or URL.
    lastError: text('last_error'),
    itemCount: integer('item_count').notNull().default(0),
  },
  (table) => [unique().on(table.mediaServerId, table.externalId)],
);

// Generic media items synced from media servers (issue #20). Typed per-module
// tables arrive with M3+; `details` holds the server-specific payload subset.
export const mediaItems = pgTable(
  'media_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mediaLibraryId: uuid('media_library_id')
      .notNull()
      .references(() => mediaLibraries.id, { onDelete: 'cascade' }),
    // Plex ratingKey / Jellyfin item id.
    externalId: text('external_id').notNull(),
    title: text('title').notNull(),
    sortTitle: text('sort_title'),
    contentType: text('content_type').notNull(),
    year: integer('year'),
    guid: text('guid'),
    thumbKey: text('thumb_key'),
    addedAt: timestamp('added_at', { withTimezone: true }),
    // Incremental-sync cursor source (server-side mtime).
    updatedAt: timestamp('updated_at', { withTimezone: true }),
    details: jsonb('details'),
  },
  (table) => [
    unique().on(table.mediaLibraryId, table.externalId),
    index().on(table.mediaLibraryId, table.updatedAt),
  ],
);

// Root folders: where each module's content lives (issue #22). The module
// enum mirrors ROOT_FOLDER_MODULE from @mediarr/shared; path is normalized
// and duplicates/overlaps are rejected at write time by the root-folder
// service, so the unique constraint alone suffices here.
export const rootFolders = pgTable('root_folders', {
  id: uuid('id').primaryKey().defaultRandom(),
  moduleId: rootFolderModuleEnum('module_id').notNull(),
  path: text('path').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const settings = pgTable('settings', {
  key: text('key').primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});