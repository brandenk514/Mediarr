import { describe, expect, it, vi } from 'vitest';
import type { PlaybackFormat } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { FileDetails } from '../library-details/details.js';
import type { ProbeResult } from '../library-details/ffprobe.js';
import { MediaFileError } from '../media-files/access.js';
import { createPlaybackService } from './service.js';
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
}: {
  files: PlaybackFile[] | null;
  details?: Record<string, ProbeResult>;
  unreachable?: string[];
  size?: number;
  allowed?: boolean;
}) {
  const started: PlaybackSource[] = [];
  const sessions = createPlaybackSessions();
  const read = vi.fn(async ({ id }: { id: string }) => new Map(Object.entries(details)).get(id)!);
  const service = createPlaybackService({
    store: { files: async () => files },
    reader: { read, details: async (id) => new Map(Object.entries(details)).get(id) ?? null },
    access: {
      async resolve(path) {
        if (unreachable.some((id) => path.includes(id))) {
          throw new MediaFileError('folder_unresponsive');
        }
        return { path, rootFolderId: 'r', size, modifiedAt: DATE };
      },
    },
    sessions: {
      start(source) {
        started.push(source);
        return sessions.start(source);
      },
    },
    mayOpenModule: async () => allowed,
  });
  return { read, started, start: () => service.start({ title: TITLE, formats: FORMATS }, USER) };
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
