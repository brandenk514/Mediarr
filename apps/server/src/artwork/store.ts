import { and, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ArtworkKind, ArtworkType } from '@mediarr/shared';
import { isAnyOf } from '../lib/is-any-of.js';
import type { TitleFolder } from './folders.js';
import type { CoverRequest } from './provider.js';

const {
  artwork,
  audiobooks: audiobooksTable,
  audiobookAuthors: audiobookAuthorTable,
  bookBooks,
  bookEditions,
  movies,
  musicAlbums,
  musicArtists,
  tvSeries,
} = schema;

export type ArtworkRow = typeof artwork.$inferSelect;

export interface ArtworkTitle {
  kind: ArtworkKind;
  id: string;
  /** What is wanted of it; empty for one that is only here because it owns its folders. */
  types: readonly ArtworkType[];
  /** Whose files those in `folders` are: an album's artist has none of its own. */
  folders: readonly TitleFolder[];
  /** Changes with the files; null without any that can be read. */
  filesKey: string | null;
  /** What to ask the provider for; null when it has nothing for such a title. */
  request: CoverRequest | null;
}

export interface ArtworkStore {
  /** Every title, those with files first. */
  titles(): Promise<ArtworkTitle[]>;
  rows(): Promise<ArtworkRow[]>;
  /**
   * Writes a row that was not in the table when the run read it: a row a
   * person set by hand meanwhile is left alone, in the statement itself
   * (#826 review).
   */
  save(row: ArtworkRow): Promise<void>;
  /**
   * Writes a row the run read at its start (#826 review): an update only —
   * a row removed meanwhile stays removed, not put back, and a row set by
   * hand meanwhile stays manual, not written over. Both rules sit in the
   * statement, so no re-read between the run's start and this write can
   * widen the gap. `read` is the row as the run found it: a manual row the
   * run itself read stays the run's to write — when its cache is lost the
   * row gives its place to the automatic ones (#410).
   */
  update(row: ArtworkRow, read: ArtworkRow): Promise<void>;
  remove(rows: readonly ArtworkRow[]): Promise<void>;
  /** The version of the picture to serve; null when there is none. */
  version(kind: ArtworkKind, titleId: string, type: ArtworkType): Promise<string | null>;
}

interface FolderRow extends Record<string, unknown> {
  kind: Exclude<ArtworkKind, 'artist'>;
  titleId: string;
  rootPath: string;
  folder: string;
  files: string[];
  key: string;
}

/**
 * The files of each title in each folder: those it plays, and those it was
 * identified by. Without the ones that the last scan did not find.
 */
const FOLDERS = sql`
  with linked as (
    select library_file_id as file_id, album_id as title_id, 'album' as kind from music_tracks
    union select library_file_id, book_id, 'book' from book_editions
    union select library_file_id, book_id, 'audiobook' from audiobook_files
    union select library_file_id, id, 'movie' from movies
    union select library_file_id, movie_id, 'movie' from movie_versions
    union select e.library_file_id, s.series_id, 'series'
      from tv_episodes e join tv_seasons s on s.id = e.season_id
    union select id, title_id,
        case module when 'music' then 'album' when 'books' then 'book'
          when 'movies' then 'movie' when 'tv' then 'series' end
      from library_files where title_id is not null and state = 'identified'
  )
  select l.kind, l.title_id as "titleId", r.path as "rootPath",
    rtrim(substring(f.path from '^.*/'), '/') as folder,
    (array_agg(f.path order by f.path))[1:5] as files,
    md5(string_agg(
      concat_ws(':', f.id, f.size, extract(epoch from f.modified_at)), ',' order by f.path
    )) as key
  from linked l
  join library_files f on f.id = l.file_id
  join root_folders r on r.id = f.root_folder_id
  where l.kind is not null and f.gone_at is null and f.missing_since is null
  group by 1, 2, 3, 4
  order by 1, 2, 3, 4`;

export function createArtworkStore(db: MediarrDb): ArtworkStore {
  async function foldersByTitle(): Promise<Map<string, FolderRow[]>> {
    const byTitle = new Map<string, FolderRow[]>();
    for (const row of await db.execute<FolderRow>(FOLDERS)) {
      const key = `${row.kind}:${row.titleId}`;
      const folder = { ...row, folder: row.folder ?? '' };
      const known = byTitle.get(key);
      if (known === undefined) byTitle.set(key, [folder]);
      else known.push(folder);
    }
    return byTitle;
  }

  async function editionsByBook() {
    const byBook = new Map<string, { editionKey: string | null; isbn: string | null }[]>();
    const rows = await db
      .select({
        bookId: bookEditions.bookId,
        editionKey: bookEditions.editionKey,
        isbn: sql<string | null>`coalesce(${bookEditions.isbn13}, ${bookEditions.isbn10})`,
      })
      .from(bookEditions)
      .where(
        or(
          isNotNull(bookEditions.editionKey),
          isNotNull(bookEditions.isbn13),
          isNotNull(bookEditions.isbn10),
        ),
      )
      // The edition in the library shows the cover that people know.
      .orderBy(isNull(bookEditions.libraryFileId), bookEditions.id);
    for (const { bookId, ...edition } of rows) {
      byBook.set(bookId, [...(byBook.get(bookId) ?? []), edition]);
    }
    return byBook;
  }

  return {
    async titles() {
      const folders = await foldersByTitle();
      const title = (
        kind: ArtworkKind,
        id: string,
        types: ArtworkType[],
        rows: FolderRow[],
        request: CoverRequest | null = null,
      ): ArtworkTitle => ({
        ...{ kind, id, types, folders: rows, request },
        filesKey: rows.length === 0 ? null : rows.map(({ key }) => key).join(' '),
      });
      const filesOf = (kind: FolderRow['kind'], id: string) => folders.get(`${kind}:${id}`) ?? [];

      const albums = await db
        .select({
          id: musicAlbums.id,
          artistId: musicAlbums.artistId,
          releaseGroupId: musicAlbums.releaseGroupId,
          releaseMbid: musicAlbums.releaseMbid,
        })
        .from(musicAlbums);
      const byArtist = new Map<string, FolderRow[]>();
      for (const { id, artistId } of albums) {
        const known = byArtist.get(artistId) ?? [];
        for (const row of filesOf('album', id)) known.push(row);
        byArtist.set(artistId, known);
      }
      const artists = await db.select({ id: musicArtists.id }).from(musicArtists);
      const books = await db
        .select({ id: bookBooks.id, workKey: bookBooks.workKey })
        .from(bookBooks);
      const editions = await editionsByBook();
      // Audiobooks (#410): a cover comes from the folder, an image embedded
      // in the audio, or the provider — the ASIN the book carries is what
      // the provider is asked for. An author has no files of its own and no
      // provider key yet (#409's matching brings one): what it has stays.
      const audiobooks = await db
        .select({ id: audiobooksTable.id, asin: audiobooksTable.asin })
        .from(audiobooksTable);
      const audiobookAuthors = await db
        .select({ id: audiobookAuthorTable.id })
        .from(audiobookAuthorTable);
      // Only for what TMDB has no picture of. The others are here with nothing
      // wanted: a folder that they share is not that of one title.
      const videos = async (kind: 'movie' | 'series', table: typeof movies | typeof tvSeries) => {
        const rows = await db
          .select({
            id: table.id,
            posterUrl: table.posterUrl,
            backdropPath: table.backdropPath,
          })
          .from(table);
        return rows.map(({ id, posterUrl, backdropPath }) =>
          title(
            kind,
            id,
            [
              ...(posterUrl === null ? (['cover'] as const) : []),
              ...(backdropPath === null ? (['backdrop'] as const) : []),
            ],
            filesOf(kind, id),
          ),
        );
      };
      const all = [
        ...albums.map(({ id, releaseGroupId, releaseMbid }) =>
          title(
            'album',
            id,
            ['cover'],
            filesOf('album', id),
            releaseGroupId === null && releaseMbid === null
              ? null
              : { from: 'coverartarchive', releaseGroupId, releaseMbid },
          ),
        ),
        ...books.map(({ id, workKey }) => {
          const known = editions.get(id) ?? [];
          return title(
            'book',
            id,
            ['cover'],
            filesOf('book', id),
            workKey === null && known.length === 0
              ? null
              : { from: 'openlibrary', workKey, editions: known },
          );
        }),
        ...audiobooks.map(({ id, asin }) =>
          title('audiobook', id, ['cover'], filesOf('audiobook', id), asin === null ? null : { from: 'audnexus', asin }),
        ),
        ...audiobookAuthors.map(({ id }) => title('audiobookAuthor', id, ['cover'], [])),
        ...artists.map(({ id }) => title('artist', id, ['cover'], byArtist.get(id) ?? [])),
        ...(await videos('movie', movies)),
        ...(await videos('series', tvSeries)),
      ];
      return [
        ...all.filter(({ filesKey }) => filesKey !== null),
        ...all.filter(({ filesKey }) => filesKey === null),
      ];
    },

    rows: () => db.select().from(artwork),

    async save(row) {
      const { checkedAt, source, sourceKey, version, filesKey } = row;
      const { providerKey, providerCheckedAt, providerFailedAt } = row;
      await db
        .insert(artwork)
        .values(row)
        .onConflictDoUpdate({
          target: [artwork.kind, artwork.titleId, artwork.type],
          set: {
            ...{ checkedAt, source, sourceKey, version, filesKey },
            ...{ providerKey, providerCheckedAt, providerFailedAt },
          },
          // A row a person set by hand while the run worked stays manual
          // (#826 review): the write is refused in the statement itself.
          setWhere: sql`${artwork.source} is distinct from 'manual'`,
        });
    },

    async update(row, read) {
      const { kind, titleId, type, checkedAt, source, sourceKey, version, filesKey } = row;
      const { providerKey, providerCheckedAt, providerFailedAt } = row;
      await db
        .update(artwork)
        .set({
          ...{ checkedAt, source, sourceKey, version, filesKey },
          ...{ providerKey, providerCheckedAt, providerFailedAt },
        })
        .where(
          and(
            eq(artwork.kind, kind),
            eq(artwork.titleId, titleId),
            eq(artwork.type, type),
            // No re-insert: a row removed meanwhile stays removed (#826
            // review). A row set by hand meanwhile stays manual — unless it
            // is still the row the run itself read, which the run may write:
            // a manual cover whose cache is lost gives its place to the
            // automatic ones (#826 review, #410). The whole condition is
            // parenthesised: `and()` joins its chunks with a bare "and", and
            // an unparenthesised "or" here would drop the identity below.
            sql`(${artwork.source} is distinct from 'manual'
                or (${artwork.source} is not distinct from ${read.source}
                    and ${artwork.version} is not distinct from ${read.version}))`,
          ),
        );
    },

    async remove(rows) {
      for (const { kind, type } of new Map(
        rows.map((row) => [row.kind + row.type, row]),
      ).values()) {
        const ids = rows
          .filter((row) => row.kind === kind && row.type === type)
          .map(({ titleId }) => titleId);
        await db
          .delete(artwork)
          .where(
            and(eq(artwork.kind, kind), eq(artwork.type, type), isAnyOf(artwork.titleId, ids)),
          );
      }
    },

    async version(kind, titleId, type) {
      const [row] = await db
        .select({ version: artwork.version })
        .from(artwork)
        .where(and(eq(artwork.kind, kind), eq(artwork.titleId, titleId), eq(artwork.type, type)));
      return row?.version ?? null;
    },
  };
}
