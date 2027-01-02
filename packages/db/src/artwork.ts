import { sql, type SQL } from 'drizzle-orm';
import type { artwork } from './schema.js';

type Artwork = typeof artwork.$inferSelect;

/** Written out: drizzle shortens a column to "id" in a query on one table. */
const TITLE_ID: Record<Artwork['kind'], SQL> = {
  movie: sql`movies.id`,
  series: sql`tv_series.id`,
  artist: sql`music_artists.id`,
  album: sql`music_albums.id`,
  book: sql`book_books.id`,
  audiobook: sql`audiobooks.id`,
  audiobookAuthor: sql`audiobook_authors.id`,
};

/**
 * The version of a title's own picture (issue #644), as a column of a query on
 * the table of that kind; null when Mediarr has none.
 */
export function artworkVersion(kind: Artwork['kind'], type: Artwork['type']): SQL<string | null> {
  // eslint-disable-next-line security/detect-object-injection -- a key of the table above
  return sql<string | null>`(select a.version from artwork a where a.kind = ${kind} and a.type = ${type} and a.title_id = ${TITLE_ID[kind]})`;
}

/**
 * Where a title's own picture is from (issue #644), as a column of a query on
 * the table of that kind; null when Mediarr has none. The detail answers
 * read it to say whether a picture was set by hand (#826 review, #410).
 */
export function artworkSource(kind: Artwork['kind'], type: Artwork['type']): SQL<Artwork['source']> {
  // eslint-disable-next-line security/detect-object-injection -- a key of the table above
  return sql<Artwork['source']>`(select a.source from artwork a where a.kind = ${kind} and a.type = ${type} and a.title_id = ${TITLE_ID[kind]})`;
}

/**
 * The cover that stands in for an artist's picture, as a column of a query on
 * the artists: that of their newest album with one, those in the library first.
 */
export function artistAlbumCover(): SQL<{ albumId: string; version: string } | null> {
  return sql<{ albumId: string; version: string } | null>`(
    select json_build_object('albumId', al.id, 'version', a.version)
    from music_albums al
    join artwork a on a.kind = 'album' and a.type = 'cover' and a.title_id = al.id
    where al.artist_id = ${TITLE_ID.artist} and a.version is not null
    order by (al.added_at is null), al.year desc nulls last, al.id
    limit 1
  )`;
}
