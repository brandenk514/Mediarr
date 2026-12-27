/**
 * The first half reads answers of ffprobe, the second runs it on generated
 * files. CI installs ffmpeg; elsewhere the second half is skipped without it.
 */
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, open, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ToolMissingError } from '../media-files/run-tool.js';
import type { FileDetails } from './details.js';
import { createProbe, parseProbe, type ProbeResult } from './ffprobe.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

function detailsOf(result: ProbeResult | 'stuck'): FileDetails {
  if (result === 'stuck' || 'error' in result) throw new Error(JSON.stringify(result));
  return result.details;
}

function parse(streams: object[], format: object = {}): FileDetails {
  return detailsOf(
    parseProbe(
      JSON.stringify({
        streams: streams.map((stream, index) => ({ index, ...stream })),
        format: { format_name: 'matroska,webm', ...format },
      }),
    ),
  );
}

const HEVC = { codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le' };
const AUDIO = { codec_type: 'audio', codec_name: 'flac' };

describe('parseProbe', () => {
  it('tells the kinds of HDR apart', () => {
    const video = (stream: object) => parse([{ ...HEVC, ...stream }]).video!;
    const dolby = (profile: number, fallback: number) => ({
      side_data_list: [
        { side_data_type: 'Mastering display metadata' },
        {
          side_data_type: 'DOVI configuration record',
          dv_profile: profile,
          dv_bl_signal_compatibility_id: fallback,
        },
      ],
    });
    expect(video({ color_transfer: 'bt709' })).toMatchObject({ hdr: null, dolbyVision: null });
    expect(video({ color_transfer: 'smpte2084' })).toMatchObject({ hdr: 'hdr10', bitDepth: 10 });
    expect(video({ color_transfer: 'arib-std-b67' }).hdr).toBe('hlg');
    expect(video({ color_transfer: 'smpte2084', ...dolby(8, 1) })).toMatchObject({
      hdr: 'dolby_vision',
      dolbyVision: { profile: 8, fallback: 'hdr10' },
    });
    // Without support for Dolby Vision, its colors are wrong.
    expect(video(dolby(5, 0)).dolbyVision).toEqual({ profile: 5, fallback: null });
  });

  it.each([
    ['yuv420p', undefined, 8],
    ['yuv420p10le', undefined, 10],
    ['p010le', undefined, 10],
    ['yuv444p12le', undefined, 12],
    ['yuvj420p', '8', 8],
  ])('reads the bit depth of %s', (pix_fmt, bits_per_raw_sample, depth) => {
    expect(parse([{ ...HEVC, pix_fmt, bits_per_raw_sample }]).video!.bitDepth).toBe(depth);
  });

  it('reads the frame rate, and leaves out what ffprobe does not know', () => {
    const { video } = parse([
      { ...HEVC, avg_frame_rate: '0/0', r_frame_rate: '24000/1001', level: -99, field_order: 'tt' },
    ]);
    expect(video).toMatchObject({ frameRate: 23.976, level: null, width: null, interlaced: true });
    expect(parse([HEVC], { duration: 'N/A' }).durationMs).toBeNull();
    // More than the column holds.
    expect(parse([HEVC], { duration: '99999999999' }).durationMs).toBeNull();
  });

  it('keeps the language, name and kind of each track', () => {
    const { audio, subtitles } = parse([
      HEVC,
      { ...AUDIO, tags: { language: 'eng', title: 'Director' }, disposition: { comment: 1 } },
      { ...AUDIO, tags: { LANGUAGE: 'und' }, disposition: { default: 1, visual_impaired: 1 } },
      { codec_type: 'subtitle', codec_name: 'subrip', disposition: { forced: 1 } },
      { codec_type: 'subtitle', codec_name: 'ass', disposition: { hearing_impaired: 1 } },
      { codec_type: 'attachment', codec_name: 'ttf' },
    ]);
    expect(audio).toMatchObject([
      { index: 1, language: 'eng', name: 'Director', commentary: true, default: false },
      { index: 2, language: null, name: null, default: true, audioDescription: true },
    ]);
    expect(subtitles).toMatchObject([
      { index: 3, codec: 'subrip', forced: true, hearingImpaired: false },
      { index: 4, codec: 'ass', forced: false, hearingImpaired: true },
    ]);
  });

  it('does not take a cover for a video', () => {
    const cover = { codec_type: 'video', codec_name: 'mjpeg', disposition: { attached_pic: 1 } };
    expect(parse([cover, AUDIO])).toMatchObject({ video: null, tags: { hasPicture: true } });
    expect(parse([cover, HEVC]).video!.codec).toBe('hevc');
    expect(parse([AUDIO]).tags!.hasPicture).toBe(false);
    const json = JSON.stringify({ streams: [{ index: 0, ...cover }], format: { format_name: 'mp3' } });
    expect(parseProbe(json)).toEqual({ error: 'no_tracks' });
  });

  it.each(['MusicBrainz Album Id', 'MUSICBRAINZ_ALBUMID', 'MusicBrainz/Album Id'])(
    'finds the MusicBrainz ids under %s',
    (key) => {
      const id = 'B1A9C0E9-D987-4042-AE91-78D6A3267D69';
      const { tags } = parse([AUDIO], { tags: { [key]: id } });
      expect(tags!.musicBrainz.release).toBe(id.toLowerCase());
    },
  );

  it('reads several artists, and no id that is none', () => {
    const [a, b] = ['b1a9c0e9-d987-4042-ae91-78d6a3267d69', 'c1a9c0e9-d987-4042-ae91-78d6a3267d69'];
    const read = (value: string) =>
      parse([AUDIO], { tags: { MUSICBRAINZ_ARTISTID: value } }).tags!.musicBrainz.artists;
    expect(read(`${a}; ${b}`)).toEqual([a, b]);
    expect(read(`${a}/${b}/${a}`)).toEqual([a, b]);
    expect(read('unknown')).toEqual([]);
  });

  it.each([
    [{ track: '3/12' }, 3, 12],
    [{ track: '03', TOTALTRACKS: '12' }, 3, 12],
    [{ TRACKNUMBER: ' 3 / 12 ' }, 3, 12],
    [{ track: 'A1' }, null, null],
    [{ track: '0' }, null, null],
    [{ track: '-2' }, null, null],
    [{}, null, null],
  ])('reads the track number of %j', (tags, track, trackTotal) => {
    expect(parse([AUDIO], { tags }).tags).toMatchObject({ track, trackTotal });
  });

  it('reads the tags of a file that keeps them with the track', () => {
    const { audio, tags } = parse([{ ...AUDIO, tags: { TITLE: 'Song', ALBUM_ARTIST: 'Band' } }]);
    expect(tags).toMatchObject({ title: 'Song', albumArtist: 'Band' });
    expect(audio[0]!.name).toBeNull();
  });

  it('cuts very long values without cutting a character in half', () => {
    const { title } = parse([AUDIO], { tags: { title: '🎵'.repeat(100_000) } }).tags!;
    expect(title).toBe('🎵'.repeat(500));
  });

  it.each([
    ['', 'reader_failed'],
    ['{"streams": [', 'reader_failed'],
    ['{}', 'reader_failed'],
    ['{"error": {"code": -1094995529}}', 'not_recognized'],
    ['{"error": {"code": -5}}', 'read_failed'],
  ])('answers %j with a code', (json, error) => {
    expect(parseProbe(json)).toEqual({ error });
  });
});

const hasFfmpeg = spawnSync('ffmpeg', ['-version']).status === 0;

it('has ffmpeg in CI', () => {
  if (process.env.CI !== undefined) expect(hasFfmpeg).toBe(true);
});

let base: string;
beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), 'mediarr-ffprobe-'));
});
afterAll(() => rm(base, { recursive: true, force: true }));

async function probe(name: string, by = createProbe(), signal?: AbortSignal) {
  const file = await open(join(base, name));
  try {
    return await by(file.fd, { background: true, signal });
  } finally {
    await file.close();
  }
}

describe.skipIf(!hasFfmpeg)('ffprobe on real files', () => {
  function generate(name: string, ...args: string[]): void {
    const { status, stderr } = spawnSync('ffmpeg', ['-v', 'error', '-y', ...args, join(base, name)]);
    if (status !== 0) throw new Error(String(stderr));
  }
  const PICTURE = ['-f', 'lavfi', '-i', 'testsrc=d=1:s=64x48:r=24000/1001'];
  const SOUND = ['-f', 'lavfi', '-i', 'sine=d=1'];

  it.each(['mkv', 'mp4'])('reads the tracks of an %s file', async (extension) => {
    await writeFile(join(base, 'in.srt'), '1\n00:00:00,000 --> 00:00:01,000\nHello\n');
    generate(
      `film.${extension}`,
      ...PICTURE,
      ...SOUND,
      ...['-i', join(base, 'in.srt')],
      ...['-map', '0', '-map', '1', '-map', '2', '-c:v', 'mpeg4', '-c:a', 'aac'],
      ...['-c:s', extension === 'mkv' ? 'srt' : 'mov_text'],
      ...['-metadata:s:a:0', 'language=ger', '-metadata:s:s:0', 'language=eng'],
      ...['-disposition:s:0', 'forced+hearing_impaired'],
    );
    const details = detailsOf(await probe(`film.${extension}`));
    expect(details).toMatchObject({
      container: extension === 'mkv' ? 'matroska' : 'mp4',
      video: { codec: 'mpeg4', width: 64, height: 48, frameRate: 23.976, hdr: null },
      audio: [{ codec: 'aac', language: 'ger', channels: 1 }],
      subtitles: [{ codec: extension === 'mkv' ? 'subrip' : 'mov_text', language: 'eng', forced: true }],
      tags: null,
    });
    expect(details.durationMs).toBeGreaterThan(900);
    expect(details.durationMs).toBeLessThan(1200);
  });

  it.each(['mp3', 'flac', 'm4a', 'ogg'])('reads the tags of an %s file', async (extension) => {
    const id = 'b1a9c0e9-d987-4042-ae91-78d6a3267d69';
    generate(
      `song.${extension}`,
      ...SOUND,
      ...['-metadata', 'title=Söng', '-metadata', 'album_artist=Band', '-metadata', 'track=3/12'],
      ...['-metadata', 'disc=1/2', '-metadata', 'date=2001', '-metadata', `MusicBrainz Album Id=${id}`],
      ...(extension === 'm4a' ? ['-movflags', 'use_metadata_tags'] : []),
      // The encoder for Vorbis is not in every build.
      ...(extension === 'ogg' ? ['-c:a', 'flac'] : []),
    );
    const { video, tags } = detailsOf(await probe(`song.${extension}`));
    expect(video).toBeNull();
    expect(tags).toMatchObject({
      ...{ title: 'Söng', albumArtist: 'Band', track: 3, trackTotal: 12, disc: 1, discTotal: 2 },
      ...{ date: '2001', hasPicture: false, musicBrainz: { release: id } },
    });
  });

  it('lets no playlist open an address or another file', async () => {
    const asked = vi.fn();
    const server = createServer((request, response) => {
      asked(request.url);
      response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    generate('secret.mkv', ...SOUND);
    const secret = join(base, 'secret.mkv');
    const hls = (target: string) =>
      `#EXTM3U\n#EXT-X-TARGETDURATION:1\n#EXTINF:1,\n${target}\n#EXT-X-ENDLIST\n`;
    const playlists = [
      hls(`${url}/a.ts`),
      hls(`file://${secret}`),
      hls(secret),
      `ffconcat version 1.0\nfile '${secret}'\n`,
      `ffconcat version 1.0\nfile 'secret.mkv'\n`,
      `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet><Representation><BaseURL>${url}/b.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>`,
      `v=0\no=- 0 0 IN IP4 127.0.0.1\nc=IN IP4 127.0.0.1\nm=audio 9 RTP/AVP 0\n`,
    ];
    try {
      for (const playlist of playlists) {
        await writeFile(join(base, 'list.mkv'), playlist);
        expect(await probe('list.mkv'), playlist).toEqual({ error: 'not_recognized' });
      }
      expect(asked).not.toHaveBeenCalled();
    } finally {
      server.close();
    }
  });

  it('records a damaged file', async () => {
    await writeFile(join(base, 'damaged.mkv'), Buffer.alloc(100_000, 'not a film '));
    expect(await probe('damaged.mkv')).toEqual({ error: 'not_recognized' });
  });
});

describe('a program that misbehaves', () => {
  /** Stands in for ffprobe. */
  async function script(body: string): Promise<string> {
    const path = join(base, `tool-${Math.random()}.sh`);
    await writeFile(path, `#!/bin/sh\n${body}\n`);
    await chmod(path, 0o755);
    await writeFile(join(base, 'any.mkv'), 'x');
    return path;
  }

  it('is ended when it hangs', async () => {
    const command = await script('exec sleep 60');
    expect(await probe('any.mkv', createProbe({ command, timeoutMs: 100 }))).toEqual({
      error: 'timed_out',
    });
  });

  it('is recorded when it crashes or answers without end', async () => {
    const crash = await script('kill -SEGV $$');
    expect(await probe('any.mkv', createProbe({ command: crash }))).toEqual({ error: 'reader_failed' });
    const endless = await script('exec yes');
    expect(await probe('any.mkv', createProbe({ command: endless }))).toEqual({
      error: 'reader_failed',
    });
  });

  it('gets no secrets, and the file as descriptor 3', async () => {
    vi.stubEnv('CREDENTIAL_KEY', 'secret');
    const command = await script(
      'test -z "$CREDENTIAL_KEY" && read -r line <&3; test "$line" = x && echo \'{"error":{"code":-5}}\'',
    );
    expect(await probe('any.mkv', createProbe({ command }))).toEqual({ error: 'read_failed' });
    vi.unstubAllEnvs();
  });

  it('is ended by a shutdown', async () => {
    const command = await script('exec sleep 60');
    const abort = new AbortController();
    const running = probe('any.mkv', createProbe({ command }), abort.signal);
    setTimeout(() => abort.abort(new Error('shutdown')), 50);
    await expect(running).rejects.toThrow('shutdown');
  });

  it('is told apart from a damaged file when it is not installed', async () => {
    await script('');
    await expect(
      probe('any.mkv', createProbe({ command: 'mediarr-no-such-program' })),
    ).rejects.toBeInstanceOf(ToolMissingError);
  });
});
