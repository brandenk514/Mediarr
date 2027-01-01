import bcrypt from 'bcryptjs';
import type {
  ChangePasswordRequest,
  ChangeRoleRequest,
  CreateUserRequest,
  SetUserPasswordRequest,
  UserDto,
} from '@mediarr/shared';
import { toUserDto } from '../auth/service.js';
import type { SessionData, SessionStore } from '../auth/sessions.js';
import { bumpAuthEpoch, restampSession } from '../auth/sessions.js';
import type { UnfinishedSignOuts } from '../auth/unfinished-sign-outs.js';
import type { Logger } from '../lib/logger.js';
import { evenWithoutRedis } from '../lib/redis.js';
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
  /** Keeps a sign-out that Redis did not answer, in case of a restart. */
  signOuts: Pick<UnfinishedSignOuts, 'addUser'>;
  logger?: Pick<Logger, 'warn'>;
}

/** Where a change was made: that device stays signed in, if it is the user's own. */
export interface ActingDevice {
  token: string;
  session: SessionData;
}

export interface UserService {
  list(): Promise<UserDto[]>;
  get(id: string): Promise<UserDto | null>;
  create(request: CreateUserRequest): Promise<UserDto>;
  changeRole(id: string, request: ChangeRoleRequest, acting?: ActingDevice): Promise<UserDto>;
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
  /**
   * An admin sets someone else's password (issue #599), confirmed with the
   * admin's own. Signs that user out everywhere; their API tokens stay.
   */
  setPassword(id: string, actingUserId: string, request: SetUserPasswordRequest): Promise<UserDto>;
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
  /**
   * Signs a user out everywhere except on the device that stays. Comes after a
   * change that is already stored, so it does not fail without Redis: nobody
   * gets in meanwhile, and both writes come first once it is back. They are sent
   * together for that, or the device that stays would be signed out as well.
   * A restart before that loses both: then every device is signed out.
   */
  async function endSessions(userId: string, staying?: ActingDevice): Promise<void> {
    const epoch = String(Date.now());
    const writes: Promise<unknown>[] = [bumpAuthEpoch(deps.sessionStore, userId, epoch)];
    if (staying) {
      writes.push(restampSession(deps.sessionStore, staying.token, staying.session, epoch));
    }
    await evenWithoutRedis(Promise.all(writes), async () => {
      deps.logger?.warn({ userId }, 'Redis does not answer: sessions end once it is back');
      await deps.signOuts.addUser(userId, epoch);
    });
  }

  return {
    async list() {
      const rows = await deps.userStore.list();
      return rows.map(toUserDto);
    },

    async get(id) {
      const row = await deps.userStore.getById(id);
      return row ? toUserDto(row) : null;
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

    async changeRole(id, request, acting) {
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
      // Whose session it is goes by the stored row, not by the id that was asked
      // for, so no user-controlled value decides whether one is rewritten
      // (issue #53 review finding, CodeQL #18).
      const isOwn = acting?.session.userId === row.id;
      await endSessions(
        row.id,
        acting && isOwn
          ? { ...acting, session: { ...acting.session, role: row.role } }
          : undefined,
      );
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
      await endSessions(id);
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
      // Every other device is signed out; the caller's session is re-stamped
      // with the new epoch and stays signed in.
      await endSessions(userId, { token, session });
    },

    async setPassword(id, actingUserId, request) {
      // Their own goes through changeOwnPassword, which keeps this session.
      if (id === actingUserId) {
        throw new UserError(400, 'cannot_set_own_password');
      }
      const admin = await deps.userStore.getById(actingUserId);
      if (!admin || !(await bcrypt.compare(request.adminPassword, admin.passwordHash))) {
        throw new UserError(401, 'invalid_credentials');
      }
      const passwordHash = await bcrypt.hash(request.newPassword, 10);
      const updated = await deps.userStore.updatePassword(id, passwordHash);
      if (!updated) {
        throw new UserError(404, 'not_found');
      }
      await endSessions(id);
      return toUserDto(updated);
    },
  };
}