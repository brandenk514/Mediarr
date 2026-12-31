import { and, asc, count, desc, eq, inArray, isNull, sql, type SQL } from 'drizzle-orm';
import { artworkVersion, schema, type MediarrDb } from '@mediarr/db';
import { createTvIdentifyStore } from '@mediarr/module-tv';
import {
  LIBRARY_FILE_REASON,
  MATCHED_MODULE,
  UNMATCHED_LIST,
  UNMATCHED_LIST_LIMIT,
  artworkUrl,
  type LibraryFileCandidates,
  type LibraryFileReason,
  type MatchedModule,
  type UnmatchedList,
} from '@mediarr/shared';
import { isAnyOf } from '../lib/is-any-of.js';
import { parseCandidates } from '../library-identify/choice.js';
import { creatorsOf, LIBRARY } from '../requests/store.js';
import type { UnmatchedFileRow } from './entries.js';

const { libraryFiles, rootFolders, tvSeasons, bookBooks, bookAuthors, musicAlbums, musicArtists } =
  schema;

/** A title of the library, as the choice of one shows it. */
export interface LibraryTitle {
  id: string;
  providerId: string | null;
  title: string;
  year: number | null;
  creator: string | null;
  posterUrl: string | null;
  seasons: number | null;
}

/** What the pictures of each module's titles are kept as (#644). */
const KIND = { tv: 'series', movies: 'movie', music: 'album', books: 'book' } as const;

export interface FileToMatch {
  path: string;
  candidates: LibraryFileCandidates | null;
}

export interface UnmatchedFileStore {
  /** How many files each list has. */
  counts(): Promise<Record<UnmatchedList, number>>;
  /** By root folder, then by path. */
  files(list: UnmatchedList): Promise<UnmatchedFileRow[]>;
  /** The files among these that Mediarr could not match; the others stay as they are. */
  ignore(ids: readonly string[]): Promise<void>;
  /** Puts ignored files back on their list. Answers whether Mediarr has yet to look at some. */
  stopIgnoring(ids: readonly string[]): Promise<{ hasNew: boolean }>;
  toMatch(ids: readonly string[]): Promise<FileToMatch[]>;
  titles(
    module: MatchedModule,
    by: { ids: readonly string[] } | { providerIds: readonly string[] } | { name: string },
  ): Promise<LibraryTitle[]>;
  /** The episodes of a series that the provider or a file named. */
  episodes(seriesId: string): Promise<{ season: number; episode: number }[]>;
}

export const parseReason = (reason: string | null): LibraryFileReason | null =>
  LIBRARY_FILE_REASON.nullable().safeParse(reason).data ?? null;

const FOUND_BY_NAME = 5;

const contains = (text: string) => `%${text.replaceAll(/[\\%_]/g, String.raw`\$&`)}%`;

export function createUnmatchedFileStore(db: MediarrDb): UnmatchedFileStore {
  // Those that a scan did not find are not counted in Infrastructure either.
  // Nor are the files of a module that Mediarr does not match to titles.
  const isMatched = inArray(libraryFiles.module, MATCHED_MODULE.options);
  const isOn = (list: UnmatchedList) =>
    and(
      isNull(libraryFiles.missingSince),
      isMatched,
      list === 'ignored'
        ? eq(libraryFiles.state, 'ignored')
        : and(eq(libraryFiles.module, list), eq(libraryFiles.state, 'unidentified')),
    );
  return {
    async counts() {
      const rows = await db
        .select({ module: libraryFiles.module, state: libraryFiles.state, files: count() })
        .from(libraryFiles)
        .where(
          and(
            isNull(libraryFiles.missingSince),
            isMatched,
            inArray(libraryFiles.state, ['unidentified', 'ignored']),
          ),
        )
        .groupBy(libraryFiles.module, libraryFiles.state);
      const counts = Object.fromEntries(
        UNMATCHED_LIST.options.map((list) => [list, 0]),
      ) as Record<UnmatchedList, number>;
      for (const { module, state, files } of rows) {
        counts[state === 'ignored' ? 'ignored' : MATCHED_MODULE.parse(module)] += files;
      }
      return counts;
    },

    async files(list) {
      const rows = await db
        .select({
          id: libraryFiles.id,
          rootFolderId: libraryFiles.rootFolderId,
          rootPath: rootFolders.path,
          module: libraryFiles.module,
          path: libraryFiles.path,
          reason: libraryFiles.reason,
        })
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .where(isOn(list))
        .orderBy(asc(rootFolders.path), asc(libraryFiles.path))
        .limit(UNMATCHED_LIST_LIMIT);
      return rows.map((row) => ({
        ...row,
        module: MATCHED_MODULE.parse(row.module),
        reason: parseReason(row.reason),
      }));
    },

    async ignore(ids) {
      await db
        .update(libraryFiles)
        .set({ state: 'ignored' })
        .where(and(isAnyOf(libraryFiles.id, ids), eq(libraryFiles.state, 'unidentified')));
    },

    async stopIgnoring(ids) {
      const rows = await db
        .update(libraryFiles)
        .set({
          state: sql`case when ${libraryFiles.reason} is null then 'new' else 'unidentified' end::library_file_state`,
        })
        .where(and(isAnyOf(libraryFiles.id, ids), eq(libraryFiles.state, 'ignored')))
        .returning({ state: libraryFiles.state });
      return { hasNew: rows.some(({ state }) => state === 'new') };
    },

    async toMatch(ids) {
      const rows = await db
        .select({ path: libraryFiles.path, candidates: libraryFiles.candidates })
        .from(libraryFiles)
        .where(isAnyOf(libraryFiles.id, ids))
        .orderBy(asc(libraryFiles.path));
      return rows.map(({ path, candidates }) => ({ path, candidates: parseCandidates(candidates) }));
    },

    async titles(module, by) {
      const { table, providerId } = LIBRARY[module];
      if ('ids' in by && by.ids.length === 0) return [];
      if ('providerIds' in by && by.providerIds.length === 0) return [];
      const where: SQL | undefined =
        'ids' in by
          ? inArray(table.id, [...by.ids])
          : 'providerIds' in by
            ? inArray(providerId, [...by.providerIds])
            : sql`${table.title} ilike ${contains(by.name)}`;
      const creators = creatorsOf(module);
      const query = db
        .select({
          id: table.id,
          providerId,
          title: table.title,
          year:
            module === 'tv'
              ? sql<number | null>`extract(year from ${schema.tvSeries.firstAiredAt} at time zone 'UTC')::int`
              : module === 'movies'
                ? schema.movies.year
                : module === 'music'
                  ? musicAlbums.year
                  : bookBooks.year,
          creator: creators === null ? sql<null>`null` : creators.table.name,
          posterUrl:
            module === 'tv'
              ? schema.tvSeries.posterUrl
              : module === 'movies'
                ? schema.movies.posterUrl
                : sql<null>`null`,
          // eslint-disable-next-line security/detect-object-injection -- a key of the table above
          coverVersion: artworkVersion(KIND[module], 'cover'),
          seasons:
            module === 'tv'
              ? sql<number>`(select count(*)::int from ${tvSeasons} where ${tvSeasons.seriesId} = ${table.id} and ${tvSeasons.seasonNumber} > 0)`
              : sql<null>`null`,
        })
        .from(table)
        .$dynamic();
      const joined =
        module === 'music'
          ? query.innerJoin(musicArtists, eq(musicArtists.id, musicAlbums.artistId))
          : module === 'books'
            ? query.innerJoin(bookAuthors, eq(bookAuthors.id, bookBooks.authorId))
            : query;
      const found = joined.where(where);
      const rows = await ('name' in by
        ? // The title itself comes before longer ones that have it in them.
          found
            .orderBy(desc(sql`lower(${table.title}) = lower(${by.name})`), sql`length(${table.title})`, asc(table.id))
            .limit(FOUND_BY_NAME)
        : found);
      return rows.map(({ coverVersion, ...title }) => ({
        ...title,
        // eslint-disable-next-line security/detect-object-injection -- a key of the table above
        posterUrl: title.posterUrl ?? artworkUrl(KIND[module], title.id, 'cover', coverVersion),
      }));
    },

    async episodes(seriesId) {
      const episodes = await createTvIdentifyStore(db).listEpisodes(seriesId);
      return episodes.map(({ seasonNumber, episodeNumber }) => ({
        season: seasonNumber,
        episode: Number(episodeNumber),
      }));
    },
  };
}
