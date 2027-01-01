/**
 * The audiobook's `.nfo` sidecar (M24, issue #405) — pure logic, no I/O.
 *
 * An audiobook NFO is not the KODI XML the movies and TV read
 * (library-identify's nfo.ts): it is a line-based `key: value` text file
 * the audiobook tools write, with one section whose lines are the book
 * description however they are formatted. The scan reads it beside the
 * audio files, and the precedence setting decides where it lands
 * (#405): its values overwrite what the folder names and the audio tags
 * said before it, and yield to the sources after it.
 *
 * The scan is a textual pass over the lines — no markup is parsed at all,
 * so there is no DTD and no entity to resolve, whatever the file holds.
 * The reader caps the file size before reading it, and a file that says
 * nothing answers an empty source, the way a file that is not there does.
 */

import { parsePreciseDate } from '@mediarr/shared';
import type { AudiobookMetadata } from './metadata.js';
import { emptyAudiobookMetadata, parseSeriesString } from './metadata.js';
import { splitCredits } from '../folder-name.js';

/** The line that opens the description section: `book description`, alone. */
const DESCRIPTION_OPEN = /^\s*book description\s*$/i;
/** The rule that closes the description section: a line of `=` only. */
const DESCRIPTION_RULE = /^\s*=+\s*$/;

/** The keys that carry the published year, however the tool writes them. */
const DATE_KEYS = new Set([
  'copyright',
  'audible.com release',
  'audiobook copyright',
  'book copyright',
  'recording copyright',
  'release date',
  'date',
]);

/** The last four-digit run of a value: the year an NFO dates its book by. */
const YEAR_RUN = /\d{4}/g;

function extractYear(value: string): number | null {
  const years = value.match(YEAR_RUN);
  if (years === null || years.length === 0) return null;
  const last = years[years.length - 1];
  return last === undefined ? null : Number(last);
}

/**
 * Splits a list value on `,`, trimming each part and dropping the empty
 * ones. Splitting on the comma alone keeps the pass linear whatever the
 * value holds: a pattern that trims around the separator runs slow on a
 * value that carries one long run of white space and no comma at all
 * (#405 review's CodeQL finding).
 */
function splitList(value: string): string[] {
  return value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/**
 * Reads what an audiobook NFO says about the book. Never throws: a file
 * without the keys answers an empty source, and the fold leaves what the
 * earlier sources said. The description section runs to the file's end —
 * the `=` rules around it are not content — and its lines keep their
 * order and breaks.
 */
export function parseAudiobookNfo(text: string): AudiobookMetadata {
  const metadata = emptyAudiobookMetadata();
  let seriesName: string | null = null;
  let sequence: string | null = null;
  let inDescription = false;
  const descriptionLines: string[] = [];

  for (const line of text.split(/\r?\n/)) {
    if (DESCRIPTION_OPEN.exec(line) !== null) {
      inDescription = true;
      continue;
    }
    if (inDescription) {
      // The `=` rules around the description are not content; the section
      // runs to the file's end, the way audiobookshelf's NFO reader runs
      // it — whatever follows the section joins the description, and the
      // convention puts it last.
      if (DESCRIPTION_RULE.exec(line) !== null) continue;
      descriptionLines.push(line);
      continue;
    }
    // The first colon splits the key from its value — by its position, not
    // by a pattern: a lazy run before the colon goes quadratic on a line
    // that carries a long run of the separator's characters (#405
    // review's CodeQL finding), and `indexOf` is the same first colon.
    const colon = line.indexOf(':');
    if (colon === -1) continue;
    const key = line.slice(0, colon).toLowerCase().trim();
    const value = line.slice(colon + 1).trim();
    if (value === '') continue;
    switch (key) {
      case 'title': {
        // `Title: Subtitle` — the first colon-space splits the two (#405),
        // again by its position rather than by a pattern (#405 review).
        const split = value.indexOf(': ');
        if (split !== -1) {
          const title = value.slice(0, split).trim();
          const subtitle = value.slice(split + 2).trim();
          if (title !== '') metadata.title = title;
          if (subtitle !== '') metadata.subtitle = subtitle;
        } else {
          metadata.title = value;
        }
        break;
      }
      case 'author':
        metadata.authors = splitCredits(value);
        break;
      case 'narrator':
      case 'read by':
        metadata.narrators = splitCredits(value);
        break;
      case 'series name':
        seriesName = value;
        break;
      case 'position in series':
        sequence = value;
        break;
      case 'genre':
        metadata.genres = splitList(value);
        break;
      case 'tags':
        metadata.tags = splitList(value);
        break;
      case 'publisher':
        metadata.publisher = value;
        break;
      case 'asin':
        metadata.asin = value.toUpperCase();
        break;
      case 'isbn':
      case 'isbn-10':
      case 'isbn-13':
        metadata.isbn = value;
        break;
      case 'language':
      case 'lang':
        metadata.language = value;
        break;
      case 'unabridged':
        // "Unabridged: yes" is not abridged; anything else is, the way the
        // audiobook tools read the two keys (#405).
        metadata.abridged = value.toLowerCase() !== 'yes';
        break;
      case 'abridged':
        metadata.abridged = value.toLowerCase() !== 'no';
        break;
      default:
        if (DATE_KEYS.has(key)) {
          // The year goes through the shared parser: "Copyright: 0000"
          // names a year no date column keeps, and the store must not
          // hear about it — the date column refuses year zero (#405
          // review, #596's rule).
          const year = extractYear(value);
          const parsed = year === null ? null : parsePreciseDate(year);
          if (parsed !== null) {
            metadata.publishDate = parsed.date;
            metadata.publishPrecision = parsed.precision;
          }
        }
    }
  }

  // The series name and its position are two keys; a position without a
  // name is no series (#405).
  if (seriesName !== null) {
    const parsed = parseSeriesString(seriesName);
    metadata.series =
      parsed === null
        ? { name: seriesName, sequence }
        : { name: parsed.name, sequence: parsed.sequence ?? sequence };
  }
  const description = descriptionLines.join('\n').trim();
  if (description !== '') metadata.description = description;
  return metadata;
}