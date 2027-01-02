/** Runs the real ffmpeg on generated files. CI installs it; elsewhere this is skipped without it. */
import { spawnSync } from 'node:child_process';
import { readdirSync, readlinkSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlaybackSettings } from '@mediarr/shared';
import type { FileDetails } from '../library-details/details.js';
import { createProbe } from '../library-details/ffprobe.js';
import type { OpenMediaFile } from '../media-files/access.js';
import {
  createConversions,
  type Conversion,
  type ConversionLimits,
  type Conversions,
} from './conversions.js';
import { findCards, hardwareFailure, type CardFolders } from './hardware.js';
import type { ConversionPlan } from './plan.js';
import { pgsSubtitles } from './test-subtitles.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
/** Homebrew's ffmpeg, for one, knows nothing of NVIDIA's cards. */
const knowsNvidia =
  hasFfmpeg &&
  spawnSync('ffmpeg', ['-hide_banner', '-encoders'], { encoding: 'utf8' }).stdout.includes('h264_nvenc');
/** Homebrew's ffmpeg comes without this filter. CI has to have it, as the server image does. */
const convertsColors =
  process.env.CI !== undefined ||
  spawnSync('ffmpeg', ['-hide_banner', '-filters'], { encoding: 'utf8' }).stdout?.includes(' zscale ');
const SECONDS = 60;
const signal = new AbortController().signal;

let media: string;
let folder: string;
let settings: PlaybackSettings;
let all: Conversions[];

function generate(name: string, ...args: string[]): void {
  const { status, stderr } = spawnSync(
    'ffmpeg',
    ['-v', 'error', '-y', ...args, join(media, name)],
    { encoding: 'utf8' },
  );
  if (status !== 0) throw new Error(stderr);
}

beforeAll(async () => {
  if (!hasFfmpeg) return;
  media = await mkdtemp(join(tmpdir(), 'mediarr-media-'));
  const inputs = [
    ...['-f', 'lavfi', '-i', `testsrc2=s=320x180:r=24:d=${SECONDS}`],
    ...['-f', 'lavfi', '-i', `sine=d=${SECONDS},aformat=channel_layouts=5.1(side)`],
  ];
  // A whole picture every 10 seconds.
  const h264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '240', '-sc_threshold', '0'];
  generate('dolby.mkv', ...inputs, ...h264, '-c:a', 'eac3');
  // As television is recorded.
  const stereo = ['-c:a', 'aac', '-ac', '2'];
  generate('aac.mkv', ...inputs, ...h264, ...stereo);
  generate('aac.ts', ...inputs, ...h264, ...stereo);
  generate(
    'dvd.mkv',
    ...['-f', 'lavfi', '-i', 'testsrc2=s=720x576:r=25:d=2', '-vf', 'setsar=64/45'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast'],
  );
  // A film whose black bars were cut off, but not those of its subtitles.
  const box = { x: 660, y: 940, width: 600, height: 80 };
  await writeFile(join(media, 'box.sup'), pgsSubtitles([[2, 4], [8, 9]], box));
  generate(
    'pictures.mkv',
    ...['-f', 'lavfi', '-i', 'color=c=blue:s=1920x800:r=10:d=10', '-itsoffset', '2'],
    ...['-i', join(media, 'box.sup'), '-map', '0', '-map', '1'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-c:s', 'copy'],
  );
  generate('song.mka', '-f', 'lavfi', '-i', 'sine=d=20', '-c:a', 'ac3');
  generate(
    'hdr.mkv',
    ...['-f', 'lavfi', '-i', 'testsrc2=s=1920x800:r=24:d=5'],
    ...['-vf', 'setparams=color_trc=smpte2084:color_primaries=bt2020:colorspace=bt2020nc'],
    ...['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p10le'],
  );
}, 60_000);
afterAll(async () => {
  if (hasFfmpeg) await rm(media, { recursive: true, force: true });
});

beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'mediarr-conversion-test-'));
  settings = { maxVideos: 2, maxDiskGb: 10, hardware: 'none' };
  all = [];
});
afterEach(async () => {
  for (const conversions of all) conversions.stopAll();
  await rm(folder, { recursive: true, force: true });
});

function create(
  limits: Partial<ConversionLimits> = {},
  command?: string,
  cards?: CardFolders,
): Conversions {
  const conversions = createConversions({
    folder,
    access: {
      async open(path) {
        const handle = await open(path);
        const { size, mtime } = await handle.stat();
        return { handle, size, modifiedAt: mtime, close: () => handle.close() } as OpenMediaFile;
      },
    },
    settings: { get: async () => settings },
    logger: { warn: vi.fn() },
    command,
    cards,
    limits: { reservedBytes: 0, leastBytes: 0, pollMs: 20, ...limits },
  });
  all.push(conversions);
  return conversions;
}

async function detailsOf(name: string): Promise<FileDetails> {
  const handle = await open(join(media, name));
  try {
    const result = await createProbe()(handle.fd, { background: false });
    if (result === 'stuck' || 'error' in result) throw new Error(JSON.stringify(result));
    return result.details;
  } finally {
    await handle.close();
  }
}

/** `height` null keeps the picture. */
async function request(
  name: string,
  height: number | null = null,
  positionMs = 0,
  convert = true,
) {
  const path = join(media, name);
  const { size, mtime } = await stat(path);
  const { video, audio, subtitles, durationMs } = await detailsOf(name);
  const plan: ConversionPlan = {
    picture: video === null ? null : { track: video, height, subtitles: subtitles[0] ?? null },
    sound: audio[0] === undefined ? null : { track: audio[0], convert },
  };
  return { path, size, modifiedAt: mtime, durationMs, plan, positionMs };
}

const segmentsOf = (playlist: string) => playlist.split('\n').filter((line) => line.endsWith('.m4s'));

async function whole(conversion: Conversion): Promise<string> {
  return vi.waitFor(
    async () => {
      const playlist = (await conversion.playlist(signal))!;
      expect(playlist).toContain('#EXT-X-ENDLIST');
      return playlist;
    },
    { timeout: 20_000, interval: 50 },
  );
}

async function contentOf(conversion: Conversion, name: string): Promise<Buffer | null> {
  const file = await conversion.open(name);
  if (file === null) return null;
  const content = Buffer.alloc(file.size);
  await file.read(content, 0);
  await file.close();
  return content;
}

/** What a player gets, put together as one file and read again. */
async function delivered(conversion: Conversion): Promise<FileDetails> {
  const names = ['init.mp4', ...segmentsOf(await whole(conversion))];
  const parts = names.map((name) => contentOf(conversion, name));
  const contents = (await Promise.all(parts)).map((part) => part!);
  await writeFile(join(media, 'delivered.mp4'), Buffer.concat(contents));
  return detailsOf('delivered.mp4');
}

/** When each track of what a player gets begins, in seconds. */
async function startsOf(conversion: Conversion): Promise<{ video: number; audio: number }> {
  await delivered(conversion);
  const args = ['-v', 'error', '-show_entries', 'stream=codec_type,start_time', '-of', 'json'];
  const { stdout } = spawnSync('ffprobe', [...args, join(media, 'delivered.mp4')], {
    encoding: 'utf8',
  });
  const { streams } = JSON.parse(stdout) as {
    streams: { codec_type: string; start_time: string }[];
  };
  const start = (type: string) =>
    Number(streams.find(({ codec_type: codecType }) => codecType === type)!.start_time);
  return { video: start('video'), audio: start('audio') };
}

describe.runIf(hasFfmpeg)('createConversions', { timeout: 30_000 }, () => {
  it('converts only the sound, and keeps the picture', async () => {
    const conversion = await create().start(await request('dolby.mkv'));
    expect(conversion.startMs).toBe(0);
    expect(await delivered(conversion)).toMatchObject({
      video: { codec: 'h264', width: 320, height: 180 },
      // Not `5.1(side)`, which browsers refuse.
      audio: [{ codec: 'aac', channelLayout: '5.1' }],
    });
  });

  it('begins where the picture allows it, and says where that is', async () => {
    const conversion = await create().start(await request('dolby.mkv', null, 35_000));
    // The whole picture before it, give or take the sound next to it.
    expect(conversion.startMs).toBeGreaterThan(29_800);
    expect(conversion.startMs).toBeLessThan(30_200);
    const durations = [...(await whole(conversion)).matchAll(/#EXTINF:([\d.]+)/g)];
    const total = durations.reduce((sum, [, value]) => sum + Number(value), 0);
    expect(total).toBeGreaterThan(29);
    expect(total).toBeLessThan(31);
  });

  it('begins exactly there when it converts the picture', async () => {
    const conversion = await create().start(await request('dolby.mkv', 180, 35_000));
    expect(conversion.startMs).toBe(35_000);
    const playlist = await whole(conversion);
    // Cut every 4 seconds, wherever the file has its whole pictures.
    expect(segmentsOf(playlist)).toHaveLength(7);
  });

  it('begins with the sound at the same place when only the picture is converted', async () => {
    const conversion = await create().start(await request('aac.mkv', 180, 35_000, false));
    expect(conversion.startMs).toBe(35_000);
    const { video, audio } = await startsOf(conversion);
    expect(video).toBeLessThan(0.1);
    expect(audio).toBeLessThan(0.1);
  });

  it('packs the sound of a recording anew, whatever happens to the picture', async () => {
    for (const height of [null, 180]) {
      const conversion = await create().start(await request('aac.ts', height, 0, false));
      expect(await delivered(conversion)).toMatchObject({
        ...{ video: { codec: 'h264' }, audio: [{ codec: 'aac', channels: 2 }] },
      });
    }
  });

  it.each([true, false])('knows where a recording begins (converts sound: %s)', async (convert) => {
    const conversion = await create().start(await request('aac.ts', null, 35_000, convert));
    const { video } = await startsOf(conversion);
    // There is a whole picture every 10 seconds, and one is there when it is needed.
    const shownMs = conversion.startMs + video * 1000;
    expect(shownMs).toBeGreaterThan(29_800);
    expect(shownMs).toBeLessThan(30_200);
  });

  it('makes the pixels of a DVD square', async () => {
    const wide = await create().start(await request('dvd.mkv', 576));
    expect((await delivered(wide)).video).toMatchObject({ width: 1024, height: 576 });
    const small = await create().start(await request('dvd.mkv', 480));
    expect((await delivered(small)).video).toMatchObject({ width: 854, height: 480 });
  });

  it.runIf(convertsColors)('makes a picture smaller, with normal colors', async () => {
    const conversion = await create().start(await request('hdr.mkv', 720));
    expect((await delivered(conversion)).video).toMatchObject({
      ...{ codec: 'h264', width: 1280, height: 534, pixelFormat: 'yuv420p', hdr: null },
    });
  });

  it('draws subtitles that are pictures into the video', async () => {
    const conversion = await create().start(await request('pictures.mkv', 720, 1_000));
    expect((await delivered(conversion)).video).toMatchObject({ width: 1280, height: 534 });
    /** How bright the middle is, `y` pixels from the top, from 0 to 255. */
    const brightness = (seconds: number, y: number) =>
      spawnSync('ffmpeg', [
        ...['-v', 'error', '-ss', String(seconds), '-i', join(media, 'delivered.mp4')],
        ...['-vf', `crop=2:2:640:${y},format=gray`, '-frames:v', '1', '-f', 'rawvideo', 'pipe:1'],
      ]).stdout[0]!;
    // As far from the lower edge as on the disc: 60 to 140 of 1080 pixels, here 40 to 93.
    expect(brightness(2, 534 - 66)).toBeGreaterThan(200);
    expect(brightness(2, 534 - 110)).toBeLessThan(60);
    expect(brightness(2, 534 - 20)).toBeLessThan(60);
    // Gone in between, and back later.
    expect(brightness(5, 534 - 66)).toBeLessThan(60);
    expect(brightness(7.5, 534 - 66)).toBeGreaterThan(200);
  });

  it('converts music', async () => {
    const conversion = await create().start(await request('song.mka', null, 5_000));
    expect(await delivered(conversion)).toMatchObject({
      ...{ video: null, audio: [{ codec: 'aac', channelLayout: 'mono' }] },
    });
  });

  it('waits when it is far ahead, goes on when the player follows, and deletes what was seen', async () => {
    const conversion = await create({ aheadMs: 8_000, behindMs: 0 }).start(
      await request('dolby.mkv', 180),
    );
    const count = async () => segmentsOf((await conversion.playlist(signal))!).length;
    await vi.waitFor(async () => expect(await count()).toBeGreaterThanOrEqual(2), 10_000);
    await sleep(300);
    const before = await count();
    await sleep(700);
    expect(await count()).toBe(before);
    expect(before).toBeLessThan(15);

    for (let number = 0; number < 15; number += 1) {
      await vi.waitFor(() => expect(contentOf(conversion, `${number}.m4s`)).resolves.not.toBeNull(), 10_000);
      await conversion.playlist(signal);
    }
    const playlist = await whole(conversion);
    expect(playlist).toMatch(/#EXT-X-MEDIA-SEQUENCE:[1-9]/);
    expect(await contentOf(conversion, '0.m4s')).toBeNull();
    const [own] = await readdir(folder);
    expect(await readdir(join(folder, own!))).not.toContain('0.m4s');
  });

  it('keeps what the player still shows, unless there is no space for it', async () => {
    for (const hasSpace of [true, false]) {
      settings.maxDiskGb = hasSpace ? 10 : 1e-6;
      const conversion = await create({ aheadMs: 8_000, behindMs: 30_000 }).start(
        await request('dolby.mkv', 180),
      );
      for (let number = 0; number <= 10; number += 1) {
        await vi.waitFor(() => expect(contentOf(conversion, `${number}.m4s`)).resolves.not.toBeNull(), 10_000);
      }
      const first = () => conversion.playlist(signal).then((text) => segmentsOf(text!)[0]);
      // 10 was asked for, and each one lasts 4 seconds.
      await vi.waitFor(async () => expect(await first()).toBe(hasSpace ? '2.m4s' : '6.m4s'), 5_000);
      conversion.stop();
    }
  });

  it('tells a player to begin at the beginning, also while there is more to come', async () => {
    const conversion = await create().start(await request('dolby.mkv', 180));
    expect(await conversion.playlist(signal)).toContain('#EXT-X-START:TIME-OFFSET=0\n');
  });

  it('makes its folder again when something deleted it', async () => {
    const conversions = create();
    await rm(folder, { recursive: true });
    await whole(await conversions.start(await request('dolby.mkv')));
  });

  it('gives out nothing but its own files', async () => {
    const conversion = await create().start(await request('dolby.mkv'));
    await conversion.playlist(signal);
    const written = await readFile(join(folder, (await readdir(folder))[0]!, '0.m4s'));
    expect((await contentOf(conversion, '0.m4s'))!.equals(written)).toBe(true);
    for (const name of ['../0.m4s', '99.m4s', 'index.m3u8', '-1.m4s', '0.m4s.tmp', '']) {
      expect(await contentOf(conversion, name)).toBeNull();
    }
  });

  it('ends the program and deletes its files when it is stopped, also while it waits', async () => {
    const conversion = await create({ aheadMs: 1 }).start(await request('dolby.mkv', 180));
    await conversion.playlist(signal);
    if (process.platform === 'linux') expect(ffmpegsIn(folder)).toBe(1);
    conversion.stop();
    await vi.waitFor(async () => expect(await readdir(folder)).toEqual([]), 5_000);
    if (process.platform === 'linux') expect(ffmpegsIn(folder)).toBe(0);
    expect(await contentOf(conversion, 'init.mp4')).toBeNull();
  });

  it('refuses more pictures at once than allowed, but not sound', async () => {
    settings.maxVideos = 1;
    const conversions = create({ aheadMs: 1 });
    const [first, second] = await Promise.allSettled([
      conversions.start(await request('dolby.mkv', 180)),
      conversions.start(await request('dolby.mkv', 180)),
    ]);
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'conversion_busy' } });
    await conversions.start(await request('dolby.mkv'));
    if (first.status === 'fulfilled') first.value.stop();
    await conversions.start(await request('dolby.mkv', 180));
  });

  it('refuses when each would get too little disk space, and when the disk is full', async () => {
    settings.maxDiskGb = 1;
    const conversions = create({ leastBytes: 0.6 * 1024 ** 3 });
    await conversions.start(await request('dolby.mkv'));
    await expect(conversions.start(await request('dolby.mkv'))).rejects.toMatchObject({
      code: 'conversion_busy',
    });
    await expect(
      create({ reservedBytes: Number.MAX_SAFE_INTEGER }).start(await request('dolby.mkv')),
    ).rejects.toMatchObject({ code: 'disk_full' });
  });

  it('says so when a file cannot be converted', async () => {
    const failing = join(media, 'failing');
    await writeFile(failing, '#!/bin/sh\nexit 1\n');
    await chmod(failing, 0o755);
    const conversion = await create({}, failing).start(await request('dolby.mkv', 180));
    await expect(conversion.playlist(signal)).rejects.toMatchObject({ code: 'conversion_failed' });
    const missing = create({}, join(media, 'nowhere')).start(await request('dolby.mkv', 180));
    await expect(missing).rejects.toMatchObject({ code: 'tool_missing' });
    expect(await readdir(folder)).toHaveLength(1);
  });

  describe('with a graphics card', () => {
    /** An ffmpeg whose card answers as it is told, and is the processor in truth. */
    async function withCard(answer: string): Promise<string> {
      const path = join(media, `card-${Math.random()}.mjs`);
      const script = `#!${process.execPath}
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
const args = process.argv.slice(2);
const at = args.findIndex((arg) => /^h264_(nvenc|qsv|vaapi)$/.test(arg));
appendFileSync(${JSON.stringify(`${path}.log`)}, at < 0 ? 'processor\\n' : 'card\\n');
if (at >= 0) {
  ${answer}
  if (args.includes('-hwaccel')) args.splice(args.indexOf('-hwaccel'), 2);
  const encoder = args.findIndex((arg) => /^h264_(nvenc|qsv|vaapi)$/.test(arg));
  args.splice(encoder, args.indexOf('-maxrate') - encoder, 'libx264', '-preset', 'ultrafast');
  for (const option of ['-hwaccel_device', '-init_hw_device', '-init_hw_device', '-filter_hw_device']) {
    if (args.includes(option)) args.splice(args.indexOf(option), 2);
  }
  for (const [index, arg] of args.entries()) args[index] = arg.replace('format=nv12,hwupload', 'format=yuv420p');
}
const { status } = spawnSync('ffmpeg', args, { stdio: [0, 1, 2, 3] });
process.exit(status ?? 1);
`;
      await writeFile(path, script);
      await chmod(path, 0o755);
      return path;
    }
    const usedBy = async (path: string) =>
      (await readFile(`${path}.log`, 'utf8')).trim().split('\n');
    const says = (message: string) =>
      `console.error(${JSON.stringify(`[h264_nvenc @ 0x55] ${message}`)}); process.exit(1);`;

    beforeEach(() => {
      settings.hardware = 'nvidia';
    });

    it('uses it for pictures only', async () => {
      const command = await withCard('');
      const conversions = create({}, command);
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      await whole(await conversions.start(await request('dolby.mkv')));
      expect(await usedBy(command)).toEqual(['card', 'processor']);
      expect(conversions.hardwareStatus()).toEqual({ lastFallback: null });
    });

    it('falls back on the processor, and keeps the reason for admins', async () => {
      const command = await withCard(says('OpenEncodeSessionEx failed: out of memory (10): (no details)'));
      const conversions = create({}, command);
      const conversion = await conversions.start(await request('dolby.mkv', 180, 35_000));
      expect(segmentsOf(await whole(conversion))).toHaveLength(7);
      // It may have room again for the next one.
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      expect(await usedBy(command)).toEqual(['card', 'processor', 'card', 'processor']);
      expect(conversions.hardwareStatus().lastFallback).toMatchObject({ reason: 'busy', count: 2 });
    });

    it('leaves a file to the processor after the card gave up in the middle of it', async () => {
      const command = await withCard(
        "args.splice(args.indexOf('-maxrate'), 0, '-t', '12'); process.on('exit', () => (process.exitCode = 1));",
      );
      const conversions = create({}, command);
      const first = await conversions.start(await request('dolby.mkv', 180));
      await vi.waitFor(
        () => expect(conversions.hardwareStatus().lastFallback).toMatchObject({ reason: 'failed' }),
        10_000,
      );
      for (const name of segmentsOf((await first.playlist(signal))!)) await contentOf(first, name);
      await expect(first.playlist(signal)).rejects.toMatchObject({ code: 'conversion_failed' });
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      expect(await usedBy(command)).toEqual(['card', 'processor']);
    });

    it('lets the processor read what the card cannot, and the card write it', async () => {
      // As ffmpeg does, it would go on saying so until the end of the file.
      const command = await withCard(
        `if (args.includes('-hwaccel')) {
          console.error("[av1 @ 0x55] Your platform doesn't support hardware accelerated AV1 decoding.");
          await new Promise((resolve) => setTimeout(resolve, 60_000));
        }`,
      );
      const conversions = create({}, command);
      const wanted = await request('dolby.mkv', 180);
      wanted.plan.picture!.track.codec = 'av1';
      await whole(await conversions.start(wanted));
      expect(await usedBy(command)).toEqual(['card', 'card']);
      // It knows for the next one, and the processor did not stand in.
      await whole(await conversions.start(wanted));
      expect(await usedBy(command)).toHaveLength(3);
      expect(conversions.hardwareStatus().lastFallback).toBeNull();
    });

    it('keeps what the player has when the card stops reading AV1 in the middle', async () => {
      const command = await withCard(
        `args.splice(args.indexOf('-map_metadata'), 0, '-t', '12');
        process.on('exit', () => {
          console.error("[av1 @ 0x55] Your platform doesn't support hardware accelerated AV1 decoding.");
          process.exitCode = 1;
        });`,
      );
      const conversions = create({}, command);
      const wanted = await request('dolby.mkv', 180);
      wanted.plan.picture!.track.codec = 'av1';
      const first = await conversions.start(wanted);
      await vi.waitFor(() => expect(conversions.hardwareStatus().lastFallback).not.toBeNull(), 10_000);
      const names = segmentsOf((await first.playlist(signal))!);
      expect(names).toHaveLength(3);
      for (const name of names) expect(await contentOf(first, name)).not.toBeNull();
      await expect(first.playlist(signal)).rejects.toMatchObject({ code: 'conversion_failed' });
      // When the player asks anew, the processor does all of it.
      await whole(await conversions.start(wanted));
      expect(await usedBy(command)).toEqual(['card', 'processor']);
    });

    it('leaves nothing behind when it is stopped while it falls back', async () => {
      const command = await withCard(says('Cannot load libcuda.so.1'));
      const conversions = create({}, command);
      const conversion = await conversions.start(await request('dolby.mkv', 180));
      await vi.waitFor(() => expect(conversions.hardwareStatus().lastFallback).not.toBeNull());
      conversion.stop();
      await sleep(300);
      expect(await readdir(folder)).toEqual([]);
    });

    it.each([
      ['Cannot load libcuda.so.1', 'no_access'],
      ['Cannot load libnvidia-encode.so.1', 'no_video_capability'],
      [
        'Driver does not support the required nvenc API version. Required: 12.1 Found: 11.0',
        'driver_too_old',
      ],
      ['OpenEncodeSessionEx failed: incompatible client key (21): (no details)', 'busy'],
      ['OpenEncodeSessionEx failed: unsupported device (2): (no details)', 'card_cannot_encode'],
      ['dl_fn->cuda_dl->cuInit(0) failed -> CUDA_ERROR_NO_DEVICE: no CUDA-capable device is detected', 'no_card'],
      ['Failed to initialise VAAPI connection: -1 (unknown libva error).', 'no_driver'],
      ['No VA display found for device /dev/dri/renderD128.', 'no_driver'],
      ['No usable encoding entrypoint found for profile VAProfileH264High (7).', 'card_cannot_encode'],
      ['Error creating a MFX session: -9.', 'card_cannot_encode'],
      ['Something new', 'failed'],
    ])('knows what it means: %s', (message, reason) => {
      expect(hardwareFailure(`[h264_nvenc @ 0x55] ${message}`) ?? 'failed').toBe(reason);
    });

    it('the test says why it does not work, one at a time', async () => {
      const conversions = create({}, await withCard(says('Cannot load libnvidia-encode.so.1')));
      const [result, second] = await Promise.all([
        conversions.testHardware('nvidia'),
        conversions.testHardware('nvidia'),
      ]);
      expect(result).toEqual({ ok: false, reason: 'no_video_capability' });
      expect(second).toBeNull();
      expect(await readdir(folder)).toEqual([]);
    });

    it('the test compares speeds, and takes a card that cannot read video for broken', async () => {
      const result = await create({}, await withCard('')).testHardware('nvidia');
      expect(result).toEqual({ ok: true, speed: expect.any(Number), cpuSpeed: expect.any(Number) });
      const half = await withCard("console.error('[h264 @ 0x55] Cannot load libnvcuvid.so.1');");
      await expect(create({}, half).testHardware('nvidia')).resolves.toEqual({
        ...{ ok: false, reason: 'no_video_capability' },
      });
    });

    /** A computer with these cards, such as `{ renderD128: '0x8086' }`. */
    async function withCards(makers: Record<string, string>): Promise<CardFolders> {
      const folders = { devices: join(folder, 'dri'), about: join(folder, 'drm') };
      await mkdir(folders.devices, { recursive: true });
      for (const [name, maker] of Object.entries(makers)) {
        await writeFile(join(folders.devices, name), '');
        await mkdir(join(folders.about, name, 'device'), { recursive: true });
        await writeFile(join(folders.about, name, 'device/vendor'), `${maker}\n`);
      }
      return folders;
    }

    it('finds the card of the right maker', async () => {
      const cards = await withCards({
        ...{ card0: '0x8086', renderD128: '0x10de', renderD129: '0x8086', renderD130: '0x1002' },
      });
      const devices = async (hardware: 'quick_sync' | 'vaapi' | 'nvidia', from = cards) =>
        (await findCards(hardware, from)).map(({ device }) => device);
      const at = (...names: string[]) => names.map((name) => join(cards.devices, name));
      await expect(devices('quick_sync')).resolves.toEqual(at('renderD129'));
      await expect(devices('vaapi')).resolves.toEqual(at('renderD130', 'renderD129'));
      await expect(devices('nvidia')).resolves.toEqual([null]);
      await expect(devices('vaapi', { ...cards, about: '/nowhere' })).resolves.toEqual(
        at('renderD128', 'renderD129', 'renderD130'),
      );
      await expect(devices('vaapi', { ...cards, devices: '/nowhere' })).rejects.toMatchObject({
        code: 'no_access',
      });
      await rm(folder, { recursive: true });
      const nvidia = await withCards({ renderD128: '0x10de' });
      await expect(devices('vaapi', nvidia)).rejects.toMatchObject({ code: 'no_card' });
    });

    // Root may open everything.
    it.skipIf(process.getuid?.() === 0)('leaves out a card that it may not open', async () => {
      const cards = await withCards({ renderD128: '0x8086', renderD129: '0x8086' });
      await chmod(join(cards.devices, 'renderD128'), 0o000);
      await expect(findCards('quick_sync', cards)).resolves.toMatchObject([
        { device: join(cards.devices, 'renderD129') },
      ]);
      await chmod(join(cards.devices, 'renderD129'), 0o000);
      await expect(findCards('quick_sync', cards)).rejects.toMatchObject({ code: 'no_permission' });
    });

    /** An old chip that cannot do it. */
    const firstIsOld = `if (args.some((arg) => arg.endsWith('renderD128'))) {
      console.error('Error creating a MFX session: -9.');
      process.exit(1);
    }`;

    it('tries the next card of the same maker, and begins with it from then on', async () => {
      settings.hardware = 'quick_sync';
      const cards = await withCards({ renderD128: '0x8086', renderD129: '0x8086' });
      const command = await withCard(firstIsOld);
      const conversions = create({}, command, cards);
      await expect(conversions.testHardware('quick_sync')).resolves.toMatchObject({ ok: true });
      expect(await usedBy(command)).toEqual(['processor', 'card', 'card', 'processor']);
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      expect((await usedBy(command)).slice(4)).toEqual(['card', 'card', 'card']);
      expect(conversions.hardwareStatus().lastFallback).toBeNull();
    });

    it('counts once when none of the cards works', async () => {
      settings.hardware = 'quick_sync';
      const cards = await withCards({ renderD128: '0x8086', renderD129: '0x8086' });
      const command = await withCard(`${firstIsOld} process.exit(1);`);
      const conversions = create({}, command, cards);
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      expect(await usedBy(command)).toEqual(['card', 'card', 'processor']);
      expect(conversions.hardwareStatus().lastFallback).toMatchObject({
        ...{ hardware: 'quick_sync', reason: 'card_cannot_encode', count: 1 },
      });
      await expect(conversions.testHardware('quick_sync')).resolves.toEqual({
        ...{ ok: false, reason: 'card_cannot_encode' },
      });
    });

    it('tries a file again with another choice after one gave up in the middle', async () => {
      settings.hardware = 'quick_sync';
      const cards = await withCards({ renderD128: '0x8086' });
      const command = await withCard(
        `if (args.includes('h264_qsv')) {
          args.splice(args.indexOf('-maxrate'), 0, '-t', '12');
          process.on('exit', () => (process.exitCode = 1));
        }`,
      );
      const conversions = create({}, command, cards);
      const wanted = await request('dolby.mkv', 180);
      const first = await conversions.start(wanted);
      await vi.waitFor(() => expect(conversions.hardwareStatus().lastFallback).not.toBeNull(), 10_000);
      first.stop();
      await whole(await conversions.start(wanted));
      settings.hardware = 'vaapi';
      await whole(await conversions.start(wanted));
      expect(await usedBy(command)).toEqual(['card', 'processor', 'card']);
    });

    it.each(['quick_sync', 'vaapi'] as const)('converts with %s, also with subtitles', async (kind) => {
      settings.hardware = kind;
      const cards = await withCards({ renderD128: '0x8086' });
      const command = await withCard('');
      const conversions = create({}, command, cards);
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      const drawn = await conversions.start(await request('pictures.mkv', 720, 1_000));
      expect((await delivered(drawn)).video).toMatchObject({ width: 1280, height: 534 });
      expect(await usedBy(command)).toEqual(['card', 'card']);
    });

    it('leaves it to the processor when the card is not there', async () => {
      settings.hardware = 'vaapi';
      const conversions = create({}, undefined, { devices: '/nowhere', about: '/nowhere' });
      await whole(await conversions.start(await request('dolby.mkv', 180)));
      expect(conversions.hardwareStatus().lastFallback).toMatchObject({
        ...{ hardware: 'vaapi', reason: 'no_access', count: 1 },
      });
    });

    it.runIf(knowsNvidia)('the real ffmpeg of this computer says that there is no card', async () => {
      const result = await create().testHardware('nvidia');
      // Unless there is one. The driver can be there without a card.
      if (result?.ok !== true) {
        expect(result).toEqual({ ok: false, reason: expect.stringMatching(/^no_(access|card)$/) });
      }
    });
  });

  it('plays a file that breaks off up to there, and does not call that the end', async () => {
    const broken = join(media, 'broken.mkv');
    const wanted = await request('dolby.mkv');
    await writeFile(broken, await readFile(wanted.path));
    await truncate(broken, Math.round(wanted.size / 4));
    const { size, mtime } = await stat(broken);
    const conversion = await create().start({ ...wanted, path: broken, size, modifiedAt: mtime });
    const playlist = await conversion.playlist(signal);
    expect(playlist).not.toContain('#EXT-X-ENDLIST');
    await sleep(500);
    for (const name of segmentsOf((await conversion.playlist(signal))!)) await contentOf(conversion, name);
    await expect(conversion.playlist(signal)).rejects.toMatchObject({ code: 'conversion_failed' });
  });

  it('refuses a file that is another version than the one it was asked for', async () => {
    const wanted = await request('dolby.mkv');
    await expect(create().start({ ...wanted, size: 1 })).rejects.toMatchObject({
      code: 'file_changed',
    });
    expect(await readdir(folder)).toEqual([]);
  });
});

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How many run inside `folder`; only Linux says so. */
function ffmpegsIn(where: string): number {
  return readdirSync('/proc').filter((pid) => {
    try {
      return /^\d+$/.test(pid) && readlinkSync(`/proc/${pid}/cwd`).startsWith(where);
    } catch {
      // It has ended, or belongs to another user.
      return false;
    }
  }).length;
}
