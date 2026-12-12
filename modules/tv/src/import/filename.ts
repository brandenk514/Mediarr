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
 *
 * Quality token extraction (issue #110) reuses the same normalization
 * pipeline — see parseQuality below.
 */

import { QUALITY_RESOLUTIONS, type TvEpisodeQuality, type TvQuality } from '@mediarr/shared';

export type FilenameParseReason = 'no_season' | 'ambiguous' | 'no_numbering';

export type FilenameParseResult =
  | { kind: 'parsed'; seasonNumber: number; episodes: number[] }
  | { kind: 'unparsed'; reason: FilenameParseReason };

/**
 * SxxExx with optional multi-episode continuations. The continuation
 * captures a flat run of e/whitespace/digit characters (no nested
 * quantifiers — see issue #100); collectEpisodes extracts the episode
 * numbers from it afterwards. The trailing lookahead keeps quality tokens
 * out ("1080p" can't become an episode number). A bare-number continuation
 * like " 720" is indistinguishable from an episode number and parsed as
 * one — documented trade-off.
 */
const SEASON_EPISODE_PATTERN =
  /(?:^|[^0-9a-z])s(\d{1,3})\s*e(\d{1,3})([e\s\d]*)(?![0-9a-z])/gi;

/** 1x02 shorthand; the lookbehind keeps "1080x1920"-style resolutions out. */
const SHORTHAND_PATTERN = /(?<![0-9])(\d{1,3})x(\d{1,3})(?![0-9a-z])/gi;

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

/**
 * Quality token extraction (issue #110) — pure logic on the same
 * normalized text as episode parsing (base name, extension stripped,
 * separators folded, case folded). Maps scene-style resolution/source
 * tags onto the static quality catalog (@mediarr/shared). A quality is
 * returned only when BOTH sides are present; one-sided files stay
 * ungraded (null) and are never guessed.
 *
 * Token matrix:
 *   - resolution: the exact catalog vocabulary (2160p, 1080p, 720p,
 *     576p, 480p). Pixel counts like "1080x1920" never match.
 *   - web: WEB, WEBDL, WEBRIP (separators fold, so "WEB-DL" normalizes
 *     to "web dl"), AMZN
 *   - bluray: BLURAY, BDRIP
 *   - hdtv: HDTV, PDTV
 *   - dvd: DVD, DVDRIP
 *
 * When the same kind of token appears more than once, the first
 * occurrence in the filename wins — a deterministic tie-break in the
 * same spirit as the bare-number continuation trade-off in #87. More
 * synonyms (4k, further streaming-service tags) can extend the matrix
 * later without changing behavior for names that already match.
 */
// Built from the code-managed catalog constant (#109), never user input —
// keeping it in sync with the catalog is the point of building it.
// eslint-disable-next-line security/detect-non-literal-regexp -- QUALITY_RESOLUTIONS is a static, code-managed constant from @mediarr/shared
const RESOLUTION_PATTERN = new RegExp(`\\b(${QUALITY_RESOLUTIONS.join('|')})\\b`, 'i');

const SOURCE_PATTERNS: ReadonlyArray<readonly [TvQuality['source'], RegExp]> = [
  ['web', /\bweb\s?dl\b|\bweb\s?rip\b|\bweb\b|\bamzn\b/i],
  ['bluray', /\bbluray\b|\bbdrip\b/i],
  ['hdtv', /\bhdtv\b|\bpdtv\b/i],
  ['dvd', /\bdvdrip\b|\bdvd\b/i],
];

function firstResolution(text: string): TvQuality['resolution'] | null {
  const token = RESOLUTION_PATTERN.exec(text)?.[1];
  // The pattern is built from the catalog vocabulary, so a match is
  // always a member; the find keeps the type honest without a cast.
  return QUALITY_RESOLUTIONS.find((value) => value === token) ?? null;
}

function firstSource(text: string): TvQuality['source'] | null {
  let source: TvQuality['source'] | null = null;
  let bestIndex = -1;
  for (const [candidate, pattern] of SOURCE_PATTERNS) {
    // Non-global regexes: exec always scans from the start, so this is
    // the first occurrence of that source. Strict < keeps the earlier
    // category on ties.
    const match = pattern.exec(text);
    if (match !== null && (bestIndex === -1 || match.index < bestIndex)) {
      source = candidate;
      bestIndex = match.index;
    }
  }
  return source;
}

export function parseQuality(path: string): TvEpisodeQuality | null {
  const text = normalize(baseName(path));
  const resolution = firstResolution(text);
  const source = firstSource(text);
  if (resolution === null || source === null) {
    return null;
  }
  return { resolution, source, gradedFrom: 'filename' };
}