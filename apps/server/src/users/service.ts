import bcrypt from 'bcryptjs';
import type {
  ChangePasswordRequest,
  ChangeRoleRequest,
  CreateUserRequest,
  UserDto,
} from '@mediarr/shared';
import { toUserDto } from '../auth/service.js';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { bumpAuthEpoch, restampSession } from '../auth/sessions.js';
import type { UserRow, UserStore } from './store.js';

/** Static error codes only — never derived from user input. */
export class UserError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
    this.name = 'UserError';
  }
}

export interface UserServiceDeps {
  userStore: UserStore;
  sessionStore: SessionStore;
}

export interface UserService {
  list(): Promise<UserDto[]>;
  create(request: CreateUserRequest): Promise<UserDto>;
  changeRole(id: string, request: ChangeRoleRequest): Promise<UserDto>;
  remove(id: string, actingUserId: string): Promise<void>;
  /**
   * Verifies the current password, re-hashes and stores the new one, bumps
   * the user's auth epoch (invalidating every other device) and re-stamps
   * the caller's own session so it stays signed in.
   */
  changeOwnPassword(
    userId: string,
    token: string,
    session: SessionData,
    request: ChangePasswordRequest,
  ): Promise<void>;
}

/** Refuses to demote or delete the only admin, which would lock everyone out. */
async function assertNotLastAdmin(store: UserStore, target: UserRow): Promise<void> {
  if (target.role !== 'admin') return;
  const admins = (await store.list()).filter((user) => user.role === 'admin');
  if (admins.length <= 1) {
    throw new UserError(409, 'last_admin');
  }
}

export function createUserService(deps: UserServiceDeps): UserService {
  return {
    async list() {
      const rows = await deps.userStore.list();
      return rows.map(toUserDto);
    },

    async create(request) {
      const existing = await deps.userStore.getByUsername(request.username);
      if (existing) {
        throw new UserError(409, 'username_conflict');
      }
      const passwordHash = await bcrypt.hash(request.password, 10);
      const row = await deps.userStore.insert({
        username: request.username,
        passwordHash,
        role: request.role,
      });
      return toUserDto(row);
    },

    async changeRole(id, request) {
      const target = await deps.userStore.getById(id);
      if (!target) {
        throw new UserError(404, 'not_found');
      }
      await assertNotLastAdmin(deps.userStore, target);
      const row = await deps.userStore.updateRole(id, request.role);
      if (!row) {
        throw new UserError(404, 'not_found');
      }
      // Sessions carry the role, so the change only takes effect on re-login.
      await bumpAuthEpoch(deps.sessionStore, id);
      return toUserDto(row);
    },

    async remove(id, actingUserId) {
      if (id === actingUserId) {
        throw new UserError(400, 'cannot_delete_self');
      }
      const target = await deps.userStore.getById(id);
      if (!target) {
        throw new UserError(404, 'not_found');
      }
      await assertNotLastAdmin(deps.userStore, target);
      const removed = await deps.userStore.remove(id);
      if (!removed) {
        throw new UserError(404, 'not_found');
      }
      // Kill any sessions the deleted user still holds.
      await bumpAuthEpoch(deps.sessionStore, id);
    },

    async changeOwnPassword(userId, token, session, request) {
      const row = await deps.userStore.getById(userId);
      if (!row) {
        throw new UserError(404, 'not_found');
      }
      const matches = await bcrypt.compare(request.currentPassword, row.passwordHash);
      if (!matches) {
        throw new UserError(401, 'invalid_credentials');
      }
      const passwordHash = await bcrypt.hash(request.newPassword, 10);
      const updated = await deps.userStore.updatePassword(userId, passwordHash);
      if (!updated) {
        throw new UserError(404, 'not_found');
      }
      const epoch = await bumpAuthEpoch(deps.sessionStore, userId);
      // Every other device is signed out; the caller's session is re-stamped
      // with the new epoch and stays signed in.
      await restampSession(deps.sessionStore, token, session, epoch);
    },
  };
}