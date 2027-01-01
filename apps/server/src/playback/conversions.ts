import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { mkdir, open, readFile, rm, stat, statfs, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  HardwareFailure,
  HardwareStatusDto,
  HardwareTestResult,
  PlaybackSettings,
} from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import type { MediaFileAccess, OpenMediaFile } from '../media-files/access.js';
import { runTool, startTool, type LongTool } from '../media-files/run-tool.js';
import {
  conversionArgs,
  firstTimesArgs,
  INIT_FILE,
  parseFirstTimes,
  PLAYLIST_FILE,
  segmentFile,
} from './ffmpeg-args.js';
import {
  cannotReadVideo,
  CardError,
  cardKey,
  findCards,
  hardwareFailure,
  testHardware,
  type Card,
  type CardFolders,
} from './hardware.js';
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

export type ConversionFailure = 'conversion_failed' | 'disk_full';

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
  /** Throws ConversionError, MediaFileError or ToolMissingError. */
  start(request: ConversionRequest): Promise<Conversion>;
  /** About the graphics card, for admins (issue #610). */
  hardwareStatus(): HardwareStatusDto;
  /** Null while another test runs. */
  testHardware(hardware: Card['hardware']): Promise<HardwareTestResult | null>;
  /** Ends all of them at once, for when the process exits. */
  stopAll(): void;
}

export interface ConversionsDeps {
  /** Belongs to this process alone. Made when it is not there. */
  folder: string;
  access: Pick<MediaFileAccess, 'open'>;
  settings: { get(): Promise<PlaybackSettings> };
  logger: Pick<Logger, 'warn'>;
  command?: string;
  limits?: Partial<ConversionLimits>;
  /** Where the graphics cards are; for tests. */
  cards?: CardFolders;
}

export interface ConversionLimits {
  /** How far it works ahead of the last segment that the player asked for. */
  aheadMs: number;
  /** How much it keeps before that segment. */
  behindMs: number;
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
  // The browser asks a minute ahead of what it shows, and keeps the minute
  // before that. What it shows has to stay in the playlist: hls.js takes a
  // viewer who is outside of it for one who fell behind, and moves them on.
  behindMs: 150_000,
  reservedBytes: GIGABYTE,
  leastBytes: GIGABYTE / 4,
  playlistWaitMs: 40_000,
  pollMs: 250,
};
/** It goes on when only so much of `aheadMs` is left. */
const RESUME_BELOW = 0.7;
/** Kept even without the disk space for `behindMs`: the player may ask again. */
const KEPT_BEHIND = 4;
/** A place where the file has no picture yet is looked for so much earlier. */
const STEP_BACK_MS = 10_000;
/** With fewer, the player runs dry before it asks what else there is... */
const ENOUGH_TO_START = 3;
/** ...but on a slow server, it is better than waiting. */
const LONG_ENOUGH_MS = 2_000;
const FREE_SPACE_EVERY_MS = 5_000;
const FIRST_PICTURE_TIMEOUT_MS = 30_000;
/** So many files that a graphics card gave up on are remembered. */
const REMEMBERED_FILES = 500;
/** Files often say that they are a little longer than they are. */
const MISSING_END_MS = 30_000;
const MISSING_END_SHARE = 0.05;

interface Segment {
  durationMs: number;
  bytes: number;
}

/** A program that converts, and what goes with it. */
interface Attempt {
  tool: LongTool;
  /** Null for the processor alone. */
  card: Card | null;
  /** The card cannot read this format, and was ended for it. */
  cannotRead(): boolean;
  /** Why the graphics card did not work, as far as it said so. */
  reason(): HardwareFailure | null;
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
  cards,
}: ConversionsDeps): Conversions {
  const limits = { ...LIMITS, ...limitOverrides };
  const running = new Set<Running>();
  let maxBytes = 0;
  const share = (count: number) => maxBytes / Math.max(1, count);
  let lastFallback: HardwareStatusDto['lastFallback'] = null;
  let isTesting = false;
  /** Files with the card that gave up on them in the middle, which it would do again. */
  const unfit = new Set<string>();
  /** Cards that turned out not to read AV1. */
  const withoutAv1 = new Set<string>();
  /** The card that last converted something is tried first, so that the others cost no time. */
  let lastUsed: string | null = null;
  // Another card, or another way to use the same one, may manage the file.
  const unfitKey = (card: Card, { path, modifiedAt }: ConversionRequest) =>
    `${card.hardware} ${cardKey(card)} ${modifiedAt.getTime()} ${path}`;

  /** Those to try, one after the other. Without any, the processor does it. */
  async function cardsFor(
    request: ConversionRequest,
    wanted: PlaybackSettings['hardware'],
  ): Promise<Card[]> {
    const { picture } = request.plan;
    if (wanted === 'none' || (picture?.height ?? null) === null) return [];
    try {
      const isAv1 = picture!.track.codec === 'av1';
      return (await findCards(wanted, cards))
        .filter((card) => !unfit.has(unfitKey(card, request)))
        .map((card) => ({ ...card, reads: !(isAv1 && withoutAv1.has(cardKey(card))) }))
        .sort((a, b) => Number(cardKey(b) === lastUsed) - Number(cardKey(a) === lastUsed));
    } catch (error) {
      if (!(error instanceof CardError)) throw error;
      noteFallback(wanted, error.code);
      return [];
    }
  }

  /** For admins: the viewer only notices that it is slower. */
  function noteFallback(hardware: Card['hardware'], reason: HardwareFailure): void {
    const count = (lastFallback?.count ?? 0) + 1;
    lastFallback = { at: new Date().toISOString(), hardware, reason, count };
    logger.warn({ hardware, reason }, 'The graphics card did not convert a video, so the processor does');
  }

  async function attempt(
    request: ConversionRequest,
    seekMs: number,
    own: string,
    card: Card | null,
  ): Promise<Attempt> {
    let reason: HardwareFailure | null = null;
    let cannotRead = false;
    /** Empty until the program runs. */
    const started: { tool?: LongTool } = {};
    function onMessage(line: string): void {
      reason ??= hardwareFailure(line);
      if (!cannotReadVideo(line)) return;
      cannotRead = true;
      started.tool?.kill();
    }
    const tool = await withFile(request, (fd) =>
      startTool({
        ...{ command, args: conversionArgs(request.plan, seekMs, card), inputFd: fd, cwd: own },
        onMessage: card === null ? undefined : onMessage,
      }),
    );
    started.tool = tool;
    return { tool, card, cannotRead: () => cannotRead, reason: () => reason };
  }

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

  /** What to ask ffmpeg for, and where in the title the stream then begins. */
  async function findStart(
    request: ConversionRequest,
    positionMs: number,
  ): Promise<{ seekMs: number; startMs: number }> {
    const { plan } = request;
    const asked = { seekMs: positionMs, startMs: positionMs };
    // Only a picture that is kept has to begin where the file allows it.
    if (plan.picture === null || plan.picture.height !== null || positionMs === 0) return asked;
    async function look(seekMs: number) {
      const { stdout } = await withFile(request, (fd) =>
        runTool({
          command,
          args: firstTimesArgs(plan, seekMs),
          inputFd: fd,
          timeoutMs: FIRST_PICTURE_TIMEOUT_MS,
          maxOutputBytes: 1_000_000,
          background: false,
        }),
      );
      const times = parseFirstTimes(stdout);
      return times === null ? null : { seekMs, ...times };
    }
    const found = await look(positionMs);
    // Without any, the file breaks off before, and an earlier place would not help.
    if (found === null || found.pictureMs <= positionMs) return found ?? asked;
    // MPEG-TS has no list of its whole pictures, and ffmpeg takes the next one.
    const earlierMs = Math.max(0, positionMs - STEP_BACK_MS);
    const earlier = await look(earlierMs);
    if (earlier !== null && earlier.pictureMs <= positionMs) return earlier;
    return found;
  }

  /** Looks after a program that has started; `own` is the folder it writes to. */
  function follow(
    request: ConversionRequest,
    startMs: number,
    entry: Running,
    started: Attempt,
    own: string,
    /** The cards to try when the first one does not work. */
    others: readonly Card[],
    /** Begins again with another card, or without one. */
    startAgain: (card: Card | null) => Promise<Attempt>,
  ): Conversion {
    let current = started;
    const untried = [...others];
    /** Why the first card did not work. */
    let firstReason: HardwareFailure | null = null;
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
    /** Little is free on the disk, whatever the settings allow. */
    let isShort = false;
    let isPolling = false;
    let timer: NodeJS.Timeout | undefined;

    function stop(): void {
      if (isStopped) return;
      isStopped = true;
      clearInterval(timer);
      running.delete(entry);
      current.tool.kill();
      current.tool.ended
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
      current.tool.kill();
      logger.warn({ code }, 'A conversion stopped');
    }

    async function readSegments(): Promise<void> {
      const text = await readFile(join(own, PLAYLIST_FILE), 'utf8').catch(() => '');
      const durations = [...text.matchAll(/^#EXTINF:([\d.]+)/gm)].map(([, value]) => Number(value));
      for (const duration of durations.slice(segments.length)) {
        const { size } = await stat(join(own, segmentFile(segments.length)));
        if (segments.length === 0) {
          firstSeenAt = performance.now();
          if (current.card !== null) lastUsed = cardKey(current.card);
        }
        segments.push({ durationMs: duration * 1000, bytes: size });
        entry.bytes += size;
      }
    }

    /** Deletes what the viewer has seen. */
    async function tidy(): Promise<void> {
      let behindMs = 0;
      for (const { durationMs } of segments.slice(first, Math.max(first, asked))) {
        behindMs += durationMs;
      }
      while (first < asked - KEPT_BEHIND) {
        const number = first;
        behindMs -= segments[number]?.durationMs ?? 0; // eslint-disable-line security/detect-object-injection -- a number of our own
        // Rather a short past than nothing to go on with.
        if (!isShort && behindMs < limits.behindMs && entry.bytes < share(running.size)) return;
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
        current.tool.pause();
      } else if (isPaused && !isFull && aheadMs < limits.aheadMs * RESUME_BELOW) {
        isPaused = false;
        current.tool.resume();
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
          const free = await freeBytes(folder);
          isShort = free < limits.reservedBytes * 2;
          if (free < limits.reservedBytes) fail('disk_full');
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
    entry.kill = () => current.tool.kill();

    /** False when there is nothing to fall back on. */
    async function fallBack(): Promise<boolean> {
      const { card } = current;
      if (card === null) return false;
      const reason = current.reason() ?? 'failed';
      // Beginning again would take away what the player has parts of already.
      const canStillWrite = segments.length === 0 && card.reads && current.cannotRead();
      let next: Card | null;
      if (canStillWrite) {
        withoutAv1.add(cardKey(card));
        next = { ...card, reads: false };
      } else if (segments.length > 0) {
        // The player has parts of it. When it asks anew, another card or the processor does the rest.
        if (unfit.size >= REMEMBERED_FILES) unfit.clear();
        unfit.add(unfitKey(card, request));
        noteFallback(card.hardware, reason);
        return false;
      } else {
        firstReason ??= reason;
        next = untried.shift() ?? null;
        if (next === null) noteFallback(card.hardware, firstReason);
      }
      current = await startAgain(next);
      if (!isStopped) {
        watch();
        return true;
      }
      // `stop` has only ended the one before.
      current.tool.kill();
      await current.tool.ended;
      await rm(own, { recursive: true, force: true });
      return true;
    }

    async function onEnd(isOk: boolean): Promise<void> {
      if (isStopped) return;
      while (isPolling) await sleep(10);
      clearInterval(timer);
      await readSegments();
      if (failure === null && !(isOk && segments.length > 0)) {
        const hasSpace = (await freeBytes(folder).catch(() => 0)) >= limits.reservedBytes;
        if (hasSpace && !isStopped && (await fallBack())) return;
      }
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
    function watch(): void {
      timer = setInterval(() => void poll(), limits.pollMs);
      timer.unref();
      current.tool.ended.then(onEnd).catch(() => fail('conversion_failed'));
    }
    watch();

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
        // A player without hls.js would begin near the end of what there is so far.
        '#EXT-X-START:TIME-OFFSET=0',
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
      const { maxVideos, maxDiskGb, hardware: wanted } = await settings.get();
      // Whatever tidies up the system's temporary folder may have deleted it.
      await mkdir(folder, { recursive: true, mode: 0o700 }).catch(() => undefined);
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
        const { seekMs, startMs } = await findStart(request, positionMs);
        const makeFolder = () =>
          mkdir(own, { mode: 0o700 }).catch(() => {
            throw new ConversionError('conversion_folder');
          });
        await makeFolder();
        const [card = null, ...others] = await cardsFor(request, wanted);
        const started = await attempt(request, seekMs, own, card);
        return follow(request, startMs, entry, started, own, others, async (next) => {
          // ffmpeg does not write over what the one before has left.
          await rm(own, { recursive: true, force: true });
          await makeFolder();
          return attempt(request, seekMs, own, next);
        });
      } catch (error) {
        running.delete(entry);
        await rm(own, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    },

    hardwareStatus: () => ({ lastFallback }),

    async testHardware(hardware) {
      if (isTesting) return null;
      isTesting = true;
      try {
        return await testHardware(hardware, { folder, command, cards });
      } finally {
        isTesting = false;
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
