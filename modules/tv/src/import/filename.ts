/**
 * Episode filename parse rules (issue #87) — pure logic, no I/O.
 *
 * Turns a media-server file path into season/episode numbers for the TV
 * import engine (#88). Runs only as a fallback when the media server does
 * not report numbering itself (walker details, issue #86).
 *
 * Supported patterns (case-insensitive, separators . _ - + and spaces all
 * normalize the same):
 *   - S01E02 / S1E2 / "S01 E02"
 *   - multi-episode: S01E02E03, S01E02-E03, S01E02 03
 *   - 1x02 shorthand
 *   - S00Exx → season 0 (specials)
 *
 * Everything else is reported, never guessed:
 *   - no_season: "Episode 5" without a season token
 *   - ambiguous: conflicting numbering tokens in one filename
 *   - no_numbering: nothing recognizable (quality/release tokens only)
 */

export type FilenameParseReason = 'no_season' | 'ambiguous' | 'no_numbering';

export type FilenameParseResult =
  | { kind: 'parsed'; seasonNumber: number; episodes: number[] }
  | { kind: 'unparsed'; reason: FilenameParseReason };

/** Digits must not run into more digits or letters ("1080p", "x264" stay out). */
const DIGIT_BOUNDARY = '(?![0-9a-z])';

/**
 * SxxExx with optional multi-episode continuations. The continuation group
 * accepts "E03" (joined or separated), "-03" and " 03" forms; separators are
 * normalized to spaces beforehand, so only the E-prefix or bare digits can
 * continue. A bare-number continuation like " 720" is indistinguishable from
 * an episode number and parsed as one — documented trade-off.
 */
const SEASON_EPISODE_PATTERN = new RegExp(
  String.raw`(?:^|[^0-9a-z])s(\d{1,3})\s*e(\d{1,3})((?:\s*e?\s*\d{1,3})*)${DIGIT_BOUNDARY}`,
  'gi',
);

/** 1x02 shorthand; the lookbehind keeps "1080x1920"-style resolutions out. */
const SHORTHAND_PATTERN = new RegExp(
  String.raw`(?<![0-9])(\d{1,3})x(\d{1,3})${DIGIT_BOUNDARY}`,
  'gi',
);

const EPISODE_WORD_PATTERN = /(?:^|[^0-9a-z])(?:episode|ep)\.?\s*(\d{1,3})/i;

function baseName(path: string): string {
  const normalized = path.replaceAll('\\', '/');
  const segments = normalized.split('/');
  return segments[segments.length - 1] ?? '';
}

function stripExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Release separators (. _ - +) all become single spaces; case folds. */
function normalize(name: string): string {
  return stripExtension(name).toLowerCase().replaceAll(/[._+-]+/g, ' ').trim();
}

function collectEpisodes(continuation: string, first: number): number[] {
  const episodes = [first];
  for (const match of continuation.matchAll(/\d{1,3}/g)) {
    const value = Number(match[0]);
    if (!episodes.includes(value)) {
      episodes.push(value);
    }
  }
  return episodes;
}

export function parseEpisodePath(path: string): FilenameParseResult {
  const text = normalize(baseName(path));

  const seasonTokens = [...text.matchAll(SEASON_EPISODE_PATTERN)];
  const shorthandTokens = [...text.matchAll(SHORTHAND_PATTERN)];

  if (seasonTokens.length + shorthandTokens.length > 1) {
    return { kind: 'unparsed', reason: 'ambiguous' };
  }

  const seasonToken = seasonTokens[0];
  if (seasonToken) {
    const [, season, episode, continuation = ''] = seasonToken;
    return {
      kind: 'parsed',
      seasonNumber: Number(season),
      episodes: collectEpisodes(continuation, Number(episode)),
    };
  }

  const shorthand = shorthandTokens[0];
  if (shorthand) {
    const [, season, episode] = shorthand;
    return { kind: 'parsed', seasonNumber: Number(season), episodes: [Number(episode)] };
  }

  if (EPISODE_WORD_PATTERN.test(text)) {
    return { kind: 'unparsed', reason: 'no_season' };
  }
  return { kind: 'unparsed', reason: 'no_numbering' };
}