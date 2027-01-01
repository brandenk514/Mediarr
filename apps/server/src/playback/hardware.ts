import { randomUUID } from 'node:crypto';
import { mkdir, open, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ConversionHardware, HardwareFailure, HardwareTestResult } from '@mediarr/shared';
import type { VideoTrack } from '../library-details/details.js';
import { runTool, startTool } from '../media-files/run-tool.js';
import { conversionArgs } from './ffmpeg-args.js';

/* eslint-disable security/detect-non-literal-fs-filename -- inside Mediarr's own folder, under names that Mediarr gave */

/** Converting with a graphics card (issue #610): what goes wrong, and a test for admins. */

/** What converts a picture in place of the processor. */
export interface Card {
  hardware: Exclude<ConversionHardware, 'none'>;
  /** False when the processor has to read the video, and the card only writes it. */
  reads: boolean;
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
  { folder, command }: { folder: string; command: string },
): Promise<HardwareTestResult> {
  const own = join(folder, `test-${randomUUID()}`);
  const clip = join(own, 'clip.mkv');

  /** How many times as fast as it plays, or why not. */
  async function convert(card: Card | null): Promise<number | HardwareFailure> {
    const cwd = join(own, card?.hardware ?? 'processor');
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
      }, STEP_TIMEOUT_MS);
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

  try {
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
    const speed = await convert({ hardware, reads: true });
    if (typeof speed === 'string') return { ok: false, reason: speed };
    const cpuSpeed = await convert(null);
    return { ok: true, speed, cpuSpeed: typeof cpuSpeed === 'number' ? cpuSpeed : null };
  } finally {
    await rm(own, { recursive: true, force: true }).catch(() => undefined);
  }
}
