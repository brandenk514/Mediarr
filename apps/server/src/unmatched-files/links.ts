import { and, eq, exists, getTableColumns, inArray, isNull, ne, notExists, or, sql } from 'drizzle-orm';
import { hasOldFile, schema, type MediarrDb } from '@mediarr/db';
import { createBookIdentifyStore, editionHasFile, linkChosenBookFile } from '@mediarr/module-books';
import {
  createMovieImportStore,
  linkChosenMovieFile,
  movieHasFile,
  parseMovieFileQualityOrNull,
  promoteSurvivingVersions,
} from '@mediarr/module-movies';
import {
  albumHasFile,
  createMusicIdentifier,
  createMusicIdentifyStore,
  type MusicFileTags,
} from '@mediarr/module-music';
import {
  createTvIdentifier,
  createTvIdentifyStore,
  tvEpisodeHasFile,
  type TvIdentifyProvider,
} from '@mediarr/module-tv';
import type { LibraryFileCandidates, LibraryFileReason, MatchedModule } from '@mediarr/shared';
import { isAnyOf } from '../lib/is-any-of.js';
import { parseSeriesIds } from '../library-identify/names.js';
import type { Transaction } from '../management/remove.js';

/** The links between files and titles, which say what plays: taking them away and making them (#645). */

export interface FileToLink {
  id: string;
  rootFolderId: string;
  rootPath: string;
  /** Relative to the root folder. */
  path: string;
  firstSeenAt: Date;
}

export interface Episode {
  season: number;
  episode: number;
}

/** What became of a file that a person gave a title. */
export type LinkOutcome =
  | { state: 'identified' }
  /** It is the title's, but nothing says which part of it. */
  | { state: 'unidentified'; reason: LibraryFileReason; candidates: LibraryFileCandidates };

const { bookBooks, bookEditions, libraryFiles, mediaRequests, movies, movieVersions } = schema;
const { musicAlbums, musicTracks, titleProgress, tvEpisodes, tvSeasons, tvSeries } = schema;

/** A transaction offers the queries of the database itself. */
const asDb = (tx: Transaction) => tx as unknown as MediarrDb;

/** The title of each file: by the links, or else by what the file was identified as. */
export async function titlesOfFiles(
  tx: Transaction,
  module: MatchedModule,
  files: readonly { id: string; titleId: string | null }[],
): Promise<Map<string, string>> {
  const ids = files.map(({ id }) => id);
  const titles = new Map<string, string>();
  for (const { id, titleId } of files) if (titleId !== null) titles.set(id, titleId);
  for (const { fileId, titleId } of await linkedTitles(tx, module, ids)) {
    if (fileId !== null) titles.set(fileId, titleId);
  }
  return titles;
}

async function linkedTitles(
  tx: Transaction,
  module: MatchedModule,
  ids: readonly string[],
): Promise<{ fileId: string | null; titleId: string }[]> {
  switch (module) {
    case 'movies':
      return [
        ...(await tx
          .select({ fileId: movieVersions.libraryFileId, titleId: movieVersions.movieId })
          .from(movieVersions)
          .where(isAnyOf(movieVersions.libraryFileId, ids))),
        ...(await tx
          .select({ fileId: movies.libraryFileId, titleId: movies.id })
          .from(movies)
          .where(isAnyOf(movies.libraryFileId, ids))),
      ];
    case 'tv':
      return tx
        .selectDistinct({ fileId: tvEpisodes.libraryFileId, titleId: tvSeasons.seriesId })
        .from(tvEpisodes)
        .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
        .where(isAnyOf(tvEpisodes.libraryFileId, ids));
    case 'music':
      return tx
        .select({ fileId: musicTracks.libraryFileId, titleId: musicTracks.albumId })
        .from(musicTracks)
        .where(isAnyOf(musicTracks.libraryFileId, ids));
    case 'books':
      return tx
        .select({ fileId: bookEditions.libraryFileId, titleId: bookEditions.bookId })
        .from(bookEditions)
        .where(isAnyOf(bookEditions.libraryFileId, ids));
  }
}

/** Takes the files from their titles. What was in the library only because of a file goes with it. */
export async function unlinkFiles(
  tx: Transaction,
  module: MatchedModule,
  ids: readonly string[],
): Promise<void> {
  const noFile = { libraryFileId: null, filePath: null, quality: null };
  switch (module) {
    case 'movies': {
      await tx.delete(movieVersions).where(isAnyOf(movieVersions.libraryFileId, ids));
      const emptied = await tx
        .update(movies)
        .set(noFile)
        .where(isAnyOf(movies.libraryFileId, ids))
        .returning({ id: movies.id });
      if (emptied.length === 0) return;
      await promoteSurvivingVersions(createMovieImportStore(asDb(tx)));
      await tx
        .update(movies)
        .set({ addedAt: null })
        .where(
          and(
            inArray(
              movies.id,
              emptied.map(({ id }) => id),
            ),
            isNull(movies.libraryFileId),
          ),
        );
      return;
    }
    case 'tv': {
      const emptied = await tx
        .update(tvEpisodes)
        .set({ ...noFile, addedAt: null })
        .where(isAnyOf(tvEpisodes.libraryFileId, ids))
        .returning({ id: tvEpisodes.id, seasonId: tvEpisodes.seasonId });
      if (emptied.length === 0) return;
      // Nobody but the file ever said that there is such an episode; it would
      // count as missing from now on. One that somebody watched stays, and
      // finds its file again after an undo.
      await tx
        .delete(tvEpisodes)
        .where(
          and(
            isAnyOf(
              tvEpisodes.id,
              emptied.map(({ id }) => id),
            ),
            eq(tvEpisodes.providerCreated, false),
            isNull(tvEpisodes.airDate),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(titleProgress)
                .where(eq(titleProgress.episodeId, tvEpisodes.id)),
            ),
          ),
        );
      await tx.delete(tvSeasons).where(
        and(
          isAnyOf(tvSeasons.id, [...new Set(emptied.map(({ seasonId }) => seasonId))]),
          notExists(tx.select({ one: sql`1` }).from(tvEpisodes).where(eq(tvEpisodes.seasonId, tvSeasons.id))),
        ),
      );
      return;
    }
    case 'music': {
      const removed = await tx
        .delete(musicTracks)
        .where(isAnyOf(musicTracks.libraryFileId, ids))
        .returning({ albumId: musicTracks.albumId });
      const albums = [...new Set(removed.map(({ albumId }) => albumId))];
      if (albums.length === 0) return;
      await tx
        .update(musicAlbums)
        .set({ addedAt: null })
        .where(
          and(
            inArray(musicAlbums.id, albums),
            notExists(
              tx.select({ one: sql`1` }).from(musicTracks).where(eq(musicTracks.albumId, musicAlbums.id)),
            ),
          ),
        );
      return;
    }
    case 'books':
      await tx.delete(bookEditions).where(isAnyOf(bookEditions.libraryFileId, ids));
  }
}

export interface LinkDeps {
  /** Null without a TMDB key. */
  tv: TvIdentifyProvider | null;
  now: () => Date;
}

/** Gives the files to a title of the library, each to its own place in it. */
export async function linkFiles(
  tx: Transaction,
  module: MatchedModule,
  titleId: string,
  files: readonly (FileToLink & { episode: Episode | null; tags: MusicFileTags | null })[],
  { tv, now }: LinkDeps,
): Promise<Map<string, LinkOutcome>> {
  const db = asDb(tx);
  const outcomes = new Map<string, LinkOutcome>();
  const identified: LinkOutcome = { state: 'identified' };
  const evidenceOf = ({ id, rootPath, path }: FileToLink) => ({
    ...{ fileId: id, filePath: path, absolutePath: `${rootPath}/${path}` },
  });
  const identifyTv = createTvIdentifier({
    store: createTvIdentifyStore(db),
    provider: tv,
    parseIds: parseSeriesIds,
    // The series is chosen already.
    readNfo: async () => null,
    now,
  });
  const identifyMusic = createMusicIdentifier({ store: createMusicIdentifyStore(db), now });
  for (const file of files) {
    switch (module) {
      case 'movies': {
        const [movie] = await tx
          .select({ ...getTableColumns(movies), hasOldFile: hasOldFile('movies', movies) })
          .from(movies)
          .where(eq(movies.id, titleId));
        await linkChosenMovieFile({ store: createMovieImportStore(db), now }, evidenceOf(file), {
          ...movie!,
          quality: parseMovieFileQualityOrNull(movie!.quality),
        });
        outcomes.set(file.id, identified);
        break;
      }
      case 'books':
        await linkChosenBookFile(
          { store: createBookIdentifyStore(db), now },
          { ...evidenceOf(file), sidecar: null, file: null, fileStatus: 'ok' },
          titleId,
        );
        outcomes.set(file.id, identified);
        break;
      case 'music':
        await identifyMusic({ ...evidenceOf(file), tags: file.tags }, { chosenAlbumId: titleId });
        outcomes.set(file.id, identified);
        break;
      case 'tv': {
        const outcome = await identifyTv({
          ...file,
          state: 'new',
          choice: { seriesId: titleId, episode: file.episode },
        });
        outcomes.set(
          file.id,
          outcome.outcome === 'linked' || outcome.outcome === 'version'
            ? identified
            : {
                state: 'unidentified',
                // TMDB may answer at the next try: identification looks at these again.
                reason: 'no_episode_number',
                candidates: outcome.outcome === 'unidentified' ? outcome.candidates : [],
              },
        );
      }
    }
  }
  return outcomes;
}

const TITLES = { movies, tv: tvSeries, music: musicAlbums, books: bookBooks };

function hasFile(tx: Transaction, module: MatchedModule) {
  switch (module) {
    case 'movies':
      return movieHasFile();
    case 'music':
      return albumHasFile(asDb(tx));
    case 'tv':
      return exists(
        tx
          .select({ one: sql`1` })
          .from(tvEpisodes)
          .innerJoin(tvSeasons, eq(tvSeasons.id, tvEpisodes.seasonId))
          .where(and(eq(tvSeasons.seriesId, tvSeries.id), tvEpisodeHasFile())),
      );
    case 'books':
      return exists(
        tx
          .select({ one: sql`1` })
          .from(bookEditions)
          .where(and(eq(bookEditions.bookId, bookBooks.id), editionHasFile())),
      );
  }
}

/**
 * Stops looking for titles that lost their last file to another one: Mediarr
 * would download what nobody asked for. Those that somebody requested stay.
 * Answers the ones that this changed.
 */
export async function stopMonitoringEmptied(
  tx: Transaction,
  module: MatchedModule,
  titleIds: readonly string[],
): Promise<{ id: string; title: string }[]> {
  if (titleIds.length === 0) return [];
  const table = TITLES[module];
  return tx
    .update(table)
    .set({ monitored: false })
    .where(
      and(
        inArray(table.id, [...titleIds]),
        eq(table.monitored, true),
        sql`not (${hasFile(tx, module)})`,
        // A second version that no episode or track uses yet; the next
        // identification gives it the free place.
        notExists(
          tx
            .select({ one: sql`1` })
            .from(libraryFiles)
            .where(
              and(
                eq(libraryFiles.titleId, table.id),
                eq(libraryFiles.state, 'identified'),
                isNull(libraryFiles.goneAt),
              ),
            ),
        ),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(mediaRequests)
            .where(
              and(
                ne(mediaRequests.status, 'declined'),
                or(eq(mediaRequests.addedTitleId, table.id), eq(mediaRequests.libraryTitleId, table.id)),
              ),
            ),
        ),
      ),
    )
    .returning({ id: table.id, title: table.title });
}

export async function startMonitoring(
  tx: Transaction,
  module: MatchedModule,
  titleIds: readonly string[],
): Promise<void> {
  if (titleIds.length === 0) return;
  const table = TITLES[module];
  await tx.update(table).set({ monitored: true }).where(inArray(table.id, [...titleIds]));
}

/**
 * Has Mediarr look for what is missing of a title that a match added. It waits
 * until the files are linked, or it would download what is there already.
 */
export async function monitorAdded(
  tx: Transaction,
  module: MatchedModule,
  titleId: string,
): Promise<void> {
  await startMonitoring(tx, module, [titleId]);
  if (module !== 'tv') return;
  // The episodes came in as the series was, unmonitored. Specials stay so (#297).
  const seasons = tx
    .select({ id: tvSeasons.id })
    .from(tvSeasons)
    .where(and(eq(tvSeasons.seriesId, titleId), ne(tvSeasons.seasonNumber, 0)));
  await tx.update(tvEpisodes).set({ monitored: true }).where(inArray(tvEpisodes.seasonId, seasons));
}

/** The title's name, once it is certain that the title is there and stays until the transaction ends. */
export async function lockTitle(
  tx: Transaction,
  module: MatchedModule,
  id: string,
): Promise<string | null> {
  const table = TITLES[module];
  const [row] = await tx.select({ title: table.title }).from(table).where(eq(table.id, id)).for('update');
  return row?.title ?? null;
}

