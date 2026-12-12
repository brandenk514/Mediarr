import { describe, expect, it } from 'vitest';
import { EPISODE_NAMING_DEFAULT_FORMAT } from '@mediarr/shared';
import { createEpisodeNamingService, EpisodeNamingError } from './service.js';
import type { EpisodeNamingPreviewRow, EpisodeNamingStore } from './store.js';

/** In-memory stand-in so naming logic is testable without a live Postgres. */
function createFakeStore(state: {
  format?: string | null;
  previewRow?: EpisodeNamingPreviewRow | null;
} = {}): EpisodeNamingStore & { written: string[] } {
  const full = {
    format: state.format ?? null,
    previewRow: state.previewRow ?? null,
  };
  const written: string[] = [];
  return {
    written,
    async getFormat() {
      return full.format;
    },
    async setFormat(format) {
      full.format = format;
      written.push(format);
    },
    async getEpisodePreviewRow() {
      return full.previewRow;
    },
  };
}

const PILOT_ROW: EpisodeNamingPreviewRow = {
  episodeId: '11111111-1111-4111-8111-111111111111',
  seriesTitle: 'Breaking Bad',
  seasonNumber: 1,
  episodeNumber: '2',
  title: 'Pilot',
  seriesPath: '/data/media/tv/Breaking Bad (2008)',
};

async function expectError(promise: Promise<unknown>, status: number, code: string) {
  // Resolving instead of rejecting must fail the test, not pass silently.
  let caught: unknown;
  await promise.then(
    () => {
      caught = null;
    },
    (error: unknown) => {
      caught = error;
    },
  );
  expect(caught).toBeInstanceOf(EpisodeNamingError);
  const namingError = caught as EpisodeNamingError;
  expect(namingError.status).toBe(status);
  expect(namingError.code).toBe(code);
  return namingError;
}

describe('createEpisodeNamingService — format config', () => {
  it('falls back to the default format until one is stored', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    expect(await service.getFormat()).toEqual({ format: EPISODE_NAMING_DEFAULT_FORMAT });
  });

  it('returns the stored format once set', async () => {
    const store = createFakeStore();
    const service = createEpisodeNamingService({ store });
    expect(await service.setFormat('{series} S{season:00}E{episode:00}')).toEqual({
      format: '{series} S{season:00}E{episode:00}',
    });
    expect(store.written).toEqual(['{series} S{season:00}E{episode:00}']);
    expect(await service.getFormat()).toEqual({ format: '{series} S{season:00}E{episode:00}' });
  });

  it('trims before storing', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    expect(await service.setFormat('  {episode:00}  ')).toEqual({ format: '{episode:00}' });
  });

  it('rejects unknown placeholders with 400 and the offending tokens', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat('{series} - {seasn} {episode}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{seasn}', '{episode}']);
  });

  it('rejects over-long formats with 400 too_long', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    const error = await expectError(
      service.setFormat(`{series}${'x'.repeat(200)}`),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('too_long');
    expect(error.unknownPlaceholders).toBeUndefined();
  });
});

describe('createEpisodeNamingService — preview', () => {
  it('renders the filename and full path for an assigned series', async () => {
    const service = createEpisodeNamingService({
      store: createFakeStore({ previewRow: PILOT_ROW }),
    });
    expect(await service.preview(PILOT_ROW.episodeId)).toEqual({
      episodeId: PILOT_ROW.episodeId,
      fileName: 'Breaking Bad - S01E02 - Pilot',
      path: '/data/media/tv/Breaking Bad (2008)/Breaking Bad - S01E02 - Pilot',
    });
  });

  it('previews an unassigned series as the bare filename', async () => {
    const service = createEpisodeNamingService({
      store: createFakeStore({ previewRow: { ...PILOT_ROW, seriesPath: null } }),
    });
    const preview = await service.preview(PILOT_ROW.episodeId);
    expect(preview.fileName).toBe('Breaking Bad - S01E02 - Pilot');
    expect(preview.path).toBeNull();
  });

  it('uses the stored format when one exists', async () => {
    const store = createFakeStore({ previewRow: { ...PILOT_ROW, title: null } });
    const service = createEpisodeNamingService({ store });
    await service.setFormat('{series} S{season:00}E{episode:00}');
    expect((await service.preview(PILOT_ROW.episodeId)).fileName).toBe('Breaking Bad S01E02');
  });

  it('renders multi-episode ranges and specials from tracked rows', async () => {
    const service = createEpisodeNamingService({
      store: createFakeStore({
        previewRow: {
          ...PILOT_ROW,
          episodeNumber: '5-6',
          seasonNumber: 0,
          title: null,
          seriesPath: null,
        },
      }),
    });
    expect((await service.preview(PILOT_ROW.episodeId)).fileName).toBe(
      'Breaking Bad - S00E05E06 - ',
    );
  });

  it('404s on an unknown episode', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    await expectError(service.preview(PILOT_ROW.episodeId), 404, 'episode_not_found');
  });

  it('renders a format override live without storing it (issue #112)', async () => {
    const store = createFakeStore({ previewRow: PILOT_ROW });
    const service = createEpisodeNamingService({ store });
    const preview = await service.preview(
      PILOT_ROW.episodeId,
      '{series} S{season:00}E{episode:00}',
    );
    expect(preview.fileName).toBe('Breaking Bad S01E02');
    expect(preview.path).toBe('/data/media/tv/Breaking Bad (2008)/Breaking Bad S01E02');
    expect(store.written).toEqual([]);
  });

  it('lets the override win over a stored format', async () => {
    const store = createFakeStore({ previewRow: PILOT_ROW });
    const service = createEpisodeNamingService({ store });
    await service.setFormat('{episode:00}');
    expect((await service.preview(PILOT_ROW.episodeId, '{series}')).fileName).toBe(
      'Breaking Bad',
    );
  });

  it('validates the override exactly like a stored format', async () => {
    const service = createEpisodeNamingService({
      store: createFakeStore({ previewRow: PILOT_ROW }),
    });
    const error = await expectError(
      service.preview(PILOT_ROW.episodeId, '{series} - {seasn}'),
      400,
      'invalid_format',
    );
    expect(error.reason).toBe('unknown_placeholder');
    expect(error.unknownPlaceholders).toEqual(['{seasn}']);
  });

  it('rejects an invalid override before looking the episode up', async () => {
    const service = createEpisodeNamingService({ store: createFakeStore() });
    await expectError(service.preview(PILOT_ROW.episodeId, '  '), 400, 'invalid_format');
  });
});