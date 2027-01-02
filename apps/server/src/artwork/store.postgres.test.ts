/**
 * The artwork store's guarded writes (#826 review): the job reads every row
 * at its start and saves them later, while the cover routes can set a cover
 * by hand or remove one meanwhile. The job's write of a row it read must
 * leave a manual row it did not read alone and must not put back a removed
 * row — in the statement itself, so no gap between the read and the save can
 * widen it. The manual row the run itself read stays the run's to write
 * (#410: its cache lost, it gives its place to the automatic ones).
 * Tested against a real Postgres, skipped when TEST_DATABASE_URL is unset,
 * as in CI it is set. The job that writes through this store is tested in
 * artwork.test.ts, where a hand falls between its read and its save.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createArtworkStore, type ArtworkRow } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(databaseUrl === undefined)('the artwork store in Postgres (#826)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let store: ReturnType<typeof createArtworkStore>;
  const now = new Date('2026-12-31T12:00:00Z');

  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    store = createArtworkStore(db);
  }, 60_000);
  afterAll(() => database?.close());

  const { artwork } = schema;

  /** A row as the job read it at its start: a provider cover of an audiobook. */
  function jobRow(titleId: string, overrides: Partial<ArtworkRow> = {}): ArtworkRow {
    return {
      kind: 'audiobook',
      titleId,
      type: 'cover',
      source: 'provider',
      sourceKey: 'audnexus',
      version: '0123456789abcdef',
      filesKey: null,
      providerKey: JSON.stringify({ from: 'audnexus', asin: 'B08G9PH11Z' }),
      providerCheckedAt: now,
      providerFailedAt: null,
      checkedAt: now,
      ...overrides,
    };
  }

  const rowOf = async (titleId: string) =>
    (
      await db
        .select()
        .from(artwork)
        .where(and(eq(artwork.kind, 'audiobook'), eq(artwork.titleId, titleId), eq(artwork.type, 'cover')))
    )[0];

  /** What the cover route writes when a person sets a cover by hand. */
  const byHand = () => ({
    source: 'manual' as const,
    sourceKey: 'upload',
    version: 'abcdef0123456789',
    filesKey: null,
    providerKey: null,
    providerCheckedAt: null,
    providerFailedAt: null,
    checkedAt: now,
  });

  it('writes a row the table did not have, and a row it had and nothing touched', async () => {
    const fresh = randomUUID();
    await store.save(jobRow(fresh));
    expect(await rowOf(fresh)).toMatchObject({ source: 'provider', version: '0123456789abcdef' });

    // The job's ordinary update of a row that is still its own.
    const changed = jobRow(fresh, { source: 'folder', sourceKey: 'cover.jpg', version: 'fedcba9876543210' });
    await store.update(changed, jobRow(fresh));
    expect(await rowOf(fresh)).toMatchObject({ source: 'folder', version: 'fedcba9876543210' });
    // And the upsert of a row it did read, for a title that was not there at
    // the start but is there now: the write lands.
    await store.save(jobRow(fresh, { source: 'file', version: '1111111111111111' }));
    expect(await rowOf(fresh)).toMatchObject({ source: 'file', version: '1111111111111111' });
  });

  it('leaves a row a person set by hand alone, in the statement itself', async () => {
    const titleId = randomUUID();
    // The job read the provider row at its start; meanwhile the route set it
    // by hand — the #826 review's race, between the read and the save.
    await store.save(jobRow(titleId));
    await db.update(artwork).set(byHand()).where(eq(artwork.titleId, titleId));

    // The job's write of the row it read: refused, both the update of a known
    // row and the upsert of one the run did not read.
    await store.update(jobRow(titleId, { source: 'folder', version: 'fedcba9876543210' }), jobRow(titleId));
    expect(await rowOf(titleId)).toMatchObject({ source: 'manual', sourceKey: 'upload' });
    await store.save(jobRow(titleId, { source: 'folder', version: 'fedcba9876543210' }));
    expect(await rowOf(titleId)).toMatchObject({
      source: 'manual',
      sourceKey: 'upload',
      version: 'abcdef0123456789',
    });
  });

  it('writes a manual row the run itself read, and no other (#826 review, #410)', async () => {
    const titleId = randomUUID();
    await store.save(jobRow(titleId));
    await db.update(artwork).set(byHand()).where(eq(artwork.titleId, titleId));
    // The run read the manual row — its cache lost, the row gives its place
    // to the automatic cover: the row it read is the row it may write.
    const read = { ...jobRow(titleId), ...byHand() };
    await store.update(jobRow(titleId, { source: 'folder', version: 'fedcba9876543210' }), read);
    expect(await rowOf(titleId)).toMatchObject({ source: 'folder', version: 'fedcba9876543210' });

    // A hand that set a different manual cover while the run worked is left
    // alone, although the run read a manual row: only the row it read is the
    // run's to write.
    await db.update(artwork).set({ ...byHand(), version: '9999999999999999' }).where(eq(artwork.titleId, titleId));
    await store.update(jobRow(titleId, { source: 'file', version: '1111111111111111' }), read);
    expect(await rowOf(titleId)).toMatchObject({ source: 'manual', version: '9999999999999999' });
  });

  it('writes only the row it names, whatever other rows carry (#826 review)', async () => {
    const first = randomUUID();
    const second = randomUUID();
    // Two rows that carry the same source and version: the run reads one and
    // writes it, and the other must stay untouched although its source and
    // version match what the run read — the guard's "or" below the identity
    // of the row would write over it if the condition were not parenthesised.
    const shared = jobRow(first, { source: 'manual', version: 'shared-version' });
    await store.save(shared);
    await store.save(jobRow(second, { source: 'manual', version: 'shared-version' }));
    await store.update(
      jobRow(first, { source: 'folder', version: 'fedcba9876543210' }),
      shared,
    );
    expect(await rowOf(first)).toMatchObject({ source: 'folder', version: 'fedcba9876543210' });
    expect(await rowOf(second)).toMatchObject({ source: 'manual', version: 'shared-version' });
  });

  it('does not put back a row removed while the run worked', async () => {
    const titleId = randomUUID();
    await store.save(jobRow(titleId));
    await db.delete(artwork).where(eq(artwork.titleId, titleId));

    // The job's write of the row it read: an update of a row that is gone —
    // the row stays gone, not put back with what the run found.
    await store.update(jobRow(titleId, { source: 'folder', version: 'fedcba9876543210' }), jobRow(titleId));
    expect(await rowOf(titleId)).toBeUndefined();
  });
});