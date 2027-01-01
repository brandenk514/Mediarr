import { describe, expect, it, vi } from 'vitest';
import type { AudioTags, FileDetails } from '../library-details/details.js';
import type { ProbeResult } from '../library-details/ffprobe.js';
import { MAY_PASS } from '../library-details/store.js';
import { MediaFileError } from '../media-files/access.js';
import type { PendingFileRow } from './store.js';
import { createMusicReader, type MusicReadResult } from './music-reader.js';

/**
 * The music reader (M25, issue #642): the probe's AudioTags mapped into the
 * module's own tag shape, with the details store's retry split — the codes a
 * later attempt may pass (#687 review's rule) throw so the file waits for the
 * next run, and the permanent ones leave it tagless for the path to speak.
 * The probe itself (#605) is covered by its own tests; this reader stands in
 * for it, so the mapping and the error split are what is exercised here.
 */

const ROOT = '/media/music';
const TRACK_PATH = 'Radiohead/OK Computer (1997)/01 - Airbag.flac';

function musicFile(path: string): PendingFileRow {
  return {
    id: 'lf-1',
    rootFolderId: 'rf-1',
    rootPath: ROOT,
    module: 'music',
    path,
    state: 'new',
    reason: null,
    firstSeenAt: new Date(0),
    candidates: null,
    chosen: null,
  };
}

function fileDetails(tags: AudioTags | null): FileDetails {
  return {
    container: 'flac',
    durationMs: 1000,
    bitRate: null,
    video: null,
    audio: [],
    subtitles: [],
    tags,
    chapters: null,
    overdriveMarkers: null,
  };
}

function audioTags(overrides: Partial<AudioTags> = {}): AudioTags {
  return {
    title: null,
    artist: null,
    album: null,
    albumArtist: null,
    genre: null,
    date: null,
    originalDate: null,
    track: null,
    trackTotal: null,
    disc: null,
    discTotal: null,
    compilation: false,
    hasPicture: false,
    subtitle: null,
    composer: null,
    publisher: null,
    description: null,
    language: null,
    isbn: null,
    asin: null,
    series: null,
    seriesPart: null,
    grouping: null,
    musicBrainz: {
      recording: null,
      releaseTrack: null,
      release: null,
      releaseGroup: null,
      artists: [],
      albumArtists: [],
    },
    ...overrides,
  };
}

const NOW = new Date('2026-12-30T12:00:00Z');

/** What the details store has about the file: `result`, unless `stored` says otherwise. */
function detailsStore(stored: ProbeResult | null, modifiedAt = new Date(0)) {
  const file = { id: 'lf-1', rootPath: ROOT, path: TRACK_PATH, size: 1, modifiedAt, inode: '7', device: '1' };
  return { file: async () => ({ file, stored }) };
}

/** Reads one file through a reader whose probe answers `result`. */
async function readWith(
  result: ProbeResult | null,
  store = detailsStore(result),
): Promise<MusicReadResult> {
  const fileReader = { details: async () => result };
  return createMusicReader({ fileReader, store, now: () => NOW })(musicFile(TRACK_PATH));
}

describe('createMusicReader — the mapping', () => {
  it('maps the probe’s tags into the module’s tag shape', async () => {
    const result = await readWith({
      details: fileDetails(
        audioTags({
          title: 'Airbag',
          artist: 'Radiohead',
          album: 'OK Computer',
          albumArtist: 'Radiohead',
          date: '2017-06-23',
          originalDate: '1997-06-16',
          track: 1,
          disc: 2,
          compilation: true,
          musicBrainz: {
            recording: 'rec-1',
            releaseTrack: 'rt-1',
            release: 'rel-1',
            releaseGroup: 'grp-1',
            artists: ['mbid-track'],
            albumArtists: ['mbid-album'],
          },
        }),
      ),
    });
    // The rules read the release-group, release and artist ids; the
    // recording's is not persisted (#642: no slot for it), and neither are the
    // genre or the totals.
    expect(result).toEqual({
      tags: {
        title: 'Airbag',
        artist: 'Radiohead',
        album: 'OK Computer',
        albumArtist: 'Radiohead',
        date: '2017-06-23',
        originalDate: '1997-06-16',
        track: 1,
        disc: 2,
        compilation: true,
        musicBrainz: {
          releaseGroup: 'grp-1',
          release: 'rel-1',
          artists: ['mbid-track'],
          albumArtists: ['mbid-album'],
        },
      },
    });
  });

  it('answers null tags when the file carries none', async () => {
    const result = await readWith({ details: fileDetails(null) });
    expect(result).toEqual({ tags: null });
  });

  it('strips NULs, trims, and nulls the empties', async () => {
    // Postgres text and jsonb reject a NUL, and a dirty tag must not stop the
    // scan — the reader owns the sanitizing at the one place it does.
    const result = await readWith({
      details: fileDetails(
        audioTags({ title: '  Airbag\u0000 ', artist: '', album: '   ', date: '\u00001997' }),
      ),
    });
    expect(result.tags).toMatchObject({ title: 'Airbag', artist: null, album: null, date: '1997' });
  });

  it('drops the blank ids from the artist lists', async () => {
    const result = await readWith({
      details: fileDetails(
        audioTags({
          musicBrainz: {
            recording: null,
            releaseTrack: null,
            release: null,
            releaseGroup: null,
            artists: ['', '  ', 'mbid-1', 'mbid\u0000-2'],
            albumArtists: ['', 'mbid-album'],
          },
        }),
      ),
    });
    expect(result.tags?.musicBrainz).toMatchObject({
      artists: ['mbid-1', 'mbid-2'],
      albumArtists: ['mbid-album'],
    });
  });

  it('reads through the probe by the file id', async () => {
    const details = vi.fn(
      async (_fileId: string): Promise<ProbeResult | null> => ({ details: fileDetails(null) }),
    );
    const read = createMusicReader({ fileReader: { details }, store: detailsStore(null) });
    const row = musicFile(TRACK_PATH);
    const result = await read(row);
    expect(details).toHaveBeenCalledWith(row.id);
    expect(result).toEqual({ tags: null });
  });
});

describe('createMusicReader — the waits and the holes', () => {
  it.each(MAY_PASS)('holds the file when the read may pass later (%s)', async (code) => {
    const error = await readWith({ error: code }).catch((caught: unknown) => caught);
    // #687 review's rule: a read that may pass later is not "no tags" — the
    // file waits for the next run, because identifying it by its path now
    // would never be corrected.
    expect(error).toBeInstanceOf(MediaFileError);
    expect((error as MediaFileError).code).toBe('file_not_readable');
  });

  it.each(['empty_file', 'not_recognized', 'no_tracks'] as const)(
    'leaves the file tagless when the read failed for good (%s)',
    async (code) => {
      // Damaged, or no audio in it: the tags will not come, and the path
      // speaks for the file, as it does for every format without a reader.
      const result = await readWith({ error: code });
      expect(result).toEqual({ tags: null });
    },
  );

  it.each([
    ['changed while it was read', detailsStore(null)],
    ['changed minutes ago', detailsStore({ error: 'not_recognized' }, new Date('2026-12-30T11:55:00Z'))],
  ])('holds a damaged file that %s: it may still be copied (#714 review)', async (_, store) => {
    await expect(readWith({ error: 'not_recognized' }, store)).rejects.toBeInstanceOf(MediaFileError);
  });

  it('does not hold a damaged file for ever because its date is in the future', async () => {
    const store = detailsStore({ error: 'not_recognized' }, new Date('2099-01-01T00:00:00Z'));
    expect(await readWith({ error: 'not_recognized' }, store)).toEqual({ tags: null });
  });

  it('gives up on a file whose row is gone: there is nothing to link (#714 review)', async () => {
    await expect(readWith(null)).rejects.toMatchObject({ code: 'file_not_found' });
  });
});
