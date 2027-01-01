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
import { injectChapters } from './test-chapters.js';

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

/** An audio file's answer, with a chapters section and format tags of the tests' own (#405). */
function audioProbe(options: { chapters?: object[]; formatTags?: Record<string, string> } = {}): FileDetails {
  return detailsOf(
    parseProbe(
      JSON.stringify({
        streams: [{ index: 0, codec_type: 'audio', codec_name: 'aac' }],
        ...(options.chapters === undefined ? {} : { chapters: options.chapters }),
        format: {
          format_name: 'mov,mp4,m4a,3gp,3g2,mj2',
          duration: '12.0',
          ...(options.formatTags === undefined ? {} : { tags: options.formatTags }),
        },
      }),
    ),
  );
}

describe('the chapters embedded in a file (#405)', () => {
  it('prefers the second-valued times, and falls back on the counts behind the time base', () => {
    // An M4B counts audio samples: 4 s at 44100 Hz is 176400.
    const details = audioProbe({
      chapters: [
        { id: 0, time_base: '1/44100', start: 176400, end: 396900, start_time: 4, end_time: 9, tags: { title: 'One' } },
        { id: 1, time_base: '1/44100', start: 396900, end: 529200, tags: { title: 'Two' } },
      ],
    });
    expect(details.chapters).toEqual([
      { startMs: 4000, endMs: 9000, title: 'One' },
      { startMs: 9000, endMs: 12000, title: 'Two' },
    ]);
  });

  it('treats a missing time base as the seconds the prober assumes', () => {
    const details = audioProbe({
      chapters: [{ id: 0, start: 5, end: 9, tags: { title: 'One' } }],
    });
    expect(details.chapters).toEqual([{ startMs: 5000, endMs: 9000, title: 'One' }]);
  });

  it('leaves out a chapter without a usable start, and one past the length cap', () => {
    const details = audioProbe({
      chapters: [
        { id: 0, time_base: '1/1000', tags: { title: 'No start' } },
        { id: 1, time_base: '1/1000', start: 0, end: 1000, start_time: 0, end_time: 1, tags: { title: 'Good' } },
        // Postgres' largest integer, in milliseconds.
        { id: 2, time_base: '1/1', start: 3_000_000_000, end: 3_000_000_001, tags: { title: 'Too far' } },
      ],
    });
    expect(details.chapters).toEqual([{ startMs: 0, endMs: 1000, title: 'Good' }]);
  });

  it('keeps an end that is missing or behind its start as null', () => {
    const details = audioProbe({
      chapters: [
        { id: 0, time_base: '1/1000', start_time: 0, end_time: 5, tags: { title: 'Five' } },
        { id: 1, time_base: '1/1000', start_time: 5, tags: { title: 'No end' } },
        { id: 2, time_base: '1/1000', start_time: 6, end_time: 3, tags: { title: 'Backwards' } },
      ],
    });
    expect(details.chapters).toEqual([
      { startMs: 0, endMs: 5000, title: 'Five' },
      { startMs: 5000, endMs: null, title: 'No end' },
      { startMs: 6000, endMs: null, title: 'Backwards' },
    ]);
  });

  it('sorts the chapters by their start', () => {
    const details = audioProbe({
      chapters: [
        { id: 1, time_base: '1/1000', start_time: 9, end_time: 12, tags: { title: 'Three' } },
        { id: 0, time_base: '1/1000', start_time: 0, end_time: 4, tags: { title: 'One' } },
        { id: 2, time_base: '1/1000', start_time: 4, end_time: 9, tags: { title: 'Two' } },
      ],
    });
    expect(details.chapters?.map(({ title }) => title)).toEqual(['One', 'Two', 'Three']);
  });

  it('caps a damaged chapter table at a thousand', () => {
    const many = Array.from({ length: 1005 }, (_, index) => ({
      id: index,
      time_base: '1/1000',
      start_time: index,
      end_time: index + 1,
      tags: { title: `Ch ${index}` },
    }));
    expect(audioProbe({ chapters: many }).chapters).toHaveLength(1000);
  });

  it('answers null for a file without chapters, and keeps a titleless chapter titleless', () => {
    expect(audioProbe().chapters).toBeNull();
    expect(audioProbe({ chapters: [] }).chapters).toBeNull();
    const details = audioProbe({ chapters: [{ id: 0, time_base: '1/1000', start_time: 0, end_time: 1 }] });
    expect(details.chapters).toEqual([{ startMs: 0, endMs: 1000, title: null }]);
  });
});

const MARKERS = (inner: string) =>
  `<?xml version="1.0" encoding="utf-8"?><OverDriveMediaMarkers>${inner}</OverDriveMediaMarkers>`;

describe('the OverDrive media markers (#405)', () => {
  it('reads the markers of a file, in the times they write', () => {
    const details = audioProbe({
      formatTags: {
        'OverDrive MediaMarkers': MARKERS(
          '<Marker><Name>Chapter One</Name><Time>0:00.000</Time></Marker>' +
            '<Marker><Name>Chapter Two</Name><Time>15:51.000</Time></Marker>' +
            '<Marker><Name>Chapter Three</Name><Time>1:02:03.500</Time></Marker>',
        ),
      },
    });
    expect(details.overdriveMarkers).toEqual([
      { title: 'Chapter One', timeMs: 0 },
      { title: 'Chapter Two', timeMs: 951_000 },
      { title: 'Chapter Three', timeMs: 3_723_500 },
    ]);
  });

  it('decodes the entities in a marker name, and resolves none beyond them', () => {
    const details = audioProbe({
      formatTags: {
        'OverDrive MediaMarkers': MARKERS(
          '<Marker><Name>&amp;lt; &amp;amp; &#65;</Name><Time>0:01</Time></Marker>' +
            '<Marker><Name>&xxe;</Name><Time>0:02</Time></Marker>' +
            '<Marker><Name>A&#0;B</Name><Time>0:03</Time></Marker>',
        ),
      },
    });
    expect(details.overdriveMarkers).toEqual([
      { title: '&lt; &amp; A', timeMs: 1000 },
      { title: '&xxe;', timeMs: 2000 },
      // `&#0;` is no character: a NUL is the byte sequence Postgres text
      // rejects, and it used to reach the store and answer 22021 (#405
      // review). The reference decodes to nothing, and the name stands.
      { title: 'AB', timeMs: 3000 },
    ]);
  });

  it.each([['abc'], [''], ['-1:00'], ['1:2:3:4'], ['596273:59:59']])(
    'leaves out a marker whose time is %j',
    (time) => {
    const details = audioProbe({
      formatTags: {
        'OverDrive MediaMarkers': MARKERS(
          `<Marker><Name>Bad</Name><Time>${time}</Time></Marker>` +
            '<Marker><Name>Good</Name><Time>0:01</Time></Marker>',
        ),
      },
    });
    expect(details.overdriveMarkers).toEqual([{ title: 'Good', timeMs: 1000 }]);
  });

  it('answers null when the tag is absent or holds no marker at all', () => {
    expect(audioProbe().overdriveMarkers).toBeNull();
    const empty = audioProbe({
      formatTags: { 'OverDrive MediaMarkers': '<?xml version="1.0"?><OverDriveMediaMarkers></OverDriveMediaMarkers>' },
    });
    expect(empty.overdriveMarkers).toBeNull();
  });

  it('carries no markers on a video file', () => {
    const details = detailsOf(
      parseProbe(
        JSON.stringify({
          streams: [
            { index: 0, codec_type: 'video', codec_name: 'hevc' },
            { index: 1, codec_type: 'audio', codec_name: 'aac' },
          ],
          format: {
            format_name: 'matroska',
            duration: '1',
            tags: { 'OverDrive MediaMarkers': MARKERS('<Marker><Name>One</Name><Time>0:00</Time></Marker>') },
          },
        }),
      ),
    );
    expect(details.overdriveMarkers).toBeNull();
  });

  it('reads a value that never closes linearly, and no more than its cap', () => {
    // The scan runs over the capped value once, tag by tag; a marker whose
    // close never comes says nothing, and the value's length caps it.
    const unclosed = audioProbe({
      formatTags: { 'OverDrive MediaMarkers': '<OverDriveMediaMarkers><Marker><Name>One<Time>0:01' },
    });
    expect(unclosed.overdriveMarkers).toEqual([]);
    const fat = '<Marker><Name>' + 'x'.repeat(1000) + '</Name><Time>0:01</Time></Marker>';
    const many = audioProbe({ formatTags: { 'OverDrive MediaMarkers': MARKERS(fat.repeat(200)) } });
    expect(many.overdriveMarkers!.length).toBeGreaterThan(0);
    expect(many.overdriveMarkers!.length).toBeLessThan(200);
  });
});

describe('the audiobook tags (#405)', () => {
  it('reads the tags under the names the prober reads them under', () => {
    const details = audioProbe({
      formatTags: {
        subtitle: 'A Sequel',
        composer: 'Andy Serkis',
        publisher: 'Podium',
        description: 'A synopsis.',
        language: 'eng',
        isbn: '9780000000001',
        asin: 'B001234XYZ',
        series: 'The Long Earth',
        seriesPart: '3',
        grouping: 'Grouped',
      },
    });
    expect(details.tags).toMatchObject({
      subtitle: 'A Sequel',
      composer: 'Andy Serkis',
      publisher: 'Podium',
      description: 'A synopsis.',
      language: 'eng',
      isbn: '9780000000001',
      asin: 'B001234XYZ',
      series: 'The Long Earth',
      seriesPart: '3',
      grouping: 'Grouped',
    });
  });

  it('reads the atom names an M4B carries, and the frames an MP3 carries', () => {
    // TIT1 arrives as `grouping` from an MP3 and as `tit1` from an M4B;
    // the frame aliases cover the old files that carry them raw.
    const m4b = audioProbe({
      formatTags: { tit3: 'Sub', tcom: 'Narrator', tpub: 'Pub', tit1: 'Series Name', mvnm: 'Show', mvin: '1' },
    });
    expect(m4b.tags).toMatchObject({
      subtitle: 'Sub',
      composer: 'Narrator',
      publisher: 'Pub',
      grouping: 'Series Name',
      series: 'Show',
      seriesPart: '1',
    });
    const mp3 = audioProbe({ formatTags: { comm: 'Comment text', grp1: 'Grouped' } });
    expect(mp3.tags).toMatchObject({ description: 'Comment text', grouping: 'Grouped' });
    // The description tag stands ahead of the comment behind it, and runs
    // longer than a title.
    expect(audioProbe({ formatTags: { description: 'The one.', comment: 'Not this.' } }).tags!.description).toBe(
      'The one.',
    );
    expect(audioProbe({ formatTags: { desc: 'The M4B one.', comm: 'Not this.' } }).tags!.description).toBe(
      'The M4B one.',
    );
    const long = audioProbe({ formatTags: { description: 'x'.repeat(20_000) } }).tags!;
    expect(long.description).toHaveLength(10_000);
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

  it('reads the chapters embedded in an M4B', async () => {
    // ffmpeg copies chapters but never creates them, so the fixture injects
    // a Matroska chapter table and remuxes it to M4B (#405).
    generate('chapters-src.mkv', '-f', 'lavfi', '-i', 'sine=d=12');
    injectChapters(join(base, 'chapters-src.mkv'), join(base, 'chapters-chapped.mkv'), [
      { title: 'Chapter One', startMs: 0, endMs: 4000 },
      { title: 'Chapter Two', startMs: 4000, endMs: 9000 },
      { title: 'Chapter Three', startMs: 9000, endMs: 12000 },
    ]);
    const { status, stderr } = spawnSync('ffmpeg', [
      '-v', 'error', '-y',
      '-i', join(base, 'chapters-chapped.mkv'),
      '-c', 'copy', '-map_chapters', '0', '-f', 'mp4', join(base, 'book.m4b'),
    ]);
    if (status !== 0) throw new Error(String(stderr));
    const details = detailsOf(await probe('book.m4b'));
    expect(details.container).toBe('mp4');
    expect(details.chapters?.map(({ title }) => title)).toEqual([
      'Chapter One',
      'Chapter Two',
      'Chapter Three',
    ]);
    // The times survive the remux within the container's clock.
    const starts = [0, 4000, 9000];
    const ends = [4000, 9000, 12000];
    details.chapters?.forEach((chapter, index) => {
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs(chapter.startMs - (starts[index] ?? 0))).toBeLessThanOrEqual(25);
      // eslint-disable-next-line security/detect-object-injection -- index comes from the iteration over chapters above
      expect(Math.abs((chapter.endMs ?? -1) - (ends[index] ?? 0))).toBeLessThanOrEqual(25);
    });
  });

  it('reads the OverDrive media markers an M4B and an MP3 carry', async () => {
    const markers = MARKERS(
      '<Marker><Name>Chapter One</Name><Time>0:00.000</Time></Marker>' +
        '<Marker><Name>Chapter Two</Name><Time>0:30.000</Time></Marker>',
    );
    generate(
      'marked.m4a',
      ...SOUND,
      '-movflags', 'use_metadata_tags',
      '-metadata', `OverDrive MediaMarkers=${markers}`,
      '-c:a', 'aac',
    );
    generate('marked.mp3', ...SOUND, '-metadata', `OverDrive MediaMarkers=${markers}`);
    for (const name of ['marked.m4a', 'marked.mp3']) {
      const details = detailsOf(await probe(name));
      expect(details.overdriveMarkers, name).toEqual([
        { title: 'Chapter One', timeMs: 0 },
        { title: 'Chapter Two', timeMs: 30_000 },
      ]);
    }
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
