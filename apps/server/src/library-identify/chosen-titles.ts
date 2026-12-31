import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { schema, type MediarrDb } from '@mediarr/db';
import type { ChosenTitle, ChosenTitleOf, RootFolderModule } from '@mediarr/shared';
import { LIBRARY } from '../requests/store.js';
import { parseChoice } from './choice.js';

const { libraryFiles, rootFolders } = schema;

/** The titles that people chose for the files of a module (#645), for one sync with a media server. */
export async function loadChosenTitles(
  db: MediarrDb,
  module: RootFolderModule,
): Promise<ChosenTitleOf> {
  const { table } = LIBRARY[module];
  const chosenFiles = alias(libraryFiles, 'chosen_files');
  // With the other files of the same names: a path must not be taken for the
  // one of a chosen file when it is theirs.
  const rows = await db
    .select({
      root: rootFolders.path,
      path: libraryFiles.path,
      // Null for a title that is gone from the library: nobody's choice any more.
      titleId: table.id,
      choice: libraryFiles.choice,
    })
    .from(libraryFiles)
    .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
    .leftJoin(table, eq(table.id, libraryFiles.titleId))
    .where(
      and(
        eq(libraryFiles.module, module),
        isNull(libraryFiles.goneAt),
        inArray(
          sql`substring(${libraryFiles.path} from '[^/]*$')`,
          db
            .select({ name: sql`substring(${chosenFiles.path} from '[^/]*$')` })
            .from(chosenFiles)
            .where(
              and(
                eq(chosenFiles.module, module),
                isNotNull(chosenFiles.choice),
                isNull(chosenFiles.goneAt),
              ),
            ),
        ),
      ),
    );
  const byFullPath = new Map<string, ChosenTitle | null>();
  const byRelativePath = new Map<string, ChosenTitle | null>();
  for (const { root, path, titleId, choice } of rows) {
    const stored = titleId === null ? null : parseChoice(choice);
    const chosen =
      titleId === null || stored === null ? null : { titleId, episode: stored.episode };
    byFullPath.set(`${root}/${path}`, chosen);
    // Never by the bare name: "01 - Intro.flac" is in many folders. And two
    // root folders with the same path in them leave open which one is meant.
    if (path.includes('/')) byRelativePath.set(path, byRelativePath.has(path) ? null : chosen);
  }
  return (filePath) => {
    const exact = byFullPath.get(filePath);
    if (exact !== undefined) return exact;
    if (byRelativePath.size === 0) return null;
    // The media server may have the folder under another path: the longest end wins.
    for (let slash = filePath.indexOf('/'); slash !== -1; slash = filePath.indexOf('/', slash + 1)) {
      const found = byRelativePath.get(filePath.slice(slash + 1));
      if (found !== undefined) return found;
    }
    return null;
  };
}
