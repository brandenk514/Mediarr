/**
 * Episode filename rendering (issue #111) — pure logic, no I/O.
 * Substitutes the shared placeholder vocabulary (@mediarr/shared
 * EPISODE_NAMING_PLACEHOLDERS) with episode data. Formats arrive
 * pre-validated (parseEpisodeNamingFormat), so an unknown `{...}` token
 * passing through as literal text is a can't-happen, not a feature.
 *
 * Token semantics:
 *   - {series}:      the tracked series title
 *   - {season:00}:   the season number zero-padded to two digits
 *                    (specials render 00)
 *   - {episode:00}:  the episode number zero-padded to two digits;
 *                    multi-episode ranges ("5-6") render scene-style —
 *                    each number padded, joined with "E" ("05E06").
 *                    Non-numeric episode data renders verbatim; it is
 *                    never guessed.
 *   - {simple title}: the episode title made filesystem-safe —
 *                    characters illegal on common filesystems become
 *                    spaces, runs collapse, ends trim. Episodes
 *                    without a title render the empty string.
 *
 * Substitution is a single pass over the FORMAT: inserted values are
 * never rescanned, so a title containing "{episode:00}" stays literal.
 */

export interface EpisodeNamingInput {
  seriesTitle: string;
  seasonNumber: number;
  /** Text episode number per the tv_episodes contract: "5" or a "5-6" range. */
  episodeNumber: string;
  title: string | null;
}

// Characters illegal (or awkward) in filenames on Windows, macOS and
// Linux. The control-character range is intentional and flat (no nested
// quantifiers, so no ReDoS surface).
// eslint-disable-next-line no-control-regex -- intentional \x00-\x1f strip: control characters are illegal in filenames on every supported OS
const UNSAFE_TITLE_CHARACTERS = /[\\/:*?"<>|\u0000-\u001f]/g;
const SPACE_RUN = / {2,}/g;
const EPISODE_PART = /^\d{1,3}$/;

function padSeason(seasonNumber: number): string {
  if (!Number.isInteger(seasonNumber) || seasonNumber < 0) {
    return String(seasonNumber);
  }
  return String(seasonNumber).padStart(2, '0');
}

function renderEpisodeNumber(episodeNumber: string): string {
  const parts = episodeNumber.split('-');
  if (parts.some((part) => !EPISODE_PART.test(part))) {
    // Ambiguous or corrupt episode data: verbatim, never guessed.
    return episodeNumber;
  }
  return parts.map((part) => part.padStart(2, '0')).join('E');
}

function renderSimpleTitle(title: string | null): string {
  if (title === null) {
    return '';
  }
  return title.replaceAll(UNSAFE_TITLE_CHARACTERS, ' ').replace(SPACE_RUN, ' ').trim();
}

function tokenValue(token: string, input: EpisodeNamingInput): string {
  switch (token) {
    case '{series}':
      return input.seriesTitle;
    case '{season:00}':
      return padSeason(input.seasonNumber);
    case '{episode:00}':
      return renderEpisodeNumber(input.episodeNumber);
    case '{simple title}':
      return renderSimpleTitle(input.title);
    default:
      // Pre-validated formats never reach this branch; keep unknown
      // tokens literal rather than guessing.
      return token;
  }
}

export function renderEpisodeFileName(format: string, input: EpisodeNamingInput): string {
  let result = '';
  let cursor = 0;
  for (;;) {
    const open = format.indexOf('{', cursor);
    if (open === -1) {
      result += format.slice(cursor);
      break;
    }
    const close = format.indexOf('}', open);
    if (close === -1) {
      // Unpaired brace: literal text to the end.
      result += format.slice(cursor);
      break;
    }
    result += format.slice(cursor, open);
    result += tokenValue(format.slice(open, close + 1), input);
    cursor = close + 1;
  }
  return result;
}