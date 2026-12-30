import { describe, expect, it, vi } from 'vitest';
import type { PlaybackFormat, PlaybackPreferences, PlaybackStartRequest } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { FileDetails } from '../library-details/details.js';
import type { ProbeResult } from '../library-details/ffprobe.js';
import { MediaFileError } from '../media-files/access.js';
import { createPlaybackService } from './service.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { ConversionError, type Conversion, type ConversionRequest } from './conversions.js';
import { createPlaybackSessions, type PlaybackSource } from './sessions.js';
import type { PlaybackFile } from './store.js';

const USER: SessionData = {
  ...{ userId: 'anna', username: 'anna', role: 'user', epoch: '0', createdAt: '' },
};
const TITLE = { type: 'movie' as const, id: '00000000-0000-4000-8000-000000000001' };
const FORMATS: PlaybackFormat[] = [
  { container: 'mp4', video: [{ codec: 'h264', maxBitDepth: 8 }], audio: [] },
];
const DATE = new Date(1_700_000_000_000);

function video(codec: string, height: number, container = 'mp4'): ProbeResult {
  return {
    details: {
      ...{ container, durationMs: 1000, bitRate: 1, audio: [], subtitles: [], tags: null },
      video: { codec, width: height * 2, height, pixelFormat: 'yuv420p', bitDepth: 8, hdr: null, dolbyVision: null },
    } as unknown as FileDetails,
  };
}
const row = (id: string, more: Partial<PlaybackFile> = {}): PlaybackFile => ({
  ...{ id, rootPath: '/movies', path: `${id}.mp4`, size: 10, modifiedAt: DATE },
  ...{ inode: '1', device: '1', gone: false },
  ...more,
});

function setup({
  files,
  details = {},
  unreachable = [],
  size = 10,
  allowed = true,
  refuse,
  beside = [],
  preferences = {},
}: {
  /** The names in the folder of the film. */
  beside?: string[];
  preferences?: PlaybackPreferences;
  files: PlaybackFile[] | null;
  details?: Record<string, ProbeResult>;
  unreachable?: string[];
  size?: number;
  allowed?: boolean;
  /** Why a file cannot be converted now. */
  refuse?: (request: ConversionRequest) => Error | null;
}) {
  const started: PlaybackSource[] = [];
  const converted: ConversionRequest[] = [];
  const conversion = { startMs: 4_000, stop: vi.fn() } as unknown as Conversion;
  const sessions = createPlaybackSessions();
  const read = vi.fn(async ({ id }: { id: string }) => new Map(Object.entries(details)).get(id)!);
  const service = createPlaybackService({
    store: { files: async () => files, nextEpisode: async () => null },
    reader: { read, details: async (id) => new Map(Object.entries(details)).get(id) ?? null },
    access: {
      async resolve(path) {
        if (unreachable.some((id) => path.includes(id))) {
          throw new MediaFileError('folder_unresponsive');
        }
        return { path, rootFolderId: 'r', size, modifiedAt: DATE };
      },
      filesBeside: async () => beside,
    },
    preferences: { get: async () => preferences },
    sessions: {
      start(source) {
        started.push(source);
        return sessions.start(source);
      },
      end: sessions.end,
    },
    conversions: {
      async start(request) {
        converted.push(request);
        const reason = refuse?.(request) ?? null;
        if (reason !== null) throw reason;
        return conversion;
      },
    },
    mayOpenModule: async () => allowed,
  });
  const start = (more: Partial<PlaybackStartRequest> = {}) =>
    service.start({ title: TITLE, formats: FORMATS, ...more }, USER);
  return { conversion, converted, read, sessions, started, start };
}

describe('createPlaybackService', () => {
  it('starts with the best file that plays as it is', async () => {
    const { start, started } = setup({
      files: [row('small'), row('large'), row('best'), row('gone', { gone: true })],
      details: {
        small: video('h264', 720),
        large: video('h264', 1080),
        best: video('hevc', 2160),
        gone: video('h264', 4320),
      },
    });
    const session = await start();
    expect(session).toMatchObject({ contentType: 'video/mp4', video: { height: 1080 } });
    expect(session.streamUrl).toBe(`/api/v1/playback/sessions/${session.id}/stream`);
    expect(started).toMatchObject([
      { userId: 'anna', moduleId: 'movies', path: '/movies/large.mp4', size: 10 },
    ]);
  });

  it('converts what the browser cannot play, from where the user is', async () => {
    const { start, started, conversion, converted } = setup({
      files: [row('film')],
      details: { film: video('hevc', 1080) },
    });
    const segments = { video: [{ codec: 'h264', maxBitDepth: 8 }], audio: [] };
    const session = await start({ segments, positionMs: 5_000 });
    expect(session).toMatchObject({
      contentType: 'application/vnd.apple.mpegurl',
      streamUrl: `/api/v1/playback/sessions/${session.id}/hls/index.m3u8`,
      conversion: { startMs: 4_000, picture: true, sound: false },
      quality: { current: 1080 },
    });
    expect(converted).toMatchObject([
      { path: '/movies/film.mp4', size: 10, positionMs: 5_000, plan: { picture: { height: 1080 } } },
    ]);
    expect(started).toMatchObject([{ conversion }]);
  });

  describe('with subtitles and several languages', () => {
    const film = video('h264', 1080);
    const { details } = film as { details: FileDetails };
    const track = { name: null, default: false, commentary: false };
    details.audio = [
      { ...track, index: 1, codec: 'aac', language: 'jpn' },
      { ...track, index: 2, codec: 'aac', language: 'eng' },
    ] as FileDetails['audio'];
    details.subtitles = [
      { ...track, index: 3, codec: 'subrip', language: 'eng', forced: false, hearingImpaired: false },
      { ...track, index: 4, codec: 'hdmv_pgs_subtitle', language: 'jpn', forced: true, hearingImpaired: false },
      { ...track, index: 5, codec: 'hdmv_pgs_subtitle', language: 'ger', forced: false, hearingImpaired: false },
    ];
    const formats = [{ ...FORMATS[0]!, audio: ['aac'] }];
    const both = { formats, segments: { video: FORMATS[0]!.video, audio: ['aac'] } };
    const files = [row('film')];
    const english = { language: 'en', forced: false, hearingImpaired: false };

    it('goes by what the user chose before, without converting for text', async () => {
      const { start, started, converted } = setup({
        ...{ files, details: { film }, beside: ['film.mp4', 'film.en.srt', 'other.en.srt'] },
        preferences: { subtitles: english },
      });
      const session = await start(both);
      expect(session).toMatchObject({
        conversion: null,
        audio: [{ language: 'ja' }, { language: 'en' }],
        selection: { audio: 1, subtitles: '3' },
      });
      expect(session.subtitles).toHaveLength(4);
      expect(JSON.stringify(session)).not.toContain('film.en');
      expect(converted).toEqual([]);
      const { id } = session.subtitles[3]!;
      expect([...started[0]!.subtitles.keys()]).toEqual(['3', id]);
      expect(started[0]!.subtitles.get(id)).toMatchObject({ path: '/movies/film.en.srt' });
    });

    it('takes what was picked for this title over that', async () => {
      const { start, converted } = setup({
        ...{ files, details: { film }, preferences: { subtitles: english } },
      });
      await expect(start({ ...both, audio: 2, subtitles: '5' })).resolves.toMatchObject({
        conversion: { picture: true },
        selection: { audio: 2, subtitles: '5' },
      });
      expect(converted[0]!.plan).toMatchObject({
        picture: { subtitles: { index: 5 } },
        sound: { track: { index: 2 }, convert: false },
      });
    });

    it('draws those for foreign speech, but plays without them when it cannot', async () => {
      const refuse = () => new ConversionError('conversion_busy');
      await expect(setup({ files, details: { film } }).start(both)).resolves.toMatchObject({
        selection: { subtitles: null, forcedSubtitles: '4' },
        conversion: { picture: true },
      });
      await expect(setup({ files, details: { film }, refuse }).start(both)).resolves.toMatchObject({
        selection: { subtitles: null, forcedSubtitles: null },
        conversion: null,
      });
      // Someone who picks them is told instead.
      await expect(
        setup({ files, details: { film }, refuse }).start({ ...both, subtitles: '5' }),
      ).rejects.toMatchObject({ code: 'conversion_busy' });
    });

    it('offers no pictures, and plays the main audio, for a client that knows no segments', async () => {
      const { start } = setup({ files, details: { film } });
      const session = await start({ formats, audio: 2, subtitles: '5' });
      expect(session.subtitles.map(({ id }) => id)).toEqual(['3']);
      expect(session.selection).toEqual({ audio: 1, subtitles: null, forcedSubtitles: null });
    });
  });

  describe('with several audio tracks', () => {
    const track = { name: null, default: false, commentary: false, codec: 'aac', audioDescription: false };
    const audio = [
      { ...track, index: 1, language: 'jpn' },
      { ...track, index: 2, language: 'eng' },
    ] as FileDetails['audio'];
    const formats = [{ ...FORMATS[0]!, audio: ['aac'] }];
    const both = { formats, segments: { video: FORMATS[0]!.video, audio: ['aac'] } };
    function film(more: Partial<FileDetails> = {}) {
      const result = video('h264', 1080) as { details: FileDetails };
      Object.assign(result.details, { audio, ...more });
      return result as ProbeResult;
    }

    it('offers only those that it can play', async () => {
      const { start } = setup({ files: [row('film')], details: { film: film() } });
      const indexes = async (request: object) => (await start(request)).audio.map(({ index }) => index);
      await expect(indexes(both)).resolves.toEqual([1, 2]);
      await expect(indexes({ formats })).resolves.toEqual([1]);
    });

    it('goes by the numbers of a pick only in the file that they are about', async () => {
      const subtitles = ['eng', 'ger'].map((language, index) => ({
        ...{ ...track, index: index + 3, codec: 'subrip', language },
        ...{ forced: false, hearingImpaired: false },
      }));
      const english = { language: 'en', forced: false, hearingImpaired: false };
      const { start } = setup({
        ...{ files: [row('film')], details: { film: film({ subtitles }) } },
        preferences: { audio: { language: 'ja', audioDescription: false }, subtitles: english },
      });
      const { fileId } = await start(both);
      const pick = { ...both, audio: 2, subtitles: '4' };
      await expect(start({ ...pick, fileId })).resolves.toMatchObject({
        selection: { audio: 2, subtitles: '4' },
      });
      await expect(start({ ...pick, fileId: 'other' })).resolves.toMatchObject({
        ...{ fileId, selection: { audio: 1, subtitles: '3' } },
      });
      // No subtitles are none in every file.
      await expect(start({ ...pick, subtitles: null, fileId: 'other' })).resolves.toMatchObject({
        selection: { subtitles: null },
      });
    });

    it('has another id for a changed file, and never its path', async () => {
      const idOf = async (more: Partial<PlaybackFile>, size = 10) => {
        const { start } = setup({ files: [row('film', more)], details: { film: film() }, size });
        return (await start(both)).fileId;
      };
      const first = await idOf({});
      await expect(idOf({})).resolves.toBe(first);
      await expect(idOf({ size: 11 }, 11)).resolves.not.toBe(first);
      expect(first).toMatch(/^[0-9a-f]{16}$/);
    });
  });

  it('ends the session that it replaces, but not that of someone else', async () => {
    const { start, sessions } = setup({ files: [row('a')], details: { a: video('h264', 480) } });
    const { id } = await start();
    const other = sessions.start({ userId: 'bert' } as PlaybackSource);
    await start({ replaces: id });
    await start({ replaces: other });
    expect(sessions.keepAlive(id, 'anna')).toBe(false);
    expect(sessions.keepAlive(other, 'bert')).toBe(true);
  });

  const segments = { video: [{ codec: 'h264', maxBitDepth: 8 }], audio: [] };

  it.each([
    new ConversionError('conversion_busy'),
    new ToolMissingError('ffmpeg'),
    new MediaFileError('file_io_error'),
  ])('plays a smaller file when the best one cannot be converted: %s', async (error) => {
    const { start, started, converted } = setup({
      files: [row('large'), row('small')],
      details: { large: video('hevc', 1080), small: video('h264', 720) },
      refuse: () => error,
    });
    expect(await start({ segments })).toMatchObject({ conversion: null, contentType: 'video/mp4' });
    expect(converted).toHaveLength(1);
    expect(started).toMatchObject([{ path: '/movies/small.mp4' }]);
  });

  it('says why the best file cannot be converted when no other one plays', async () => {
    const { start, started } = setup({
      files: [row('small'), row('large')],
      details: { large: video('hevc', 1080), small: video('hevc', 720) },
      refuse: ({ path }) =>
        new ConversionError(path.includes('large') ? 'conversion_busy' : 'file_changed'),
    });
    await expect(start({ segments })).rejects.toMatchObject({ code: 'conversion_busy' });
    expect(started).toEqual([]);
  });

  it('does not hide a bug behind another file', async () => {
    const { start } = setup({
      files: [row('large'), row('small')],
      details: { large: video('hevc', 1080), small: video('h264', 720) },
      refuse: () => new TypeError('a bug'),
    });
    await expect(start({ segments })).rejects.toThrow('a bug');
  });

  it('uses another version when one is damaged or out of reach', async () => {
    const { start, started } = setup({
      files: [row('offline'), row('damaged'), row('fine')],
      details: { damaged: { error: 'not_recognized' }, fine: video('h264', 480) },
      unreachable: ['offline'],
    });
    await start();
    expect(started).toMatchObject([{ path: '/movies/fine.mp4' }]);
  });

  it('reads a file again that changed since the last scan', async () => {
    const { start, read } = setup({
      files: [row('film')],
      details: { film: video('h264', 480) },
      size: 11,
    });
    await start();
    expect(read).toHaveBeenCalledOnce();
  });

  it.each([
    ['not_found', { files: null }],
    ['not_found', { files: [row('film')], allowed: false }],
    ['no_file', { files: [] }],
    ['file_gone', { files: [row('film', { gone: true })] }],
    ['file_unreadable', { files: [row('film')], details: { film: { error: 'empty_file' } } }],
    ['folder_unresponsive', { files: [row('film')], unreachable: ['film'] }],
    ['format_not_supported', { files: [row('film')], details: { film: video('hevc', 480) } }],
    ['format_not_supported', { files: [row('film')], details: { film: video('h264', 480, 'avi') } }],
  ] as Array<[string, Parameters<typeof setup>[0]]>)('answers %s', async (code, options) => {
    const { start, started } = setup(options);
    await expect(start()).rejects.toMatchObject({ code });
    expect(started).toEqual([]);
  });
});
