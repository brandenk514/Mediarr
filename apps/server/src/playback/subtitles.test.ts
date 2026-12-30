/** Runs the real ffmpeg on generated files. CI installs it; elsewhere this is skipped without it. */
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, open, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpenMediaFile } from '../media-files/access.js';
import { createSubtitleReader } from './subtitles.js';
import type { SubtitleSource } from './tracks.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;
const SECONDS = 600;
const { signal } = new AbortController();
let media: string;

const clock = (seconds: number) =>
  `00:${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')},000`;
const srt = (starts: number[]) =>
  starts.map((at, index) => `${index + 1}\n${clock(at)} --> ${clock(at + 4)}\n<i>At</i> ${at}\n`).join('\n');

const access = {
  async open(path: string) {
    const handle = await open(path);
    const { size, mtime } = await handle.stat();
    return {
      ...{ handle, size, modifiedAt: mtime, close: () => handle.close() },
      read: async (target: Buffer, position: number) =>
        (await handle.read(target, 0, target.length, position)).bytesRead,
    } as OpenMediaFile;
  },
};
const reader = createSubtitleReader({ access });

beforeAll(async () => {
  media = await mkdtemp(join(tmpdir(), 'mediarr-subtitles-'));
  await writeFile(join(media, 'Film.en.srt'), srt([1, 300]));
  if (!hasFfmpeg) return;
  await writeFile(join(media, 'all.srt'), srt(Array.from({ length: 118 }, (_, i) => i * 5 + 2)));
  await writeFile(join(media, 'few.srt'), srt([500]));
  for (const [name, codec] of [
    ['film.mkv', 'ass'],
    ['film.mp4', 'mov_text'],
  ] as const) {
    const { status, stderr } = spawnSync(
      'ffmpeg',
      [
        ...['-v', 'error', '-f', 'lavfi', '-i', `testsrc2=s=160x90:r=10:d=${SECONDS}`],
        ...['-i', join(media, 'all.srt'), '-i', join(media, 'few.srt')],
        ...['-map', '0', '-map', '1', '-map', '2', '-c:s', codec],
        ...['-c:v', 'libx264', '-preset', 'ultrafast', '-g', '100', join(media, name)],
      ],
      { encoding: 'utf8' },
    );
    if (status !== 0) throw new Error(stderr);
  }
}, 60_000);
afterAll(() => rm(media, { recursive: true, force: true }));

async function cues(name: string, source: Partial<SubtitleSource>, fromMs: number) {
  const path = join(media, name);
  const { size, mtime } = await stat(path);
  const track = { kind: 'track', index: 1, isAss: name === 'film.mkv', videoIndex: 0, durationMs: SECONDS * 1000 };
  const video = { path, size, modifiedAt: mtime };
  return reader.cues(video, { ...track, ...source } as SubtitleSource, fromMs, signal);
}

it('reads a file next to the video at once', async () => {
  const path = join(media, 'Film.en.srt');
  await expect(
    cues('Film.en.srt', { kind: 'file', path, format: 'srt', language: 'en' }, 200_000),
  ).resolves.toEqual({
    cues: [
      { startMs: 1_000, endMs: 5_000, text: 'At 1' },
      { startMs: 300_000, endMs: 304_000, text: 'At 300' },
    ],
    untilMs: null,
  });
});

describe('a slow drive', () => {
  /** Reads ten pictures of a second each at once, and then no more until it is told to stop. */
  async function readSlowly(firstSecond: number) {
    const command = join(media, 'slow-ffmpeg');
    const lines = Array.from({ length: 10 }, (_, index) => `0, ${firstSecond + index}, 0, 1, 1, 0x0`);
    await writeFile(
      command,
      [
        ...['#!/bin/sh', "trap 'exit 0' TERM"],
        "printf '[Events]\\nDialogue: 0,0:01:40.50,0:01:42.00,,,0,0,0,,Early\\n'",
        "printf 'Dialogue: 0,0:01:47.50,0:01:49.00,,,0,0,0,,Late\\n'",
        `printf '#tb 0: 1/1\\n${lines.join('\\n')}\\n' >&2`,
        'while :; do sleep 0.05; done',
      ].join('\n'),
    );
    await chmod(command, 0o755);
    const path = join(media, 'Film.en.srt');
    const { size, mtime } = await stat(path);
    return createSubtitleReader({ access, command, slowAfterMs: 0 }).cues(
      { path, size, modifiedAt: mtime },
      { kind: 'track', index: 1, isAss: true, videoIndex: 0, durationMs: 600_000 },
      100_000,
      AbortSignal.timeout(2_000),
    );
  }

  it('gives what it has read so far, and says where to go on', async () => {
    // It has the pictures up to 103 s when it notices, and the text may lag behind.
    await expect(readSlowly(94)).resolves.toEqual({
      cues: [{ startMs: 100_500, endMs: 102_000, text: 'Early' }],
      untilMs: 101_000,
    });
  });

  it('goes on until there is something new', async () => {
    await expect(readSlowly(80)).rejects.toMatchObject({ name: 'TimeoutError' });
  });
});

describe.runIf(hasFfmpeg)('subtitles inside a video', () => {
  it.each(['film.mkv', 'film.mp4'])('reads those of the next minutes: %s', async (name) => {
    const { cues: found, untilMs } = await cues(name, {}, 204_000);
    expect(untilMs).toBe(294_000);
    // The one that is on already, up to the last that begins in time.
    expect(found[0]).toEqual({ startMs: 202_000, endMs: 206_000, text: 'At 202' });
    expect(found.at(-1)).toMatchObject({ text: 'At 292' });
    expect(found).toHaveLength(19);
  });

  it('goes on to the end', async () => {
    const { cues: found, untilMs } = await cues('film.mkv', {}, 520_000);
    expect(untilMs).toBeNull();
    expect(found.at(-1)).toMatchObject({ text: 'At 587' });
  });

  it('does not search the whole film for the next one', async () => {
    await expect(cues('film.mkv', { index: 2 }, 0)).resolves.toEqual({ cues: [], untilMs: 90_000 });
    const { cues: found } = await cues('film.mkv', { index: 2 }, 450_000);
    expect(found).toEqual([{ startMs: 500_000, endMs: 504_000, text: 'At 500' }]);
  });

  it('does not take the end of a broken file for the end of the film', async () => {
    const path = join(media, 'film.mkv');
    const { size } = await stat(path);
    const whole = await open(path).then(async (file) => {
      const content = await file.readFile();
      await file.close();
      return content;
    });
    await truncate(path, Math.floor(size / 2));
    try {
      await expect(cues('film.mkv', {}, 280_000)).rejects.toMatchObject({ code: 'subtitles_failed' });
    } finally {
      await writeFile(path, whole);
    }
  });
});
