import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { UserDto } from '@mediarr/shared';
import type { SessionStore } from './sessions.js';
import { createSession, readAuthEpoch } from './sessions.js';

export function toUserDto(user: typeof schema.users.$inferSelect): UserDto {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt.toISOString(),
  };
}

/**
 * Verifies credentials and, on success, creates a Redis-backed session.
 * Returns null for unknown users and wrong passwords alike so callers can't
 * enumerate valid usernames.
 */
export async function loginUser(
  db: MediarrDb,
  store: SessionStore,
  username: string,
  password: string,
): Promise<{ token: string; user: UserDto } | null> {
  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.username, username))
    .limit(1);
  if (!user) return null;

  const passwordMatches = await bcrypt.compare(password, user.passwordHash);
  if (!passwordMatches) return null;

  // Stamp the session with the user's current auth epoch so a later bump
  // (password change, role change, user delete) invalidates it (issue #16).
  const epoch = await readAuthEpoch(store, user.id);
  const { token } = await createSession(store, {
    userId: user.id,
    username: user.username,
    role: user.role,
    epoch,
  });
  return { token, user: toUserDto(user) };
}