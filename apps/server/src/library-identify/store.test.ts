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
