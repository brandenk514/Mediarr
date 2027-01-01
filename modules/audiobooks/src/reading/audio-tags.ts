/**
 * What the audio files' own tags say about a book (M24, issue #405) —
 * pure logic, no I/O.
 *
 * The tags are read from the book's first audio file, the way
 * audiobookshelf reads them (`setBookMetadataFromAudioMetaTags`): a
 * multi-file book keeps its title in the album tag and its chapter names
 * in the files' title tags, so the album leads and the title falls back
 * on it. The narrators ride in the composer tag (ID3's TCOM) and the
 * authors in the artist tag, falling back on the album artist; the
 * genres split the way `parseGenresString` splits them; and the series
 * reads the series tag — with its part tag as the sequence — or, when
 * there is no series tag, the grouping tag's `;`-separated `Name #1`
 * strings.
 *
 * The reader hands the file's tags in this shape; everything else the
 * fold carries comes from the folder names and the sidecars. The chapter
 * facts ride separately: the chapters are the audio files' own
 * (`mergeAudiobookChapters`), not a tag field.
 */

import { parsePreciseDate } from '@mediarr/shared';
import type { AudiobookMetadata } from './metadata.js';
import { emptyAudiobookMetadata, parseGenresString, parseSeriesString } from './metadata.js';
import { splitCredits } from '../folder-name.js';

/**
 * The tag fields the mapping reads. The file reader's `AudioTags`
 * carries them under the same names; the extra fields ride along
 * untouched.
 */
export interface AudiobookAudioTagFacts {
  title: string | null;
  album: string | null;
  artist: string | null;
  albumArtist: string | null;
  subtitle: string | null;
  composer: string | null;
  publisher: string | null;
  description: string | null;
  /** As written: a year, or a full date. */
  date: string | null;
  language: string | null;
  isbn: string | null;
  asin: string | null;
  series: string | null;
  seriesPart: string | null;
  grouping: string | null;
  genre: string | null;
}

/** The value trimmed, or null when it is empty after trimming. */
function text(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/**
 * The series the tags name, or null. The series tag leads; its part tag
 * is the sequence, and when both carry `;`-separated lists of the same
 * length every name pairs with the part beside it — the book's series is
 * the first of them (the schema carries one). Without a series tag, the
 * grouping tag's `Name #1` strings are read the way `parseSeriesString`
 * reads them, and the first that parses is the book's series.
 */
function seriesOf(facts: AudiobookAudioTagFacts): AudiobookMetadata['series'] {
  const series = text(facts.series);
  const part = text(facts.seriesPart);
  if (series !== null) {
    if (series.includes(';') && part !== null && part.includes(';')) {
      const names = series.split(';').map((name) => name.trim()).filter((name) => name !== '');
      const sequences = part.split(';').map((value) => value.trim()).filter((value) => value !== '');
      if (names.length > 1 && names.length === sequences.length) {
        const first = sequences[0];
        return { name: names[0] ?? '', sequence: first === undefined || first === '' ? null : first };
      }
    }
    return { name: series, sequence: part };
  }
  const grouping = text(facts.grouping);
  if (grouping !== null) {
    for (const entry of grouping.split(';')) {
      const parsed = parseSeriesString(entry);
      if (parsed !== null) return parsed;
    }
  }
  return null;
}

/**
 * Reads what the first audio file's tags say about the book. Never
 * throws and never says more than the tags carry: a tag that is absent
 * or empty says nothing, and the fold leaves what the earlier sources
 * said. The date and its precision are one value (#596): both land or
 * neither.
 */
export function parseAudiobookAudioTags(facts: AudiobookAudioTagFacts): AudiobookMetadata {
  const metadata = emptyAudiobookMetadata();
  // The album tag leads, the title tag falls back on it
  // (audiobookshelf's `tagAlbum`/`tagTitle`).
  metadata.title = text(facts.album) ?? text(facts.title);
  metadata.subtitle = text(facts.subtitle);
  metadata.description = text(facts.description);
  metadata.publisher = text(facts.publisher);
  // "und" is the ISO 639 "undetermined" code an M4B carries when it knows
  // no language: the book keeps no language rather than the code, the way
  // the probe's per-track tags already read it (#405 review).
  const language = text(facts.language);
  metadata.language = language !== null && language.toLowerCase() === 'und' ? null : language;
  metadata.isbn = text(facts.isbn);
  const asin = text(facts.asin);
  if (asin !== null) metadata.asin = asin.toUpperCase();

  const date = parsePreciseDate(text(facts.date));
  if (date !== null) {
    metadata.publishDate = date.date;
    metadata.publishPrecision = date.precision;
  }

  const narrators = splitCredits(text(facts.composer) ?? '');
  if (narrators.length > 0) metadata.narrators = narrators;
  const authors = splitCredits(text(facts.artist) ?? text(facts.albumArtist) ?? '');
  if (authors.length > 0) metadata.authors = authors;

  metadata.genres = parseGenresString(facts.genre);

  const series = seriesOf(facts);
  if (series !== null) metadata.series = series;
  return metadata;
}