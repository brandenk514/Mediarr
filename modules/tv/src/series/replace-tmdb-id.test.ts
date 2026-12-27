import { describe, expect, it } from 'vitest';
import type { MediarrDb } from '@mediarr/db';
import { replaceSeriesTmdbId } from './replace-tmdb-id.js';

/** A transaction stand-in: no conflict, no provider episodes, records the reset. */
function fakeDb(): { db: MediarrDb; sets: Array<Record<string, unknown>> } {
  const sets: Array<Record<string, unknown>> = [];
  const rows = Object.assign(Promise.resolve([]), { limit: async () => [] });
  const from = { where: () => rows, innerJoin: () => from };
  const tx = {
    select: () => ({ from: () => from }),
    update: () => ({
      set: (values: Record<string, unknown>) => {
        sets.push(values);
        return { where: () => ({ returning: async () => [{ id: 's1' }] }) };
      },
    }),
  };
  const db = { transaction: (run: (t: typeof tx) => unknown) => run(tx) };
  return { db: db as unknown as MediarrDb, sets };
}

describe('replaceSeriesTmdbId', () => {
  it("clears the previous match's artwork, the backdrop included (#131, #586)", async () => {
    const { db, sets } = fakeDb();
    await expect(replaceSeriesTmdbId(db, 's1', 1, 2)).resolves.toMatchObject({ status: 'replaced' });
    expect(sets).toEqual([
      expect.objectContaining({ tmdbId: 2, posterUrl: null, backdropPath: null }),
    ]);
  });
});
