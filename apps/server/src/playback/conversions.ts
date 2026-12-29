import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { PlaybackSettings } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { MediaFileAccess, OpenMediaFile } from '../media-files/access.js';
import { runTool, startTool, ToolMissingError, type LongTool } from '../media-files/run-tool.js';
import {
  conversionArgs,
  firstPictureArgs,
  INIT_FILE,
  parseFirstPicture,
  PLAYLIST_FILE,
  segmentFile,
} from './ffmpeg-args.js';
import type { ConversionPlan } from './plan.js';
import type { SendableFile } from './send-file.js';

/* eslint-disable security/detect-non-literal-fs-filename -- inside Mediarr's own folder, under names that Mediarr gave */

/**
 * Converts titles while someone watches them (issue #609). ffmpeg writes
 * segments into a folder of the conversion. It is paused when it is far enough
 * ahead of the viewer, and what the viewer has seen is deleted, so that a
 * conversion needs little disk space however long the film is. A viewer who
 * goes elsewhere in the film gets a new conversion.
 */

export type ConversionFailure = 'conversion_failed' | 'disk_full' | 'tool_missing';

export class ConversionError extends Error {
  constructor(readonly code: ConversionFailure | 'conversion_busy' | 'conversion_folder' | 'file_changed') {
    super(code);
    this.name = 'ConversionError';
  }
}

export interface ConversionRequest {
  /** As stored; checked again before it is opened. */
  path: string;
  /** The version that the plan is about. */
  size: number;
  modifiedAt: Date;
  durationMs: number | null;
  plan: ConversionPlan;
  positionMs: number;
}

export interface ConversionFile extends SendableFile {
  close(): Promise<void>;
}

export interface Conversion {
  /** Where in the title the first segment begins. */
  readonly startMs: number;
  /**
   * The HLS playlist, once there is enough to start with; null when that takes
   * too long. Throws ConversionError when nothing more will come.
   */
  playlist(signal: AbortSignal): Promise<string | null>;
  /** Opens a file that the playlist names, for the caller to close; null for any other name. */
  open(name: string): Promise<ConversionFile | null>;
  stop(): void;
}

export interface Conversions {
  start(request: ConversionRequest): Promise<Conversion>;
  /** Ends all of them at once, for when the process exits. */
  stopAll(): void;
}

export interface ConversionsDeps {
  /** Exists, and belongs to this process alone. */
  folder: string;
  access: Pick<MediaFileAccess, 'open'>;
  settings: { get(): Promise<PlaybackSettings> };
  logger: Pick<Logger, 'warn'>;
  command?: string;
  limits?: Partial<ConversionLimits>;
}

export interface ConversionLimits {
  /** How far it works ahead of the last segment that the player asked for. */
  aheadMs: number;
  /** Always left free on the disk, which others may use too. */
  reservedBytes: number;
  /** With less for each conversion, there is no point in starting one more. */
  leastBytes: number;
  /** How long a player waits for the playlist: well inside nginx's 60 s. */
  playlistWaitMs: number;
  pollMs: number;
}

const GIGABYTE = 1024 ** 3;
const LIMITS: ConversionLimits = {
  aheadMs: 90_000,
  reservedBytes: GIGABYTE,
  leastBytes: GIGABYTE / 4,
  playlistWaitMs: 40_000,
  pollMs: 250,
};
/** It goes on when only so much of `aheadMs` is left. */
const RESUME_BELOW = 0.7;
/** The player may ask for a segment again. */
const KEPT_BEHIND = 4;
/** With fewer, the player runs dry before it asks what else there is... */
const ENOUGH_TO_START = 3;
/** ...but on a slow server, it is better than waiting. */
const LONG_ENOUGH_MS = 2_000;
const FREE_SPACE_EVERY_MS = 5_000;
const FIRST_PICTURE_TIMEOUT_MS = 30_000;
/** Files often say that they are a little longer than they are. */
const MISSING_END_MS = 30_000;
const MISSING_END_SHARE = 0.05;

interface Segment {
  durationMs: number;
  bytes: number;
}

interface Running {
  convertsPicture: boolean;
  bytes: number;
  kill(): void;
}

async function openFile(path: string): Promise<ConversionFile | null> {
  const handle = await open(path).catch((error: NodeJS.ErrnoException) => {
    // The viewer moved on, or the session ended a moment ago.
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (handle === null) return null;
  try {
    const { size, mtime } = await handle.stat();
    return {
      size,
      modifiedAt: mtime,
      read: async (target, position) =>
        (await handle.read(target, 0, target.length, position)).bytesRead,
      close: () => handle.close(),
    };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function freeBytes(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}

function sameVersion(file: OpenMediaFile, { size, modifiedAt }: ConversionRequest): boolean {
  return file.size === size && file.modifiedAt.getTime() === modifiedAt.getTime();
}

export function createConversions({
  folder,
  access,
  settings,
  logger,
  command = 'ffmpeg',
  limits: limitOverrides = {},
}: ConversionsDeps): Conversions {
  const limits = { ...LIMITS, ...limitOverrides };
  const running = new Set<Running>();
  let maxBytes = 0;
  const share = (count: number) => maxBytes / Math.max(1, count);

  /** Runs `task` with the file open. A program takes its own copy of the descriptor. */
  async function withFile<T>(
    request: ConversionRequest,
    task: (fd: number) => T | Promise<T>,
  ): Promise<T> {
    const file = await access.open(request.path);
    try {
      if (!sameVersion(file, request)) throw new ConversionError('file_changed');
      return await task(file.handle.fd);
    } finally {
      // Waits for its turn, and for a drive that is offline, so not awaited.
      file.close().catch(() => undefined);
    }
  }

  async function findStart(request: ConversionRequest): Promise<number> {
    const { plan, positionMs } = request;
    const { picture } = plan;
    // Only a picture that is kept has to begin where the file allows it.
    if (picture === null || picture.height !== null || positionMs === 0) return positionMs;
    const { stdout } = await withFile(request, (fd) =>
      runTool({
        command,
        args: firstPictureArgs(picture.track, positionMs),
        inputFd: fd,
        timeoutMs: FIRST_PICTURE_TIMEOUT_MS,
        maxOutputBytes: 100_000,
        background: false,
      }),
    );
    return parseFirstPicture(stdout) ?? positionMs;
  }

  /** Looks after a program that has started; `own` is the folder it writes to. */
  function follow(
    request: ConversionRequest,
    startMs: number,
    entry: Running,
    tool: LongTool,
    own: string,
  ): Conversion {
    const segments: Segment[] = [];
    /** Those before it are deleted. */
    let first = 0;
    /** Of the last one that the player asked for. */
    let asked = -1;
    let firstSeenAt = 0;
    let isPaused = false;
    let isStopped = false;
    let isComplete = false;
    let failure: ConversionFailure | null = null;
    let checkedSpaceAt = performance.now();
    let isPolling = false;

    function stop(): void {
      if (isStopped) return;
      isStopped = true;
      clearInterval(timer);
      running.delete(entry);
      tool.kill();
      tool.ended
        .catch(() => undefined)
        .then(() => rm(own, { recursive: true, force: true }))
        .catch(() => logger.warn('The files of a conversion could not be deleted'));
    }

    function fail(code: ConversionFailure): void {
      if (failure !== null || isStopped) return;
      failure = code;
      // Another video can have its turn; the files stay until `stop`.
      entry.convertsPicture = false;
      clearInterval(timer);
      tool.kill();
      logger.warn({ code }, 'A conversion stopped');
    }

    async function readSegments(): Promise<void> {
      const text = await readFile(join(own, PLAYLIST_FILE), 'utf8').catch(() => '');
      const durations = [...text.matchAll(/^#EXTINF:([\d.]+)/gm)].map(([, value]) => Number(value));
      for (const duration of durations.slice(segments.length)) {
        const { size } = await stat(join(own, segmentFile(segments.length)));
        if (segments.length === 0) firstSeenAt = performance.now();
        segments.push({ durationMs: duration * 1000, bytes: size });
        entry.bytes += size;
      }
    }

    /** Deletes what the viewer has seen. */
    async function tidy(): Promise<void> {
      while (first < asked - KEPT_BEHIND) {
        const number = first;
        first += 1;
        entry.bytes -= segments[number]?.bytes ?? 0; // eslint-disable-line security/detect-object-injection -- a number of our own
        await unlink(join(own, segmentFile(number))).catch(() => undefined);
      }
    }

    function keepPace(): void {
      const ahead = segments.slice(asked + 1);
      const aheadMs = ahead.reduce((sum, { durationMs }) => sum + durationMs, 0);
      const maxShare = share(running.size);
      // Without anything to go on with, it would wait for the player, and the player for it.
      const isFull = entry.bytes >= maxShare && ahead.length >= 2;
      if (!isPaused && (aheadMs >= limits.aheadMs || isFull)) {
        isPaused = true;
        tool.pause();
      } else if (isPaused && !isFull && aheadMs < limits.aheadMs * RESUME_BELOW) {
        isPaused = false;
        tool.resume();
      }
    }

    async function poll(): Promise<void> {
      if (isPolling) return;
      isPolling = true;
      try {
        await readSegments();
        await tidy();
        if (isStopped || failure !== null) return;
        keepPace();
        if (performance.now() - checkedSpaceAt >= FREE_SPACE_EVERY_MS) {
          checkedSpaceAt = performance.now();
          if ((await freeBytes(folder)) < limits.reservedBytes) fail('disk_full');
        }
      } catch (error) {
        if (!isStopped) {
          logger.warn({ err: error }, 'A conversion could not be followed');
          fail('conversion_failed');
        }
      } finally {
        isPolling = false;
      }
    }
    const timer = setInterval(() => void poll(), limits.pollMs);
    timer.unref();
    entry.kill = tool.kill;

    async function onEnd(isOk: boolean): Promise<void> {
      if (isStopped) return;
      while (isPolling) await sleep(10);
      clearInterval(timer);
      await readSegments();
      if (isOk && segments.length > 0) {
        const endMs = segments.reduce((sum, { durationMs }) => sum + durationMs, startMs);
        const missingMs = (request.durationMs ?? 0) - endMs;
        // ffmpeg takes a drive that went away, and a damaged spot, for the end of the file.
        isComplete =
          missingMs < Math.max(MISSING_END_MS, (request.durationMs ?? 0) * MISSING_END_SHARE);
      }
      if (isComplete) {
        entry.convertsPicture = false;
        return;
      }
      const isFull = (await freeBytes(folder).catch(() => 0)) < limits.reservedBytes;
      fail(isFull ? 'disk_full' : 'conversion_failed');
    }
    tool.ended.then(onEnd).catch((error: unknown) => {
      fail(error instanceof ToolMissingError ? 'tool_missing' : 'conversion_failed');
    });

    function isEnough(): boolean {
      if (segments.length === 0) return false;
      return (
        segments.length >= ENOUGH_TO_START ||
        isComplete ||
        failure !== null ||
        performance.now() - firstSeenAt >= LONG_ENOUGH_MS
      );
    }

    function text(): string {
      const longest = Math.max(...segments.map(({ durationMs }) => durationMs));
      return [
        '#EXTM3U',
        '#EXT-X-VERSION:7',
        `#EXT-X-TARGETDURATION:${Math.ceil(longest / 1000)}`,
        `#EXT-X-MEDIA-SEQUENCE:${first}`,
        '#EXT-X-INDEPENDENT-SEGMENTS',
        `#EXT-X-MAP:URI="${INIT_FILE}"`,
        ...segments.flatMap(({ durationMs }, number) =>
          number < first
            ? []
            : [`#EXTINF:${(durationMs / 1000).toFixed(6)},`, segmentFile(number)],
        ),
        ...(isComplete ? ['#EXT-X-ENDLIST'] : []),
        '',
      ].join('\n');
    }

    return {
      startMs,
      async playlist(signal) {
        const until = performance.now() + limits.playlistWaitMs;
        while (!isEnough() && failure === null && !isStopped) {
          if (signal.aborted || performance.now() >= until) return null;
          await sleep(Math.min(100, limits.pollMs));
        }
        // What is there can still be watched.
        const isUsedUp = asked >= segments.length - 1;
        if (failure !== null && isUsedUp) throw new ConversionError(failure);
        return isStopped ? null : text();
      },
      async open(name) {
        if (isStopped || segments.length === 0) return null;
        if (name === INIT_FILE) return openFile(join(own, INIT_FILE));
        const number = Number(/^(\d{1,9})\.m4s$/.exec(name)?.[1]);
        if (!(number >= first && number < segments.length)) return null;
        asked = Math.max(asked, number);
        return openFile(join(own, segmentFile(number)));
      },
      stop,
    };
  }

  return {
    async start(request) {
      const { maxVideos, maxDiskGb } = await settings.get();
      const free = await freeBytes(folder).catch(() => {
        throw new ConversionError('conversion_folder');
      });
      if (free < limits.reservedBytes + limits.leastBytes) {
        throw new ConversionError('disk_full');
      }
      maxBytes = maxDiskGb * GIGABYTE;
      const convertsPicture = (request.plan.picture?.height ?? null) !== null;
      const videos = [...running].filter((one) => one.convertsPicture).length;
      if ((convertsPicture && videos >= maxVideos) || share(running.size + 1) < limits.leastBytes) {
        throw new ConversionError('conversion_busy');
      }
      const entry: Running = { convertsPicture, bytes: 0, kill: () => undefined };
      // Before anything is awaited, or two at once would both find room.
      running.add(entry);
      const own = join(folder, randomUUID());
      try {
        const { durationMs } = request;
        // At the very end, there would be nothing left to show.
        const positionMs = Math.max(
          0,
          Math.min(request.positionMs, durationMs === null ? Infinity : durationMs - 1000),
        );
        const startMs = await findStart({ ...request, positionMs });
        await mkdir(own, { mode: 0o700 }).catch(() => {
          throw new ConversionError('conversion_folder');
        });
        const tool = await withFile(request, (fd) =>
          startTool({ command, args: conversionArgs(request.plan, positionMs), inputFd: fd, cwd: own }),
        );
        return follow(request, startMs, entry, tool, own);
      } catch (error) {
        running.delete(entry);
        await rm(own, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    },

    stopAll() {
      for (const one of running) one.kill();
      rmSync(folder, { recursive: true, force: true });
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
