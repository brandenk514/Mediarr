import { eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';

/** Everything with a monitored flag of its own that an admin can switch. */
type MonitoredTable =
  | typeof schema.tvSeries
  | typeof schema.movies
  | typeof schema.musicArtists
  | typeof schema.musicAlbums
  | typeof schema.bookAuthors
  | typeof schema.bookBooks;

/** Writes an item's monitored flag; false when no such item exists. */
export async function writeMonitored(
  db: Pick<MediarrDb, 'update'>,
  table: MonitoredTable,
  id: string,
  monitored: boolean,
): Promise<boolean> {
  const updated = await db
    .update(table)
    .set({ monitored })
    .where(eq(table.id, id))
    .returning({ id: table.id });
  return updated.length > 0;
}
