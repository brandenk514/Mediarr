/** Which files and movies identification picks is decided in SQL, so this needs Postgres, as in CI. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@mediarr/db';
import { createMovieImportStore, promoteSurvivingVersions } from '@mediarr/module-movies';
import { openTestDatabase } from '../library-scan/test-stores.js';
import { createLibraryIdentifyStore } from './store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const FACTS = { size: 5_000_000_000, modifiedAt: new Date(1_700_000_000_123), inode: '7', device: '1' };
const GRADE = { resolution: '1080p', source: 'bluray', gradedFrom: 'filename' } as const;

describe.skipIf(databaseUrl === undefined)('identification in Postgres (#687 review)', () => {
  let database: Awaited<ReturnType<typeof openTestDatabase>>;
  let rootFolderId: string;
  beforeAll(async () => {
    database = await openTestDatabase(databaseUrl!);
    const [folder] = await database.db
      .insert(schema.rootFolders)
      .values({ moduleId: 'movies', path: '/media/movies' })
      .returning();
    rootFolderId = folder!.id;
  }, 60_000);
  afterAll(() => database?.close());

  async function file(path: string, goneAt: Date | null = null) {
    const [row] = await database.db
      .insert(schema.libraryFiles)
      .values({ rootFolderId, module: 'movies', path, goneAt, ...FACTS })
      .returning();
    return row!;
  }

  it('knows whether a file is alone in its folder', async () => {
    const store = createLibraryIdentifyStore(database.db);
    const alone = await file('Heat (1995)/heat.mkv');
    await file('Heat (1995)/Extras/scene.mkv');
    await file('Heat (1995)/old.mkv', new Date());
    await file('Heat (1995) Remux/heat.mkv');
    const pair = await file('Action/a.mkv');
    await file('Action/b.mkv');
    const top = await file('top.mkv');
    await expect(store.isAloneInFolder(alone)).resolves.toBe(true);
    await expect(store.isAloneInFolder(pair)).resolves.toBe(false);
    await expect(store.isAloneInFolder(top)).resolves.toBe(true);
    await file('top 2.mkv');
    await expect(store.isAloneInFolder(top)).resolves.toBe(false);
  });

  it('tells one book from two by the stem, not by the file count', async () => {
    // #707 second review, point 1: books' own rule — Calibre keeps every
    // format of a book in one folder, and files that differ only in their
    // extension are one book, so the metadata.opf beside them speaks for
    // the book. Files carrying other stems are other books. The movies'
    // file-count rule (#687) keeps its meaning beside it.
    const [booksFolder] = await database.db
      .insert(schema.rootFolders)
      .values({ moduleId: 'books', path: '/media/books' })
      .returning();
    const bookRootId = booksFolder!.id;
    async function book(path: string, goneAt: Date | null = null) {
      const [row] = await database.db
        .insert(schema.libraryFiles)
        .values({ rootFolderId: bookRootId, module: 'books', path, goneAt, ...FACTS })
        .returning();
      return row!;
    }
    const store = createLibraryIdentifyStore(database.db);
    // One book in several formats — the gone format is no book the folder
    // holds, and is already out of the query.
    const epub = await book('Calibre/Dune.epub');
    await book('Calibre/Dune.mobi');
    await book('Calibre/Dune.azw3', new Date());
    // Two books in one folder: one metadata.opf there names them all the
    // same — the danger the movies' rule guards (#687).
    const dune = await book('Shelf/Dune.epub');
    const neuromancer = await book('Shelf/Neuromancer.epub');
    // A file alone in its folder is one book.
    const alone = await book('Solo/The Hobbit.epub');

    await expect(store.isAloneBookInFolder(epub)).resolves.toBe(true);
    await expect(store.isAloneBookInFolder(dune)).resolves.toBe(false);
    await expect(store.isAloneBookInFolder(neuromancer)).resolves.toBe(false);
    await expect(store.isAloneBookInFolder(alone)).resolves.toBe(true);
    // The movies' meaning is untouched: the folder holds several media
    // files, so isAloneInFolder still answers "not alone" (#687).
    await expect(store.isAloneInFolder(epub)).resolves.toBe(false);
    await expect(store.isAloneInFolder(alone)).resolves.toBe(true);
  });

  it('gives a movie whose file is gone the version that is still there', async () => {
    const { db } = database;
    const movies = createMovieImportStore(db);
    const gone = await file('Dune/2160p.mkv', new Date());
    const left = await file('Dune/1080p.mkv');
    const present = await file('Alien/2160p.mkv');
    const spare = await file('Alien/1080p.mkv');
    const [dune, alien] = await db
      .insert(schema.movies)
      .values([
        { title: 'Dune', libraryFileId: gone.id },
        { title: 'Alien', libraryFileId: present.id },
      ])
      .returning();
    await db.insert(schema.movieVersions).values([
      { movieId: dune!.id, libraryFileId: left.id, quality: GRADE },
      { movieId: alien!.id, libraryFileId: spare.id, quality: GRADE },
    ]);

    await expect(promoteSurvivingVersions(movies)).resolves.toBe(1);

    const [after] = await db.select().from(schema.movies).where(eq(schema.movies.id, dune!.id));
    expect(after).toMatchObject({
      libraryFileId: left.id,
      filePath: '/media/movies/Dune/1080p.mkv',
      quality: GRADE,
    });
    const versions = await db
      .select()
      .from(schema.movieVersions)
      .where(eq(schema.movieVersions.movieId, dune!.id));
    expect(versions.map((version) => version.libraryFileId)).toEqual([gone.id]);
    await expect(promoteSurvivingVersions(movies)).resolves.toBe(0);
  });
});
