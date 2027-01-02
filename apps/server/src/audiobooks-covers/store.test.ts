/**
 * The cover store writes the artwork rows the cover routes (#410) leave
 * behind, so this needs Postgres, as in CI. A hand-set cover replaces what
 * was there, and its removal takes the row alone — never another title's.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createAudiobookCoverStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const AT = new Date('2026-12-31T10:00:00Z');

describe.skipIf(databaseUrl === undefined)('audiobook cover rows in Postgres (#410)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let db: MediarrDb;
  let store: ReturnType<typeof createAudiobookCoverStore>;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    db = database.db;
    store = createAudiobookCoverStore(db);
  }, 60_000);
  afterAll(() => database?.close());

  const { artwork, audiobooks, audiobookAuthors } = schema;

  /** Each test gets its own rows: the suite's tests share the database. */
  async function book(asin: string | null) {
    const [row] = await db
      .insert(audiobooks)
      .values({ title: `Book ${randomUUID()}`, asin })
      .returning();
    return row!;
  }

  async function addAuthor(name: string) {
    const [row] = await db.insert(audiobookAuthors).values({ name }).returning();
    return row!;
  }

  const row = (over: Partial<{ version: string; sourceKey: string }> = {}) => ({
    source: 'manual' as const,
    sourceKey: 'upload',
    version: 'v1',
    providerKey: null,
    providerCheckedAt: null,
    checkedAt: AT,
    ...over,
  });

  const savedRows = (kind: 'audiobook' | 'audiobookAuthor', titleId: string) =>
    db
      .select()
      .from(artwork)
      .where(
        and(eq(artwork.kind, kind), eq(artwork.titleId, titleId), eq(artwork.type, 'cover')),
      );

  it('finds the ASIN a book carries, or that there is no such book', async () => {
    const withAsin = await book('B08G9PH11Z');
    expect(await store.book(withAsin.id)).toEqual({ asin: 'B08G9PH11Z' });
    const without = await book(null);
    expect(await store.book(without.id)).toEqual({ asin: null });
    expect(await store.book(randomUUID())).toBeNull();
  });

  it('finds an author, or that there is none', async () => {
    const author = await addAuthor('Terry Pratchett');
    expect(await store.author(author.id)).toEqual({ id: author.id });
    expect(await store.author(randomUUID())).toBeNull();
  });

  it('saves a hand-set cover, and replaces it when the hand sets it again', async () => {
    const withAsin = await book('B08G9PH11Z');
    await store.saveCover('audiobook', withAsin.id, row());
    await store.saveCover('audiobook', withAsin.id, {
      ...row({ version: 'v2', sourceKey: 'provider' }),
      providerKey: JSON.stringify({ from: 'audnexus', asin: 'B08G9PH11Z' }),
      providerCheckedAt: AT,
    });
    const [saved] = await savedRows('audiobook', withAsin.id);
    expect(saved).toMatchObject({
      kind: 'audiobook',
      titleId: withAsin.id,
      type: 'cover',
      source: 'manual',
      sourceKey: 'provider',
      version: 'v2',
      // The job fills these the next time it looks into the title.
      filesKey: null,
      providerFailedAt: null,
    });
    expect(await savedRows('audiobook', withAsin.id)).toHaveLength(1);
  });

  it('removes one cover\'s row, and only that one', async () => {
    const first = await book('B08G9PH11Z');
    const second = await book('B08G9PH12Z');
    const author = await addAuthor('Neil Gaiman');
    await store.saveCover('audiobook', first.id, row());
    await store.saveCover('audiobook', second.id, row());
    await store.saveCover('audiobookAuthor', author.id, row());
    // A backdrop row of the same title survives a cover's removal.
    await db.insert(artwork).values({
      kind: 'audiobook',
      titleId: second.id,
      type: 'backdrop',
      checkedAt: AT,
    });
    await store.removeCover('audiobook', first.id);
    expect(await savedRows('audiobook', first.id)).toHaveLength(0);
    expect(await savedRows('audiobook', second.id)).toHaveLength(1);
    expect(await savedRows('audiobookAuthor', author.id)).toHaveLength(1);
  });
});