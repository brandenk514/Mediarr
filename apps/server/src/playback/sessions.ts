import { randomUUID } from 'node:crypto';
import type { RootFolderModule } from '@mediarr/shared';

/**
 * Who is playing what (issue #606). Kept in memory: a restart ends every
 * stream anyway, and the player then starts a new session.
 */

/** Three missed keep-alives, and some time for a computer that wakes up. */
const IDLE_MS = 5 * 60_000;
/** Far more than one person plays at once; keeps a broken client from piling them up. */
const MAX_SESSIONS_PER_USER = 20;
/**
 * A player that seeks opens a new request, and may leave the old one waiting.
 * Each holds an open file, so the oldest makes room.
 */
const MAX_STREAMS_PER_SESSION = 6;

export interface PlaybackSource {
  userId: string;
  moduleId: RootFolderModule;
  /** As stored, to be checked again each time; never leaves the server. */
  path: string;
  /** The version of the file that the player was told about. */
  size: number;
  modifiedAt: Date;
  contentType: string;
}

export interface PlaybackStream {
  source: PlaybackSource;
  /** Aborted when the stream has to stop. */
  signal: AbortSignal;
  stop(): void;
  /** Data is flowing, so somebody still uses the session. */
  active(): void;
  /** To be called when the request is over. */
  close(): void;
}

/** For everyone but the user who started it, a session does not exist. */
export interface PlaybackSessions {
  start(source: PlaybackSource): string;
  /** False when there is no such session. */
  keepAlive(id: string, userId: string): boolean;
  /** Stops its streams too. False when there is no such session. */
  end(id: string, userId: string): boolean;
  openStream(id: string, userId: string): PlaybackStream | null;
}

interface Session {
  source: PlaybackSource;
  streams: Set<AbortController>;
  timer: NodeJS.Timeout;
}

export function createPlaybackSessions({
  idleMs = IDLE_MS,
  maxPerUser = MAX_SESSIONS_PER_USER,
  maxStreams = MAX_STREAMS_PER_SESSION,
}: { idleMs?: number; maxPerUser?: number; maxStreams?: number } = {}): PlaybackSessions {
  /** The one that was used last comes last. */
  const sessions = new Map<string, Session>();

  function remove(id: string): void {
    const session = sessions.get(id);
    if (session === undefined) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    for (const stream of session.streams) stream.abort();
  }

  function use(id: string, session: Session): void {
    // A stream may still deliver a last piece after its session has ended.
    if (sessions.get(id) !== session) return;
    session.timer.refresh();
    sessions.delete(id);
    sessions.set(id, session);
  }

  function find(id: string, userId: string): Session | null {
    const session = sessions.get(id);
    return session?.source.userId === userId ? session : null;
  }

  return {
    start(source) {
      const own = [...sessions].filter(([, session]) => session.source.userId === source.userId);
      for (const [id] of own.slice(0, Math.max(0, own.length - maxPerUser + 1))) remove(id);
      const id = randomUUID();
      const timer = setTimeout(() => remove(id), idleMs);
      timer.unref();
      sessions.set(id, { source, streams: new Set(), timer });
      return id;
    },

    keepAlive(id, userId) {
      const session = find(id, userId);
      if (session === null) return false;
      use(id, session);
      return true;
    },

    end(id, userId) {
      if (find(id, userId) === null) return false;
      remove(id);
      return true;
    },

    openStream(id, userId) {
      const session = find(id, userId);
      if (session === null) return null;
      use(id, session);
      const controller = new AbortController();
      const [oldest] = session.streams;
      if (oldest !== undefined && session.streams.size >= maxStreams) {
        session.streams.delete(oldest);
        oldest.abort();
      }
      session.streams.add(controller);
      return {
        source: session.source,
        signal: controller.signal,
        stop: () => controller.abort(),
        active: () => use(id, session),
        close: () => void session.streams.delete(controller),
      };
    },
  };
}
