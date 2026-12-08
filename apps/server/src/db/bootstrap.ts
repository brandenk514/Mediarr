import bcrypt from 'bcryptjs';
import { sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ServerConfig } from '../config.js';
import type { Logger } from '../lib/logger.js';

/**
 * Creates the first admin user from ADMIN_USERNAME / ADMIN_PASSWORD when the
 * users table is empty. Skipped (with a warning) when no users exist but the
 * environment variables are not set.
 */
export async function bootstrapAdminUser(
  db: MediarrDb,
  config: ServerConfig,
  logger: Logger,
): Promise<void> {
  const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(schema.users);
  if (row && row.count > 0) return;

  if (!config.adminUsername || !config.adminPassword) {
    logger.warn(
      'No users exist. Set ADMIN_USERNAME and ADMIN_PASSWORD to create the first admin account.',
    );
    return;
  }

  const passwordHash = await bcrypt.hash(config.adminPassword, 10);
  await db
    .insert(schema.users)
    .values({ username: config.adminUsername, passwordHash, role: 'admin' });
  logger.warn(
    'Created initial admin user from environment variables. Sign in and rotate the password.',
  );
}