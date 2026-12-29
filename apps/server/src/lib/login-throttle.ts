import type { Request, RequestHandler, Response } from 'express';
import type { Redis } from 'ioredis';
import type { Logger } from './logger.js';

/**
 * Login throttling (issue #15): Redis-backed fixed-window counters per
 * client IP and per targeted username, plus an escalating lockout on the
 * username so sustained guessing meets exponentially longer waits. The
 * store is a minimal interface (same pattern as SessionStore in
 * auth/sessions.ts) so the decision logic is testable without a live
 * Redis; counters survive server restarts, unlike the old in-memory
 * express-rate-limit setup this replaces.
 */

const IP_KEY_PREFIX = 'login-throttle:ip:';
const USER_KEY_PREFIX = 'login-throttle:user:';
const LOCK_KEY_PREFIX = 'login-throttle:lock:';
/** Per username, how many of an address's counted attempts were aimed at it. */
const ADDRESSES_KEY_PREFIX = 'login-throttle:addresses:';
// Apart from the sign-in keys, which anyone can fill by typing a username.
const CONFIRM_KEY_PREFIX = 'password-confirm:user:';
const CONFIRM_LOCK_KEY_PREFIX = 'password-confirm:lock:';

/**
 * Increments a counter and gives it the window TTL if it has none. As one
 * script, the key can't expire or be deleted between the two steps, and a
 * counter that somehow lost its TTL gets one back on the next attempt. An
 * existing TTL is never extended: the window is fixed.
 */
const INCR_WITH_TTL_SCRIPT = `
local count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return count
`;

/**
 * Decrements only a counter that exists and is above zero. A plain DECR would
 * create a missing key at -1 with no TTL, and a separate GET would race the
 * window expiring, so the check and the decrement run as one script. DECR
 * leaves the key's TTL alone.
 */
const DECR_IF_POSITIVE_SCRIPT = `
if tonumber(redis.call('GET', KEYS[1]) or '0') > 0 then
  redis.call('DECR', KEYS[1])
end
return 0
`;

/** Counts an attempt per address in a hash; its window is fixed, as above. */
const NOTE_ADDRESS_SCRIPT = `
redis.call('HINCRBY', KEYS[1], ARGV[1], 1)
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return 0
`;

/**
 * Takes attempts off a counter, never below zero. Attempts past the limit were
 * refused without checking a password, so they are dropped first. DECRBY
 * leaves the key's TTL alone.
 */
const REFUND_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count > 0 then
  local left = math.max(0, math.min(count, tonumber(ARGV[2])) - tonumber(ARGV[1]))
  redis.call('DECRBY', KEYS[1], count - left)
end
return 0
`;

export interface LoginThrottleStore {
  /**
   * Increments a counter, arming the window TTL when it has none. Must not
   * extend a TTL that is already running. Returns the new count.
   */
  incr(key: string, windowSeconds: number): Promise<number>;
  /**
   * Takes one off a counter without touching its TTL. Must do nothing when
   * the key is absent (its window expired) or already at zero.
   */
  decr(key: string): Promise<void>;
  /** Counts one attempt from an address, under a key of its own. */
  noteAddress(key: string, ip: string, windowSeconds: number): Promise<void>;
  /** What noteAddress counted, per address; empty when the key is absent. */
  addresses(key: string): Promise<Record<string, string>>;
  /** Caps a counter at `limit`, then takes `amount` off it; not below zero. */
  refund(key: string, amount: number, limit: number): Promise<void>;
  /** Remaining TTL in seconds; -2 when the key is absent, -1 when persistent. */
  ttl(key: string): Promise<number>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  del(key: string): Promise<void>;
}

export function createRedisLoginThrottleStore(redis: Redis): LoginThrottleStore {
  return {
    async incr(key, windowSeconds) {
      return Number(await redis.eval(INCR_WITH_TTL_SCRIPT, 1, key, windowSeconds));
    },
    async decr(key) {
      await redis.eval(DECR_IF_POSITIVE_SCRIPT, 1, key);
    },
    async noteAddress(key, ip, windowSeconds) {
      await redis.eval(NOTE_ADDRESS_SCRIPT, 1, key, ip, windowSeconds);
    },
    async addresses(key) {
      return redis.hgetall(key);
    },
    async refund(key, amount, limit) {
      await redis.eval(REFUND_SCRIPT, 1, key, amount, limit);
    },
    async ttl(key) {
      return redis.ttl(key);
    },
    async set(key, value, ttlSeconds) {
      await redis.set(key, value, 'EX', ttlSeconds);
    },
    async del(key) {
      await redis.del(key);
    },
  };
}

export interface LoginThrottleOptions {
  windowSeconds: number;
  maxAttempts: number;
  lockoutBaseSeconds: number;
  lockoutMaxSeconds: number;
}

export interface LoginIdentity {
  ip: string;
  username: string;
}

export interface ThrottleDecision {
  allowed: boolean;
  /**
   * Seconds until an attempt can be accepted again; surfaced as the
   * Retry-After header.
   */
  retryAfterSeconds?: number;
  /** Which counter tripped; for logging only. */
  scope?: 'ip' | 'username';
}

function ipKey(ip: string): string {
  return `${IP_KEY_PREFIX}${ip}`;
}

/** The two keys that limit guesses at one account's password. */
interface AccountKeys {
  count: string;
  lock: string;
}

function addressesKey(username: string): string {
  return `${ADDRESSES_KEY_PREFIX}${username}`;
}

function signInKeys(username: string): AccountKeys {
  return { count: `${USER_KEY_PREFIX}${username}`, lock: `${LOCK_KEY_PREFIX}${username}` };
}

function confirmKeys(userId: string): AccountKeys {
  return { count: `${CONFIRM_KEY_PREFIX}${userId}`, lock: `${CONFIRM_LOCK_KEY_PREFIX}${userId}` };
}

/**
 * Escalating lockout: the first attempt beyond the limit waits
 * lockoutBaseSeconds, each further attempt doubles it, capped at
 * lockoutMaxSeconds. The exponent is capped so absurd counter values
 * cannot produce Infinity arithmetic.
 */
export function lockoutSeconds(options: LoginThrottleOptions, attemptsBeyondLimit: number): number {
  const exponent = Math.min(Math.max(0, attemptsBeyondLimit - 1), 32);
  const seconds = options.lockoutBaseSeconds * 2 ** exponent;
  return Math.min(seconds, options.lockoutMaxSeconds);
}

/**
 * How long a locked-out account really has to wait. The lock can lapse while
 * the counter's window is still running, and an attempt made then is refused
 * and doubles the lock, so the wait is whichever of the two ends last.
 */
async function accountWaitSeconds(
  store: LoginThrottleStore,
  keys: AccountKeys,
  lockSeconds: number,
): Promise<number> {
  return Math.max(lockSeconds, await store.ttl(keys.count));
}

/** The refusal while the account is locked; null when it is not. */
async function checkAccountLock(
  store: LoginThrottleStore,
  options: LoginThrottleOptions,
  keys: AccountKeys,
): Promise<ThrottleDecision | null> {
  const lockedTtl = await store.ttl(keys.lock);
  if (lockedTtl === -2) return null;
  return {
    allowed: false,
    scope: 'username',
    retryAfterSeconds: await accountWaitSeconds(
      store,
      keys,
      lockedTtl > 0 ? lockedTtl : options.lockoutMaxSeconds,
    ),
  };
}

/** Counts an attempt against the account, and locks it past the limit. */
async function countAccountAttempt(
  store: LoginThrottleStore,
  options: LoginThrottleOptions,
  keys: AccountKeys,
): Promise<ThrottleDecision> {
  const attempts = await store.incr(keys.count, options.windowSeconds);
  if (attempts <= options.maxAttempts) return { allowed: true };
  const seconds = lockoutSeconds(options, attempts - options.maxAttempts);
  await store.set(keys.lock, '1', seconds);
  return {
    allowed: false,
    scope: 'username',
    retryAfterSeconds: await accountWaitSeconds(store, keys, seconds),
  };
}

async function clearAccount(store: LoginThrottleStore, keys: AccountKeys): Promise<void> {
  await store.del(keys.count);
  await store.del(keys.lock);
}

export async function checkLoginThrottle(
  store: LoginThrottleStore,
  options: LoginThrottleOptions,
  identity: LoginIdentity,
): Promise<ThrottleDecision> {
  const keys = signInKeys(identity.username);
  const locked = await checkAccountLock(store, options, keys);
  if (locked) return locked;

  const ipAttempts = await store.incr(ipKey(identity.ip), options.windowSeconds);
  if (ipAttempts > options.maxAttempts) {
    const remaining = await store.ttl(ipKey(identity.ip));
    return {
      allowed: false,
      scope: 'ip',
      retryAfterSeconds: remaining > 0 ? remaining : options.windowSeconds,
    };
  }

  await store.noteAddress(addressesKey(identity.username), identity.ip, options.windowSeconds);
  return countAccountAttempt(store, options, keys);
}

/**
 * A successful login clears the account's counter and lock, so bursts of
 * typos don't accumulate against it. The IP counter only gets this attempt's
 * own increment back: successful logins never add up to a throttled address,
 * but failures against other usernames stay counted. Clearing it would let
 * anyone with one valid account reset the limit and keep guessing.
 */
export async function recordLoginSuccess(
  store: LoginThrottleStore,
  identity: LoginIdentity,
): Promise<void> {
  await store.decr(ipKey(identity.ip));
  await clearAccount(store, signInKeys(identity.username));
  await store.del(addressesKey(identity.username));
}

/**
 * Forgets the failed sign-ins of a user whose password was just replaced. That
 * includes their share of the IP counters: someone guessing at home reaches
 * the IP limit first, and would stay locked out with the right password.
 * Attempts from those addresses at other usernames stay counted.
 */
export async function forgiveLoginFailures(
  store: LoginThrottleStore,
  options: LoginThrottleOptions,
  username: string,
): Promise<void> {
  const key = addressesKey(username);
  for (const [ip, attempts] of Object.entries(await store.addresses(key))) {
    await store.refund(ipKey(ip), Number(attempts), options.maxAttempts);
  }
  await store.del(key);
  await clearAccount(store, signInKeys(username));
}

/**
 * Username a login attempt targets, for the per-account counter. Case is
 * preserved because accounts are case-sensitive (`Admin` and `admin` can both
 * exist): folding it would let a login as one reset the other's counters.
 */
export function loginUserKey(req: Request): string {
  const body = req.body as { username?: unknown } | undefined;
  const username = typeof body?.username === 'string' ? body.username : 'unknown';
  return username.slice(0, 64);
}

export function loginIdentity(req: Request): LoginIdentity {
  return { ip: req.ip ?? 'unknown', username: loginUserKey(req) };
}

export interface LoginThrottleDeps {
  store: LoginThrottleStore;
  options: LoginThrottleOptions;
  logger: Logger;
}

export interface LoginThrottle {
  /**
   * Express middleware: answers throttled attempts with 429 + Retry-After.
   * Only POST requests count as attempts.
   */
  middleware: RequestHandler;
  /** Clears the username counters and uncounts the attempt for the IP. */
  recordSuccess(identity: LoginIdentity): Promise<void>;
  /**
   * Counts one attempt by a signed-in user to confirm their own password
   * (issue #599). False when it was refused: the answer (429 + Retry-After)
   * has then been sent. Counted per user and apart from sign-in, so nobody
   * without a session can use it up. There is no IP counter: a session can
   * only guess at its own user.
   */
  allowConfirmation(who: ConfirmingUser, res: Response): Promise<boolean>;
  /** The password was right: clears that user's confirmation counters. */
  recordConfirmation(who: ConfirmingUser): Promise<void>;
  /**
   * Lets a user in again whose password was just replaced: guesses at the old
   * one no longer count.
   */
  clearUser(user: { id: string; username: string }): Promise<void>;
}

/** The signed-in user who confirms a password; the rest is for the log. */
export interface ConfirmingUser {
  userId: string;
  username: string;
  ip: string;
}

export function confirmingUser(
  req: Request,
  session: { userId: string; username: string },
): ConfirmingUser {
  return { userId: session.userId, username: session.username, ip: req.ip ?? 'unknown' };
}

export function createLoginThrottle(deps: LoginThrottleDeps): LoginThrottle {
  function refuse(
    decision: ThrottleDecision,
    who: { ip: string; username: string },
    res: Response,
    message: string,
  ): void {
    deps.logger.warn(
      {
        ip: who.ip,
        username: who.username,
        scope: decision.scope,
        retryAfterSeconds: decision.retryAfterSeconds,
      },
      message,
    );
    if (decision.retryAfterSeconds !== undefined) {
      res.set('Retry-After', String(decision.retryAfterSeconds));
    }
    res.status(429).json({ error: 'rate_limited' });
  }

  return {
    // Express 5 forwards rejections from async middleware to the error handler.
    middleware: async (req, res, _next) => {
      // Login is POST-only. Counting other methods would let any web page lock
      // its visitors out with a few cross-site GETs (image tags), which
      // originGuard lets through.
      if (req.method !== 'POST') {
        _next();
        return;
      }
      const identity = loginIdentity(req);
      const decision = await checkLoginThrottle(deps.store, deps.options, identity);
      if (!decision.allowed) {
        refuse(decision, identity, res, 'Login attempt throttled');
        return;
      }
      _next();
    },
    async recordSuccess(identity) {
      await recordLoginSuccess(deps.store, identity);
    },
    async allowConfirmation(who, res) {
      const keys = confirmKeys(who.userId);
      const decision =
        (await checkAccountLock(deps.store, deps.options, keys)) ??
        (await countAccountAttempt(deps.store, deps.options, keys));
      if (decision.allowed) return true;
      refuse(decision, who, res, 'Password confirmation throttled');
      return false;
    },
    async recordConfirmation(who) {
      await clearAccount(deps.store, confirmKeys(who.userId));
    },
    async clearUser(user) {
      await forgiveLoginFailures(deps.store, deps.options, user.username);
      await clearAccount(deps.store, confirmKeys(user.id));
    },
  };
}