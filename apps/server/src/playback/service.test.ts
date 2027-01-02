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
import type { AudiobookToPlay, PlaybackFile } from './store.js';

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
  files = null,
  audiobook = null,
  savedMs = null,
  unread = [],
  notThere = [],
  audiobookWaitMs,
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
  files?: PlaybackFile[] | null;
  audiobook?: AudiobookToPlay | null;
  /** Where the user stopped in the audiobook. */
  savedMs?: number | null;
  /** Files that no scan has read yet. */
  unread?: string[];
  /** Files that are not on the drive. */
  notThere?: string[];
  audiobookWaitMs?: number;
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
    store: {
      files: async () => files,
      audiobook: async () => audiobook,
      nextEpisode: async () => null,
    },
    details: {
      files: async (ids) =>
        new Map(
          ids.map((id) => {
            const stored = new Map(Object.entries(details)).get(id) ?? null;
            return [id, { file: row(id), stored: unread.includes(id) ? null : stored }];
          }),
        ),
    },
    progress: {
      title: async (userId) => {
        const state = {
          ...{ positionMs: savedMs, durationMs: null, place: null, fraction: null },
          ...{ isEnded: false, playedAt: null, recordedAt: DATE },
        };
        return { state: userId === 'anna' ? state : null, notInterested: false, hasFile: true };
      },
    },
    reader: { read, details: async (id) => new Map(Object.entries(details)).get(id) ?? null },
    access: {
      async resolve(path) {
        if (unreachable.some((id) => path.includes(id))) {
          throw new MediaFileError('folder_unresponsive');
        }
        if (notThere.some((id) => path.includes(`/${id}.`))) throw new MediaFileError('file_not_found');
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
    audiobookWaitMs,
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

  describe('with an audiobook of several files', () => {
    const BOOK = { type: 'audiobook' as const, id: '00000000-0000-4000-8000-000000000002' };
    const MP3: PlaybackFormat[] = [{ container: 'mp3', video: [], audio: ['mp3'] }];
    const SEGMENTS = { video: [], audio: ['aac'] };
    const sound = (durationMs: number | null, codec = 'mp3'): ProbeResult => ({
      details: {
        ...{ container: codec, durationMs, bitRate: 1, video: null, subtitles: [], tags: null },
        audio: [{ index: 0, codec, default: true, language: null, commentary: false }],
      } as unknown as FileDetails,
    });
    const SCAN = new Date(DATE.getTime() + 1000);
    const part = (id: string, { gone = false, missing = gone }: { gone?: boolean; missing?: boolean } = {}) => ({
      ...row(id, { rootPath: '/audiobooks', path: `Book/${id}.mp3`, gone }),
      ...{ firstSeenAt: DATE, missingSince: missing ? SCAN : null, goneAt: gone ? SCAN : null },
    });
    const chapters = [{ title: 'One', startMs: 0, endMs: 3000, source: 'metadata_json' }];
    const book = (files: AudiobookToPlay['files']): AudiobookToPlay => ({
      ...{ title: 'Book', files, chapters, chaptersLocked: false },
    });
    const details = { a: sound(1000), b: sound(2000), c: sound(500) };
    const audiobook = book([part('a'), part('b'), part('c')]);

    it('plays the file that holds the place, and says how the book is laid out', async () => {
      const { start, started } = setup({ audiobook, details });
      const session = await start({ title: BOOK, formats: MP3, positionMs: 1500 });
      expect(started).toMatchObject([
        { moduleId: 'audiobooks', path: '/audiobooks/Book/b.mp3', contentType: 'audio/mpeg' },
      ]);
      expect(session).toMatchObject({
        durationMs: 2000,
        audiobook: {
          ...{ durationMs: 3500, positionMs: 1500, part: 1 },
          chapters: [{ title: 'One', startMs: 0, endMs: 3000 }],
          parts: [
            { id: 'a', startMs: 0, durationMs: 1000, playable: true },
            { id: 'b', startMs: 1000, durationMs: 2000, playable: true },
            { id: 'c', startMs: 3000, durationMs: 500, playable: true },
          ],
        },
      });
      expect(JSON.stringify(session)).not.toContain('Book/');
    });

    it('goes on where the user stopped, unless another place is asked for', async () => {
      const { start } = setup({ audiobook, details, savedMs: 3100 });
      const places = [undefined, null, 0].map(async (positionMs) => {
        const session = await start({ title: BOOK, formats: MP3, positionMs });
        return [session.audiobook?.part, session.audiobook?.positionMs];
      });
      expect(await Promise.all(places)).toEqual([[2, 3100], [2, 3100], [0, 0]]);
    });

    it('converts from the place in the file, not in the book', async () => {
      const wma = { ...details, b: sound(2000, 'wmav2') };
      const { start, converted } = setup({ audiobook, details: wma });
      const session = await start({
        ...{ title: BOOK, formats: MP3, segments: SEGMENTS, positionMs: 1500 },
      });
      expect(converted).toMatchObject([{ path: '/audiobooks/Book/b.mp3', positionMs: 500 }]);
      expect(session.audiobook?.positionMs).toBe(1500);
      await expect(start({ title: BOOK, formats: MP3, positionMs: 1500 })).rejects.toMatchObject({
        code: 'format_not_supported',
      });
    });

    it('leaves out what is gone', async () => {
      const { start } = setup({ audiobook: book([part('a'), part('b', { gone: true }), part('c')]), details });
      const session = await start({ title: BOOK, formats: MP3 });
      expect(session.audiobook?.parts.map(({ id, startMs }) => [id, startMs])).toEqual([['a', 0], ['c', 1000]]);
    });

    it('keeps saved places right while a file is missing, and passes over it', async () => {
      const files = [part('a'), part('b', { missing: true }), part('c')];
      const missing = { audiobook: book(files), details, notThere: ['b'] };
      const behind = await setup({ ...missing, savedMs: 3100 }).start({ title: BOOK, formats: MP3 });
      expect(behind.audiobook).toMatchObject({ durationMs: 3500, part: 2, positionMs: 3100 });
      expect(behind.audiobook?.parts.map(({ playable }) => playable)).toEqual([true, false, true]);
      const inside = await setup({ ...missing, savedMs: 1500 }).start({ title: BOOK, formats: MP3 });
      expect(inside.audiobook).toMatchObject({ part: 2, positionMs: 3000 });
      // It may be back since the scan.
      const back = setup({ ...missing, notThere: [], savedMs: 1500 });
      expect((await back.start({ title: BOOK, formats: MP3 })).audiobook?.part).toBe(1);
      // Nothing is left behind it.
      const atEnd = setup({ audiobook: book(files.slice(0, 2)), details, notThere: ['b'] });
      await expect(
        atEnd.start({ title: BOOK, formats: MP3, positionMs: 1500 }),
      ).rejects.toMatchObject({ code: 'file_not_found' });
    });

    it('tries files that the last scan missed when it found none', async () => {
      const files = [part('a', { missing: true }), part('b', { missing: true })];
      const session = await setup({ audiobook: book(files), details }).start({ title: BOOK, formats: MP3 });
      expect(session.audiobook?.parts.map(({ playable }) => playable)).toEqual([true, true]);
    });

    it('goes on with a file that the player names, also one without a length', async () => {
      const unsized = { ...details, b: sound(null), c: sound(null) };
      const { start } = setup({ audiobook, details: unsized });
      const next = await start({ title: BOOK, formats: MP3, part: { id: 'b', positionMs: 0 } });
      expect(next).toMatchObject({ durationMs: null, audiobook: { part: 1, positionMs: 1000 } });
      const last = await start({ title: BOOK, formats: MP3, part: { id: 'c', positionMs: 0 } });
      expect(last.audiobook?.part).toBe(2);
      await expect(
        start({ title: BOOK, formats: MP3, part: { id: 'other', positionMs: 0 } }),
      ).rejects.toMatchObject({ code: 'no_file' });
    });

    it('says that a damaged last file does not play, and not where the one before ends', async () => {
      const damaged = { ...details, c: { error: 'not_recognized' as const } };
      const { start } = setup({ audiobook, details: damaged });
      const session = await start({ title: BOOK, formats: MP3, positionMs: 1500 });
      expect(session.audiobook?.parts.at(2)).toMatchObject({ durationMs: null, playable: false });
      await expect(
        start({ title: BOOK, formats: MP3, part: { id: 'c', positionMs: 0 } }),
      ).rejects.toMatchObject({ code: 'file_unreadable' });
    });

    it('lays the book out anew when the file to play has changed', async () => {
      const { start, read } = setup({ audiobook, details, size: 20 });
      read.mockResolvedValue(sound(1800));
      const session = await start({ title: BOOK, formats: MP3, part: { id: 'a', positionMs: 0 } });
      expect(session.durationMs).toBe(1800);
      // Until the next scan, the store has nothing about this version.
      const after = setup({ audiobook, details, size: 20, unread: ['a'] });
      after.read.mockResolvedValue(sound(1800));
      const own = await after.start({ title: BOOK, formats: MP3, positionMs: 1500 });
      expect(own).toMatchObject({ durationMs: 1800, audiobook: { part: 0, positionMs: 1500 } });
      expect(own.audiobook?.parts.map(({ startMs }) => startMs)).toEqual([0, 1800, 3800]);
    });

    it('asks to wait when the files take too long to read', async () => {
      const { start, read } = setup({ audiobook, details, unread: ['a'], audiobookWaitMs: 5 });
      read.mockReturnValue(new Promise(() => undefined));
      await expect(start({ title: BOOK, formats: MP3 })).rejects.toMatchObject({
        ...{ status: 503, code: 'still_reading' },
      });
    });

    it('reads the files that no scan has read yet', async () => {
      const { start, read } = setup({ audiobook, details, unread: ['a', 'c'] });
      const session = await start({ title: BOOK, formats: MP3, positionMs: 3000 });
      expect(read.mock.calls.map(([{ id }]) => id)).toEqual(['a', 'c']);
      expect(session.audiobook).toMatchObject({ durationMs: 3500, part: 2 });
    });

    it('passes over a damaged file, but not over a drive that does not answer', async () => {
      const damaged = { ...details, a: { error: 'not_recognized' as const } };
      const { start } = setup({ audiobook, details: damaged });
      const session = await start({ title: BOOK, formats: MP3 });
      expect(session.audiobook).toMatchObject({ durationMs: null, part: 1, positionMs: 0 });

      const offline = setup({ audiobook, details, unread: ['a'] });
      offline.read.mockRejectedValue(new MediaFileError('folder_unresponsive'));
      await expect(offline.start({ title: BOOK, formats: MP3 })).rejects.toMatchObject({
        code: 'folder_unresponsive',
      });
      // A file that cannot be found has no length, like a damaged one.
      offline.read.mockRejectedValue(new MediaFileError('file_not_found'));
      const without = await offline.start({ title: BOOK, formats: MP3 });
      expect(without.audiobook).toMatchObject({ durationMs: null, part: 1 });
    });

    it('says why there is nothing to play', async () => {
      const codeOf = (options: Parameters<typeof setup>[0]) =>
        setup(options)
          .start({ title: BOOK, formats: MP3 })
          .catch((error: { code: string }) => error.code);
      expect(await codeOf({})).toBe('not_found');
      expect(await codeOf({ audiobook: book([]) })).toBe('no_file');
      const gone = [part('a', { gone: true, missing: true })];
      expect(await codeOf({ audiobook: book(gone), details })).toBe('file_gone');
      expect(await codeOf({ audiobook, details, allowed: false })).toBe('not_found');
    });
  });
});
