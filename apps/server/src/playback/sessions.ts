import { randomUUID } from 'node:crypto';
import type { RootFolderModule } from '@mediarr/shared';
import type { Conversion } from './conversions.js';
import type { SubtitleSource } from './tracks.js';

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
 * Each holds an open file, so the one without data for longest makes room.
 */
const MAX_STREAMS_PER_SESSION = 6;
/**
 * Over all sessions of a user: each stream also holds a few megabytes. Enough
 * for some films at once, on several devices.
 */
const MAX_STREAMS_PER_USER = 12;

export interface PlaybackSource {
  userId: string;
  moduleId: RootFolderModule;
  /** As stored, to be checked again each time; never leaves the server. */
  path: string;
  /** The version of the file that the player was told about. */
  size: number;
  modifiedAt: Date;
  contentType: string;
  /** For a title that does not play as it is (issue #609); ends with the session. */
  conversion?: Conversion;
  /** The subtitles that are text, by the id that the player knows (issue #611). */
  subtitles: ReadonlyMap<string, SubtitleSource>;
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
  /** Null as well for a session that plays the file as it is. */
  conversion(id: string, userId: string): { source: PlaybackSource; conversion: Conversion } | null;
}

interface Session {
  source: PlaybackSource;
  timer: NodeJS.Timeout;
}

interface OpenStream {
  session: Session;
  controller: AbortController;
}

export function createPlaybackSessions({
  idleMs = IDLE_MS,
  maxPerUser = MAX_SESSIONS_PER_USER,
  maxStreams = MAX_STREAMS_PER_SESSION,
  maxStreamsPerUser = MAX_STREAMS_PER_USER,
}: {
  idleMs?: number;
  maxPerUser?: number;
  maxStreams?: number;
  maxStreamsPerUser?: number;
} = {}): PlaybackSessions {
  /** The one that was used last comes last. */
  const sessions = new Map<string, Session>();
  /** Of all sessions. The one that delivered data last comes last. */
  const streams = new Set<OpenStream>();

  function stop(stream: OpenStream): void {
    streams.delete(stream);
    stream.controller.abort();
  }

  /** Leaves room for one more stream among those that `counts` picks. */
  function makeRoom(limit: number, counts: (stream: OpenStream) => boolean): void {
    const open = [...streams].filter(counts);
    for (const stream of open.slice(0, Math.max(0, open.length - limit + 1))) stop(stream);
  }

  function remove(id: string): void {
    const session = sessions.get(id);
    if (session === undefined) return;
    sessions.delete(id);
    clearTimeout(session.timer);
    session.source.conversion?.stop();
    for (const stream of [...streams]) if (stream.session === session) stop(stream);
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
      sessions.set(id, { source, timer });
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

    conversion(id, userId) {
      const session = find(id, userId);
      if (session?.source.conversion === undefined) return null;
      use(id, session);
      return { source: session.source, conversion: session.source.conversion };
    },

    openStream(id, userId) {
      const session = find(id, userId);
      if (session === null) return null;
      use(id, session);
      makeRoom(maxStreams, (stream) => stream.session === session);
      makeRoom(maxStreamsPerUser, (stream) => stream.session.source.userId === userId);
      const controller = new AbortController();
      const stream: OpenStream = { session, controller };
      streams.add(stream);
      return {
        source: session.source,
        signal: controller.signal,
        stop: () => stop(stream),
        active() {
          use(id, session);
          // A stream may still deliver a last piece after it was stopped.
          if (streams.delete(stream)) streams.add(stream);
        },
        close: () => void streams.delete(stream),
      };
    },
  };
}
