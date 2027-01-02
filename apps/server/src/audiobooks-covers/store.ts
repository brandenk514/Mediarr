import { and, eq } from 'drizzle-orm';
import { artwork, audiobooks, audiobookAuthors, type MediarrDb } from '@mediarr/db';
import type { ArtworkKind } from '@mediarr/shared';

/**
 * The audiobook cover rows (M24, issue #410). The pictures themselves live
 * in the artwork cache (#644); this is the table's door for the cover
 * routes: the books and authors they belong to, and the row that says
 * where a cover is from.
 */

/** The two kinds the cover routes write (#410). */
export type AudiobookCoverKind = Extract<ArtworkKind, 'audiobook' | 'audiobookAuthor'>;

export interface AudiobookCoverStore {
  /** The book's row, or null when there is no such book. */
  book(id: string): Promise<{ asin: string | null } | null>;
  /** The author, or null when there is no such author. */
  author(id: string): Promise<{ id: string } | null>;
  /**
   * Writes one cover's row, replacing what was there. `checkedAt` and the
   * provider fields are the route's to fill; `filesKey` stays null — the
   * job fills it the next time it looks into the title's files.
   */
  saveCover(
    kind: AudiobookCoverKind,
    titleId: string,
    row: {
      source: 'manual';
      sourceKey: string;
      version: string;
      providerKey: string | null;
      providerCheckedAt: Date | null;
      checkedAt: Date;
    },
  ): Promise<void>;
  /** Removes one cover's row; the picture's files go with it. */
  removeCover(kind: AudiobookCoverKind, titleId: string): Promise<void>;
}

export function createAudiobookCoverStore(db: MediarrDb): AudiobookCoverStore {
  return {
    async book(id) {
      const [row] = await db
        .select({ asin: audiobooks.asin })
        .from(audiobooks)
        .where(eq(audiobooks.id, id));
      return row ?? null;
    },

    async author(id) {
      const [row] = await db
        .select({ id: audiobookAuthors.id })
        .from(audiobookAuthors)
        .where(eq(audiobookAuthors.id, id));
      return row ?? null;
    },

    async saveCover(kind, titleId, row) {
      const { source, sourceKey, version, providerKey, providerCheckedAt, checkedAt } = row;
      await db
        .insert(artwork)
        .values({
          kind,
          titleId,
          type: 'cover',
          source,
          sourceKey,
          version,
          filesKey: null,
          providerKey,
          providerCheckedAt,
          providerFailedAt: null,
          checkedAt,
        })
        .onConflictDoUpdate({
          target: [artwork.kind, artwork.titleId, artwork.type],
          set: {
            source,
            sourceKey,
            version,
            filesKey: null,
            providerKey,
            providerCheckedAt,
            providerFailedAt: null,
            checkedAt,
          },
        });
    },

    async removeCover(kind, titleId) {
      await db
        .delete(artwork)
        .where(and(eq(artwork.kind, kind), eq(artwork.titleId, titleId), eq(artwork.type, 'cover')));
    },
  };
}