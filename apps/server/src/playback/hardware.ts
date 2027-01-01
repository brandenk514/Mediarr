import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, mkdir, open, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversionHardware, HardwareFailure, HardwareTestResult } from '@mediarr/shared';
import type { VideoTrack } from '../library-details/details.js';
import { runTool, startTool } from '../media-files/run-tool.js';
import { conversionArgs } from './ffmpeg-args.js';

/* eslint-disable security/detect-non-literal-fs-filename -- inside Mediarr's own folder, under names that Mediarr gave */

/**
 * Converting with a graphics card (issues #610 and #627): finding it, what goes
 * wrong, and a test for admins.
 */

/** What converts a picture in place of the processor. */
export interface Card {
  hardware: Exclude<ConversionHardware, 'none'>;
  /** False when the processor has to read the video, and the card only writes it. */
  reads: boolean;
  /** Such as `/dev/dri/renderD128`. Null for NVIDIA, whose driver finds its own. */
  device: string | null;
}

/** The card is not there, or not for us. */
export class CardError extends Error {
  constructor(readonly code: HardwareFailure) {
    super(code);
    this.name = 'CardError';
  }
}

const INTEL = '0x8086';
const AMD = '0x1002';
/** In the order in which they are tried. */
const MAKERS: Record<Card['hardware'], string[]> = {
  nvidia: [],
  quick_sync: [INTEL],
  vaapi: [AMD, INTEL],
};

/** Where Linux has the cards; other folders in tests. */
export interface CardFolders {
  devices: string;
  about: string;
}
const CARD_FOLDERS: CardFolders = { devices: '/dev/dri', about: '/sys/class/drm' };

/** Tells two cards apart, also of one maker. */
export const cardKey = ({ hardware, device }: Card) => device ?? hardware;

/**
 * Finds the cards for a choice of the admin: at least one, in the order in which
 * to try them. Two of one maker may differ in what they can do, such as an old
 * Intel chip next to a new Intel card. Throws CardError.
 */
export async function findCards(
  hardware: Card['hardware'],
  { devices, about }: CardFolders = CARD_FOLDERS,
): Promise<Card[]> {
  const makers = MAKERS[hardware]; // eslint-disable-line security/detect-object-injection -- a typed choice
  if (makers.length === 0) return [{ hardware, reads: true, device: null }];
  const names = (await readdir(devices).catch((): string[] => []))
    .filter((name) => /^renderD\d+$/.test(name))
    .sort();
  const found = await Promise.all(
    names.map(async (name) => ({
      device: join(devices, name),
      maker: (await readFile(join(about, name, 'device/vendor'), 'utf8').catch(() => '')).trim(),
    })),
  );
  // The maker is unknown where the system hides it; then any will do.
  const ofMakers = makers.flatMap((wanted) => found.filter(({ maker }) => maker === wanted));
  const matching = ofMakers.length > 0 ? ofMakers : found.filter(({ maker }) => maker === '');
  if (matching.length === 0) throw new CardError(names.length === 0 ? 'no_access' : 'no_card');
  const mayOpen = await Promise.all(
    matching.map(({ device }) =>
      access(device, constants.R_OK | constants.W_OK).then(() => true, () => false),
    ),
  );
  const cards = matching.filter((_, index) => mayOpen.at(index));
  if (cards.length === 0) throw new CardError('no_permission');
  return cards.map(({ device }) => ({ hardware, reads: true, device }));
}

/**
 * ffmpeg reads AV1 either with the card or with the processor, and does not go
 * over to the processor by itself, as it does for other formats. It says so for
 * every picture until the file ends.
 */
export const cannotReadVideo = (line: string) =>
  line.includes("Your platform doesn't support hardware accelerated AV1 decoding");

/**
 * What ffmpeg and NVIDIA's driver say, in the order in which they say it: the
 * first one that is known is the cause, and the rest follows from it.
 */
const KNOWN_MESSAGES: [pattern: RegExp, reason: HardwareFailure][] = [
  // The driver's files come into a container with the NVIDIA Container Toolkit.
  [/Cannot load libcuda\./, 'no_access'],
  // Both belong to the toolkit's `video` capability.
  [/Cannot load libnv(idia-encode|cuvid)\./, 'no_video_capability'],
  [/Driver does not support the required nvenc API version/, 'driver_too_old'],
  [/CUDA_ERROR_NO_DEVICE|no CUDA-capable device|No CUDA capable devices/i, 'no_card'],
  // NVENC's answers to one video more than the card takes: 10, 21 and 18.
  [
    /OpenEncodeSessionEx failed: (out of memory|incompatible client key|encoder busy)/,
    'busy',
  ],
  [/unsupported device|No capable devices found/, 'card_cannot_encode'],
  // VAAPI, which Quick Sync is built on.
  [/Failed to initialise VAAPI connection|No VA display found/, 'no_driver'],
  [
    /No usable encoding (profile|entrypoint)|Driver does not support any RC mode/,
    'card_cannot_encode',
  ],
  // Without Intel's runtime, or with a chip that is too old for it.
  [/Error (creating|initializing) an? (internal )?MFX session/, 'card_cannot_encode'],
];

/** Null for anything else, which may be about the file. */
export function hardwareFailure(line: string): HardwareFailure | null {
  return KNOWN_MESSAGES.find(([pattern]) => pattern.test(line))?.[1] ?? null;
}

const CLIP_SECONDS = 10;
const CLIP = { width: 1920, height: 1080 };
/** All three steps together stay inside nginx's 60 s. */
const STEP_TIMEOUT_MS = 17_000;

const CLIP_TRACK: VideoTrack = {
  ...{ index: 0, codec: 'h264', profile: null, level: null, ...CLIP },
  ...{ pixelFormat: 'yuv420p', bitDepth: 8, frameRate: 24, interlaced: false },
  ...{ hdr: null, dolbyVision: null },
};

function clipArgs(path: string): string[] {
  const source = `testsrc2=s=${CLIP.width}x${CLIP.height}:r=24:d=${CLIP_SECONDS}`;
  return [
    ...['-nostdin', '-v', 'quiet', '-f', 'lavfi', '-i', source],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-f', 'matroska', path],
  ];
}

/** Converts a short clip, made on the spot, just as a film would be. */
export async function testHardware(
  hardware: Card['hardware'],
  { folder, command, cards }: { folder: string; command: string; cards?: CardFolders },
): Promise<HardwareTestResult> {
  const own = join(folder, `test-${randomUUID()}`);
  const clip = join(own, 'clip.mkv');

  /** How many times as fast as it plays, or why not. */
  async function convert(
    card: Card | null,
    timeoutMs = STEP_TIMEOUT_MS,
  ): Promise<number | HardwareFailure> {
    const cwd = join(own, randomUUID());
    await mkdir(cwd);
    const file = await open(clip);
    let reason: HardwareFailure | null = null;
    const startedAt = performance.now();
    try {
      const plan = {
        picture: { track: CLIP_TRACK, height: CLIP.height, subtitles: null },
        sound: null,
      };
      const tool = await startTool({
        ...{ command, args: conversionArgs(plan, 0, card), inputFd: file.fd, cwd },
        onMessage: (line) => (reason ??= hardwareFailure(line)),
      });
      let isLate = false;
      const timer = setTimeout(() => {
        isLate = true;
        tool.kill();
      }, timeoutMs);
      const isOk = await tool.ended;
      clearTimeout(timer);
      // Without the card's decoder, ffmpeg goes on with the CPU's. That is no success.
      if (reason !== null) return reason;
      if (isLate) return 'too_slow';
      if (!isOk) return 'failed';
      return CLIP_SECONDS / ((performance.now() - startedAt) / 1000);
    } finally {
      await file.close();
    }
  }

  /** With the first card that works. When none does, says why the first one did not. */
  async function convertWithAny(found: readonly Card[]): Promise<number | HardwareFailure> {
    const until = performance.now() + STEP_TIMEOUT_MS;
    let reason: HardwareFailure | null = null;
    for (const card of found) {
      // Together, they get the time of one step.
      const leftMs = until - performance.now();
      if (leftMs <= 0) break;
      const result = await convert(card, leftMs);
      if (typeof result === 'number') return result;
      reason ??= result;
    }
    return reason ?? 'failed';
  }

  try {
    const found = await findCards(hardware, cards);
    await mkdir(own, { recursive: true, mode: 0o700 });
    const nothing = await open('/dev/null');
    try {
      const args = clipArgs(clip);
      const limits = { timeoutMs: STEP_TIMEOUT_MS, maxOutputBytes: 1000, background: false };
      await runTool({ command, args, inputFd: nothing.fd, ...limits });
    } finally {
      await nothing.close();
    }
    const isMade = await stat(clip).then(({ size }) => size > 0, () => false);
    if (!isMade) return { ok: false, reason: 'failed' };
    const speed = await convertWithAny(found);
    if (typeof speed === 'string') return { ok: false, reason: speed };
    const cpuSpeed = await convert(null);
    return { ok: true, speed, cpuSpeed: typeof cpuSpeed === 'number' ? cpuSpeed : null };
  } catch (error) {
    if (error instanceof CardError) return { ok: false, reason: error.code };
    throw error;
  } finally {
    await rm(own, { recursive: true, force: true }).catch(() => undefined);
  }
}
