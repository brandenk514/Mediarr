import {
  clearTitleYearMatch,
  type LibraryFileCandidate,
  type LibraryFileCandidates,
  type LibraryFileReason,
  type LibraryFileState,
  type TvEpisodeQuality,
} from '@mediarr/shared';
import { toAirDate } from '../metadata/refresh.js';
import {
  TvMetadataError,
  type TvIdentifyProvider,
  type TvMetadataErrorReason,
  type TvSeriesMatch,
} from '../metadata/types.js';
import { qualityRank } from '../quality/grade.js';
import { parseQuality } from './filename.js';
import type { TvEpisodeFileRow, TvIdentifySeriesRow, TvIdentifyStore } from './identify-store.js';
import { readNumbering, type EpisodeNumbering } from './numbering.js';
import {
  compactTitle,
  fileSeriesName,
  folderSeriesName,
  parseSeriesName,
  placeOf,
  sharesTitle,
  type SeriesClaim,
  type SeriesName,
} from './series-name.js';

/**
 * Identifies the TV files of the root folders (M25, issue #641): which series a
 * folder is, decided once, and which episodes each of its files holds.
 *
 * The series, in this order: the one that other files of the folder have
 * already, so a person's correction holds for new files too; an id in the
 * folder's name; `tvshow.nfo`; a tracked series with the title and year; a TMDB
 * search. Only a clear match counts. A wrong link is worse than none, because
 * nothing looks at the file again.
 *
 * A folder speaks for a file unless the file names another series and nothing
 * marks the folder as a series: `Kids/Bluey S01E01.mkv` is Bluey. Such files
 * are decided by their own name, once per name.
 *
 * A series is only created with its first file. One without any would count as
 * missing altogether, and be downloaded.
 */

export interface TvSeriesIds {
  tmdbId: number | null;
  imdbId: string | null;
  tvdbId: string | null;
}

export interface TvSeriesNfo extends TvSeriesIds {
  title: string | null;
  year: number | null;
}

/** A row of `library_files`. */
export interface TvLibraryFile {
  id: string;
  rootFolderId: string;
  rootPath: string;
  /** Relative to the root folder. */
  path: string;
  state: LibraryFileState;
  firstSeenAt: Date;
  /** What a person chose for the file (#645); it outranks every rule here. */
  choice?: TvFileChoice | null;
}

export interface TvFileChoice {
  seriesId: string;
  /** For a file whose name does not say which episode it is; null to go by the name. */
  episode: { season: number; episode: number } | null;
}

export type TvIdentifyOutcome =
  /** `created`: the series is new. */
  | { outcome: 'linked'; seriesId: string; created: boolean }
  /** Every episode in it has a better file, or one of its own. */
  | { outcome: 'version'; seriesId: string }
  | {
      outcome: 'unidentified';
      reason: Extract<LibraryFileReason, 'no_clear_match' | 'no_episode_number'>;
      candidates: LibraryFileCandidates;
    }
  /** `repeated`: an earlier file of the run got the answer, and nothing was asked again. */
  | { outcome: 'waiting'; reason: TvMetadataErrorReason; repeated: boolean };

export interface TvIdentifyDeps {
  store: TvIdentifyStore;
  /** Null without a TMDB key: series are then named after their folders. */
  provider: TvIdentifyProvider | null;
  parseIds: (name: string) => TvSeriesIds;
  /** The `tvshow.nfo` of a folder. Throws when it cannot be read right now. */
  readNfo: (file: TvLibraryFile, folder: string) => Promise<TvSeriesNfo | null>;
  now?: () => Date;
}

/** A series to link files to. Without an id it is not in the library yet. */
interface Series {
  id: string | null;
  tmdbId: number | null;
  title: string;
  firstAiredAt: Date | null;
}

type Decision = Series | { candidates: LibraryFileCandidates };

/** What the files of one folder, or of one name in it, have in common. */
interface Unit {
  key: string;
  folder: string | null;
  /** Null when the files go by their own name. */
  folderName: string | null;
  name: SeriesName | null;
}

interface CatalogueEpisode {
  season: number;
  episode: number;
  /** YYYY-MM-DD */
  airDate: string | null;
}

const MAX_CANDIDATES = 5;
/** Names of a series' folder may be one year off. */
const MAX_YEARS_APART = 1;

/** Ends the decision about a file, wherever in it the provider failed. */
class ProviderWait extends Error {
  constructor(readonly reason: TvMetadataErrorReason) {
    super('The metadata provider did not answer');
  }
}

/** Null when the provider does not know it; any other failure makes the file wait. */
async function ask<T>(question: Promise<T>): Promise<T | null> {
  try {
    return await question;
  } catch (error) {
    if (!(error instanceof TvMetadataError)) throw error;
    if (error.reason === 'not_found') return null;
    throw new ProviderWait(error.reason);
  }
}

/**
 * What the files of one series in a folder have in common, for a list that shows
 * them as one (#645); the same for the files that are decided together.
 */
export function seriesUnitOf(
  path: string,
  parseIds: TvIdentifyDeps['parseIds'],
): { key: string; folder: string | null; name: string | null } {
  const { key, folder, folderName, name } = unitOf(path, parseIds);
  return {
    key: `${folder ?? ''}\0${key}`,
    folder: folderName === null ? null : folder,
    name: folderName ?? name?.written ?? null,
  };
}

/**
 * The season and episodes that a file's name says outright; null for a name with
 * a date, or a number without a season. For showing how well a series fits (#645).
 */
export function numberedEpisodesOf(path: string): { season: number; episodes: number[] } | null {
  const numbering = readNumbering(path, fileSeriesName(path));
  if (numbering === null || numbering.kind === 'date') return null;
  const season = numbering.season ?? placeOf(path).season;
  return season === null ? null : { season, episodes: numbering.episodes };
}

function yearOf(date: Date | null): number | null {
  return date?.getUTCFullYear() ?? null;
}

function yearsConflict(a: number | null, b: number | null): boolean {
  return a !== null && b !== null && Math.abs(a - b) > MAX_YEARS_APART;
}

function unitOf(path: string, parseIds: TvIdentifyDeps['parseIds']): Unit {
  const place = placeOf(path);
  const { folder, folderName } = place;
  const own = fileSeriesName(path);
  const ofFolder = folderName === null ? null : folderSeriesName(folderName);
  // The file may have the year that its folder lacks.
  const hasYear = ofFolder?.year === null && own?.year != null && sharesTitle(ofFolder, own);
  const byFolder: Unit = { key: '', folder, folderName, name: hasYear ? own : (ofFolder ?? own) };
  const byName: Unit = {
    key: own === null ? '' : compactTitle(own.written),
    folder,
    folderName: null,
    name: own,
  };
  if (folderName === null) return byName;
  if (own === null || place.inSeasonFolder) return byFolder;
  if (Object.values(parseIds(folderName)).some((id) => id !== null)) return byFolder;
  const folderYear = ofFolder?.year ?? null;
  const speaks = sharesTitle(ofFolder, own)
    ? // Two remakes can share a folder that has no year.
      folderYear !== null || own.year === null
    : folderYear !== null && !yearsConflict(folderYear, own.year);
  return speaks ? byFolder : byName;
}

/** Whether a title, as TMDB or the library has it, is the one a claim means. */
function isTitle(claim: SeriesClaim, title: string, countries: readonly string[]): boolean {
  // Only the literal reading: the series "Space 1999" is no answer to "Space".
  const form = parseSeriesName(title)?.claims[0];
  return (
    form !== undefined &&
    compactTitle(form.title) === compactTitle(claim.title) &&
    (form.country === claim.country ||
      (claim.country !== null && form.country === null && countries.includes(claim.country)))
  );
}

/** Without a provider, the year may only be in the title: "Archer (2009)". */
function yearOfRow(row: TvIdentifySeriesRow): number | null {
  return yearOf(row.firstAiredAt) ?? parseSeriesName(row.title)?.claims[0]?.year ?? null;
}

type TrackedMatch = { row: TvIdentifySeriesRow } | { rows: TvIdentifySeriesRow[]; tie: boolean };

/**
 * The tracked series that a claim means. A row whose year is not known yet can
 * be the one, but not when another row has the title too.
 */
function matchTracked(claim: SeriesClaim, all: readonly TvIdentifySeriesRow[]): TrackedMatch {
  const rows = all.filter((row) => isTitle(claim, row.title, []));
  const dated = rows.map((row) => ({
    title: '',
    year: yearOfRow(row),
    row,
  }));
  const [only] = dated;
  if (only !== undefined && dated.length === 1 && !yearsConflict(claim.year, only.year)) {
    return { row: only.row };
  }
  const clear = clearTitleYearMatch({ title: '', year: claim.year }, dated);
  if (clear.status === 'clear') return { row: clear.match.row };
  // Rows that are all from other years are other series.
  return { rows, tie: dated.some(({ year }) => !yearsConflict(claim.year, year)) };
}

function toSeries({ id, tmdbId, title, firstAiredAt }: TvIdentifySeriesRow): Series {
  return { id, tmdbId, title, firstAiredAt };
}

function toCandidate(series: Series): LibraryFileCandidate {
  return {
    // As for movies, a tracked title goes by its own id.
    tmdbId: series.id === null ? series.tmdbId : null,
    movieId: null,
    seriesId: series.id,
    title: series.title,
    year: yearOf(series.firstAiredAt),
  };
}

function fromMatch(match: TvSeriesMatch): Series {
  return {
    id: null,
    tmdbId: match.tmdbId,
    title: match.title,
    firstAiredAt: toAirDate(match.firstAiredAt),
  };
}

/** Whether the grade beats the other; an ungraded file beats nothing. */
function isBetter(a: TvEpisodeQuality | null, b: TvEpisodeQuality | null): boolean {
  const rank = a === null ? null : qualityRank(a);
  const other = b === null ? null : qualityRank(b);
  return rank !== null && (other === null || rank < other);
}

function holdsSeveral(path: string | null): boolean {
  if (path === null) return false;
  const numbering = readNumbering(path, null);
  return numbering !== null && numbering.kind !== 'date' && numbering.episodes.length > 1;
}

/** The episodes a number or a date means; null when that is not certain. */
function findEpisodes(
  numbering: Exclude<EpisodeNumbering, { kind: 'numbered' }>,
  folderSeason: number | null,
  catalogue: readonly CatalogueEpisode[],
): { season: number; episodes: number[] } | null {
  if (numbering.kind === 'date') {
    const aired = catalogue.filter(({ airDate }) => airDate === numbering.date);
    const regular = aired.filter((episode) => episode.season !== 0);
    const [only, ...others] = regular.length > 0 ? regular : aired;
    return only === undefined || others.length > 0
      ? null
      : { season: only.season, episodes: [only.episode] };
  }
  const { episodes, certain } = numbering;
  const season = numbering.season ?? folderSeason;
  const has = (inSeason: number): boolean =>
    episodes.every((number) =>
      catalogue.some((known) => known.season === inSeason && known.episode === number),
    );
  if (season !== null) {
    // Without a list to compare with, the folder and the number have to do.
    const listed = catalogue.some((known) => known.season === season);
    return has(season) || (!listed && certain) ? { season, episodes } : null;
  }
  const seasons = [...new Set(catalogue.map((known) => known.season))].filter((n) => n !== 0);
  const [only, ...others] = seasons.filter(has);
  return only === undefined || others.length > 0 ? null : { season: only, episodes };
}

/**
 * One run over the waiting files. It remembers what it decided about each
 * folder, so a series of a thousand files costs one search.
 */
export function createTvIdentifier({
  store,
  provider,
  parseIds,
  readNfo,
  now = () => new Date(),
}: TvIdentifyDeps): (file: TvLibraryFile) => Promise<TvIdentifyOutcome> {
  const decisions = new Map<string, Promise<Decision>>();
  const catalogues = new Map<number, Promise<CatalogueEpisode[]>>();
  /** What the provider refused already in this run. */
  const refused = new WeakSet<Error>();

  function remember<K, T>(cache: Map<K, Promise<T>>, key: K, make: () => Promise<T>): Promise<T> {
    let known = cache.get(key);
    if (known === undefined) {
      known = make();
      cache.set(key, known);
    }
    return known;
  }

  /** The series that other files of the unit have, when it is one. */
  async function seriesOfFolder(file: TvLibraryFile, unit: Unit): Promise<Series | null> {
    const files = await store.filesInFolder({
      rootFolderId: file.rootFolderId,
      folder: unit.folder,
    });
    const ids = new Set(
      files
        .filter(({ path }) => {
          const other = unitOf(path, parseIds);
          return other.folder === unit.folder && other.key === unit.key;
        })
        .map(({ seriesId }) => seriesId),
    );
    const [id] = ids;
    if (ids.size !== 1) return null;
    const row = (await store.listSeries()).find((series) => series.id === id);
    return row === undefined ? null : toSeries(row);
  }

  /** The tracked series behind a provider's, which may not have the id yet. */
  async function settle(match: Series, claims: readonly SeriesClaim[]): Promise<Decision> {
    const all = await store.listSeries();
    const byId = all.find(({ tmdbId }) => tmdbId === match.tmdbId);
    if (byId !== undefined) return toSeries(byId);
    const year = yearOf(match.firstAiredAt);
    const names = [
      ...(parseSeriesName(match.title)?.claims ?? []),
      // A name in another language, or with the country that TMDB leaves out.
      ...claims,
    ];
    const untold = all.filter(
      (row) =>
        row.tmdbId === null &&
        !yearsConflict(year, yearOfRow(row)) &&
        names.some((claim) => isTitle(claim, row.title, [])),
    );
    const [only] = untold;
    if (only === undefined || match.tmdbId === null) return match;
    if (untold.length === 1 && (await store.adoptTmdbId(only.id, match.tmdbId))) {
      return { ...toSeries(only), tmdbId: match.tmdbId };
    }
    return { candidates: untold.slice(0, MAX_CANDIDATES).map((row) => toCandidate(toSeries(row))) };
  }

  async function seriesOfIds(
    ids: TvSeriesIds,
    claims: readonly SeriesClaim[],
    written: string | null,
  ): Promise<Decision | null> {
    if (ids.tmdbId !== null) {
      const { tmdbId } = ids;
      const row = (await store.listSeries()).find((series) => series.tmdbId === tmdbId);
      if (row !== undefined) return toSeries(row);
      if (provider === null) {
        return written === null
          ? null
          : settle({ id: null, tmdbId, title: written, firstAiredAt: null }, claims);
      }
      const series = await ask(provider.getSeries(tmdbId));
      if (series !== null) {
        return settle(
          {
            id: null,
            tmdbId,
            title: series.title,
            firstAiredAt: toAirDate(series.firstAiredAt),
          },
          claims,
        );
      }
    }
    if (provider === null) return null;
    for (const [source, id] of [['tvdb', ids.tvdbId], ['imdb', ids.imdbId]] as const) {
      if (id === null) continue;
      const match = await ask(provider.findSeriesByExternalId(source, id));
      if (match !== null) return settle(fromMatch(match), claims);
    }
    return null;
  }

  async function search(claim: SeriesClaim): Promise<{ clear: Series | null; hits: Series[] }> {
    if (provider === null) return { clear: null, hits: [] };
    // TMDB may date it a year apart, which its filter would hide.
    for (const year of claim.year === null ? [null] : [claim.year, null]) {
      const matches = (await ask(provider.findSeriesByName(claim.title, year))) ?? [];
      const named = matches
        .filter((match) =>
          [match.title, match.originalTitle].some(
            (title) => title !== null && isTitle(claim, title, match.originCountries),
          ),
        )
        .map((match) => ({ title: '', year: yearOf(toAirDate(match.firstAiredAt)), match }));
      const clear = clearTitleYearMatch({ title: '', year: claim.year }, named);
      if (clear.status === 'clear') return { clear: fromMatch(clear.match.match), hits: [] };
      if (year === null || named.some((hit) => hit.year === claim.year)) {
        return { clear: null, hits: matches.map(fromMatch) };
      }
    }
    return { clear: null, hits: [] };
  }

  async function decide(file: TvLibraryFile, unit: Unit): Promise<Decision> {
    const known = await seriesOfFolder(file, unit);
    if (known !== null) return known;

    const names = unit.name?.claims ?? [];
    const written = unit.name?.written ?? null;
    if (unit.folderName !== null) {
      const named = await seriesOfIds(parseIds(unit.folderName), names, written);
      if (named !== null) return named;
    }
    const claims = [...names];
    let title = written;
    if (unit.folder !== null) {
      const nfo = await readNfo(file, unit.folder);
      if (nfo !== null) {
        const ofNfo = nfo.title === null ? null : parseSeriesName(nfo.title);
        const year = nfo.year ?? ofNfo?.year ?? null;
        claims.unshift(...(ofNfo?.claims.map((claim) => ({ ...claim, year })) ?? []));
        title = ofNfo?.written ?? written;
        const described = await seriesOfIds(nfo, claims, title);
        if (described !== null) return described;
      }
    }

    const tracked = await store.listSeries();
    const guesses: Series[] = [];
    let tie = false;
    for (const claim of claims) {
      const match = matchTracked(claim, tracked);
      if ('row' in match) return toSeries(match.row);
      guesses.push(...match.rows.map(toSeries));
      tie ||= match.tie;
    }
    for (const claim of claims) {
      const { clear, hits } = await search(claim);
      if (clear !== null) {
        const settled = await settle(clear, claims);
        // Beside tracked series of that name a person has to choose.
        if (!tie || 'candidates' in settled || settled.id !== null) return settled;
        guesses.push(clear);
      }
      guesses.push(...hits);
    }
    if (provider === null && !tie && title !== null) {
      return { id: null, tmdbId: null, title, firstAiredAt: null };
    }
    const candidates = new Map(
      guesses.map((series) => [series.id ?? series.tmdbId, toCandidate(series)]),
    );
    return { candidates: [...candidates.values()].slice(0, MAX_CANDIDATES) };
  }

  /** Every episode of a series with its date: the library's own, or the provider's. */
  async function catalogueOf(
    series: Series,
    isEnough: (catalogue: CatalogueEpisode[]) => boolean,
  ): Promise<CatalogueEpisode[]> {
    const own =
      series.id === null
        ? []
        : (await store.listEpisodes(series.id))
            // What only a file says proves nothing about the next file.
            .filter((episode) => episode.known && /^\d+$/.test(episode.episodeNumber))
            .map((episode) => ({
              season: episode.seasonNumber,
              episode: Number(episode.episodeNumber),
              airDate: episode.airDate?.toISOString().slice(0, 10) ?? null,
            }));
    const { tmdbId } = series;
    if (provider === null || tmdbId === null || isEnough(own)) return own;
    return remember(catalogues, tmdbId, async () => {
      const details = await ask(provider.getSeries(tmdbId));
      const episodes: CatalogueEpisode[] = [];
      for (const { seasonNumber } of details?.seasons ?? []) {
        for (const episode of (await ask(provider.getSeasonEpisodes(tmdbId, seasonNumber))) ?? []) {
          episodes.push({
            season: seasonNumber,
            episode: episode.episodeNumber,
            airDate: episode.airDate,
          });
        }
      }
      return episodes;
    });
  }

  /** Whether the file takes the place of the one that the episode has. */
  function takesOver(
    current: TvEpisodeFileRow | null,
    file: TvLibraryFile,
    quality: TvEpisodeQuality | null,
    several: boolean,
  ): boolean {
    if (current === null) return true;
    if (current.libraryFileId === null) {
      // A better file that only the media server knows keeps its place. An
      // equal one is most likely this very file under the server's own path.
      return (
        current.mediaItemId === null ||
        current.filePath === `${file.rootPath}/${file.path}` ||
        !isBetter(current.quality, quality)
      );
    }
    if (current.libraryFileId === file.id || current.gone) return true;
    // This file was there first and is settled, so a person or an upgrade chose
    // the newer one over it: whatever its grade, that choice stays.
    if (
      file.state === 'identified' &&
      current.fileFirstSeenAt !== null &&
      current.fileFirstSeenAt > file.firstSeenAt
    ) {
      return false;
    }
    // An episode with a file of its own belongs to that file (#285).
    const currentHoldsSeveral = holdsSeveral(current.filePath);
    if (several !== currentHoldsSeveral) return currentHoldsSeveral;
    return isBetter(quality, current.quality);
  }

  async function link(
    file: TvLibraryFile,
    seasonId: string,
    episodes: readonly number[],
  ): Promise<boolean> {
    const quality = parseQuality(file.path);
    let linked = false;
    for (const episode of episodes) {
      const current = await store.findEpisode(seasonId, String(episode));
      if (!takesOver(current, file, quality, episodes.length > 1)) continue;
      await store.linkEpisodeFile(linkOf(file, seasonId, String(episode), current));
      linked = true;
    }
    return linked;
  }

  function linkOf(
    file: TvLibraryFile,
    seasonId: string,
    episodeNumber: string,
    current: TvEpisodeFileRow | null,
  ) {
    // A grade that came with the media server's path stays when this name has none.
    const synced = current?.libraryFileId === null ? current.quality : null;
    return {
      seasonId,
      episodeNumber,
      filePath: `${file.rootPath}/${file.path}`,
      quality: parseQuality(file.path) ?? synced,
      libraryFileId: file.id,
      addedAt: now(),
    };
  }

  /** Gives a file with several episodes those of them whose own file is gone. */
  async function fillIn(file: TvLibraryFile, existing: readonly TvEpisodeFileRow[]): Promise<void> {
    const numbering = readNumbering(file.path, unitOf(file.path, parseIds).name);
    const [first] = existing;
    if (first === undefined || numbering === null || numbering.kind === 'date') return;
    const { season, episodes } = numbering;
    // Where the media server numbers the file in another way, its name proves nothing.
    const agrees = existing.every(
      (row) =>
        row.seasonId === first.seasonId &&
        (season === null || season === row.seasonNumber) &&
        episodes.some((episode) => String(episode) === row.episodeNumber),
    );
    if (!agrees) return;
    for (const episode of episodes) {
      const current = await store.findEpisode(first.seasonId, String(episode));
      if (current?.gone !== true) continue;
      await store.linkEpisodeFile(linkOf(file, first.seasonId, String(episode), current));
    }
  }

  /** Null when nobody chose, or the series is not in the library any more. */
  async function chosenSeries({ choice }: TvLibraryFile): Promise<Series | null> {
    if (!choice) return null;
    const row = (await store.listSeries()).find(({ id }) => id === choice.seriesId);
    return row === undefined ? null : toSeries(row);
  }

  function noneIfWaiting(error: unknown): Decision {
    if (error instanceof ProviderWait) return { candidates: [] };
    throw error;
  }

  async function identify(file: TvLibraryFile): Promise<TvIdentifyOutcome> {
    const existing = await store.episodesOfFile({
      fileId: file.id,
      absolutePath: `${file.rootPath}/${file.path}`,
    });
    if (existing.length > 0) {
      for (const row of existing) {
        if (row.libraryFileId !== null) continue;
        await store.linkEpisodeFile(linkOf(file, row.seasonId, row.episodeNumber, row));
      }
      await fillIn(file, existing);
      return { outcome: 'linked', seriesId: existing[0]!.seriesId, created: false };
    }

    const unit = unitOf(file.path, parseIds);
    const place = placeOf(file.path);
    const numbering = readNumbering(file.path, unit.name ?? fileSeriesName(file.path));
    const chosen = await chosenSeries(file);
    const episode = chosen === null ? null : (file.choice?.episode ?? null);
    const unitKey = [file.rootFolderId, unit.folder ?? '', unit.key].join('\0');
    const decideUnit = () => remember(decisions, unitKey, () => decide(file, unit));
    if (
      episode === null &&
      (numbering === null || (numbering.kind === 'bare' && place.onDisc))
    ) {
      // Which series it is only helps who sorts it out by hand: no reason to wait for TMDB.
      const series = chosen ?? (await decideUnit().catch(noneIfWaiting));
      const candidates = 'candidates' in series ? series.candidates : [toCandidate(series)];
      return { outcome: 'unidentified', reason: 'no_episode_number', candidates };
    }

    const series = chosen ?? (await decideUnit());
    if ('candidates' in series) {
      return { outcome: 'unidentified', reason: 'no_clear_match', candidates: series.candidates };
    }

    let found: { season: number; episodes: number[] } | null;
    if (episode !== null || numbering === null) {
      found = episode && { season: episode.season, episodes: [episode.episode] };
    } else if (numbering.kind === 'numbered') {
      found = numbering;
    } else {
      const catalogue = await catalogueOf(
        series,
        (own) =>
          own.length > 0 && findEpisodes(numbering, place.season, own) !== null,
      );
      found = findEpisodes(numbering, place.season, catalogue);
    }
    if (found === null) {
      return {
        outcome: 'unidentified',
        reason: 'no_episode_number',
        candidates: [toCandidate(series)],
      };
    }

    const created = series.id === null;
    if (series.id === null) {
      const { title, tmdbId, firstAiredAt } = series;
      // The other files of the folder share this object.
      series.id = (await store.createSeries({ title, tmdbId, firstAiredAt })).id;
    }
    const season = await store.findOrCreateSeason(series.id, found.season);
    const linked = await link(file, season.id, found.episodes);
    return linked
      ? { outcome: 'linked', seriesId: series.id, created }
      : { outcome: 'version', seriesId: series.id };
  }

  return async (file) => {
    try {
      return await identify(file);
    } catch (error) {
      if (!(error instanceof ProviderWait)) throw error;
      const repeated = refused.has(error);
      refused.add(error);
      return { outcome: 'waiting', reason: error.reason, repeated };
    }
  };
}
