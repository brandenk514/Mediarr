import { fileURLToPath, pathToFileURL } from 'node:url';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import { createDb, type MediarrDb } from './client.js';

// Resolves to packages/db/drizzle whether this runs from src/ or dist/.
export const MIGRATIONS_FOLDER = fileURLToPath(new URL('../drizzle', import.meta.url));

export async function runMigrations(db: MediarrDb): Promise<void> {
  await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER });
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL environment variable is required');
    process.exit(1);
  }
  const db = createDb(databaseUrl);
  try {
    await runMigrations(db);
    console.log('Migrations applied.');
    await db.$client.end();
    process.exit(0);
  } catch (error) {
    console.error('Migration failed:', error);
    await db.$client.end().catch(() => undefined);
    process.exit(1);
  }
}