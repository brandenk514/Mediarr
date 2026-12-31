import { and, asc, eq, gt, gte, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import { bookFileStem } from '@mediarr/module-books';
import type {
  LibraryFileCandidates,
  LibraryFileReason,
  LibraryFileState,
  RootFolderModule,
} from '@mediarr/shared';
import { parseCandidates, parseChoice, type StoredChoice } from './choice.js';

const { libraryFiles, musicTracks, rootFolders, tvEpisodes } = schema;

/**
 * Siblings a folder may hold before the one-book stem check gives up and
 * answers "not one book" (#707 second review): a folder past this is not
 * a one-book folder in any real library, and the safe answer skips the
 * shared metadata.opf rather than walking an unbounded folder per file.
 */
const MAX_FOLDER_SIBLINGS = 64;

/**
 * What identification reads and writes about `library_files` (M25, issue
 * #640). The scanner owns the file facts and the missing marks (#637); the
 * states here are identification's own — `state` and `reason` belong to it
 * (#640 to #643), and an admin's `ignored` choice outlasts every run.
 */
export interface PendingFileRow {
  id: string;
  rootFolderId: string;
  /** The root folder's path on disk; NFO reads and path comparisons start here. */
  rootPath: string;
  module: RootFolderModule;
  /** Relative to the root folder, in the table's byte order. */
  path: string;
  state: LibraryFileState;
  reason: string | null;
  /** The best guesses that are stored for it; null for none. */
  candidates: LibraryFileCandidates | null;
  firstSeenAt: Date;
  /** The title a person chose for it (#645); null when Mediarr decides. */
  chosen: { titleId: string; episode: StoredChoice['episode'] } | null;
}

export interface LibraryIdentifyStore {
  /**
   * Files waiting for identification: `new`, and the `unidentified` files an
   * import left behind (#639) — identification is what settles those. For TV
   * also those whose episode was not certain, and those that no episode uses
   * (#641), or that may fill in for a gone one; for music those that no track
   * uses (#714 review). Gone
   * files are out; a file that is merely missing can still be identified by
   * its name. Ordered by root folder, then by the bytes of their paths — the
   * scan's own order — so a run that is cut off leaves the rest waiting and
   * the next one picks them up.
   */
  pending(query: {
    module: RootFolderModule;
    /** The last row of the previous page; null for the first page. */
    after: { rootFolderId: string; path: string } | null;
    limit: number;
  }): Promise<PendingFileRow[]>;
  /** Whether no other media file is directly in the folder of this one. */
  isAloneInFolder(file: Pick<PendingFileRow, 'id' | 'rootFolderId' | 'path'>): Promise<boolean>;
  /**
   * Whether the folder holds one book (#707 second review, point 1):
   * Calibre keeps every format of a book in one folder, and files that
   * differ only in their extension are one book — the metadata.opf beside
   * them speaks for the book, not for a file. Files carrying other stems
   * are other books: one metadata.opf there names them all the same, the
   * danger isAloneInFolder guards for movies (#687) — that meaning stays
   * for movies; this is books' own. A folder past the stem check's cap
   * answers "not one book": the safe answer simply skips the shared
   * sidecar, and the file's own stem sidecar and container still speak.
   */
  isAloneBookInFolder(file: Pick<PendingFileRow, 'id' | 'rootFolderId' | 'path'>): Promise<boolean>;
  /**
   * Settles a file: `identified` when the movie's file is now, or
   * `unidentified` with its reason and the best guesses for #645. A row an
   * admin ignored keeps its state — that choice outlasts identification,
   * as it outlasts an import (#639).
   */
  setFileState(
    id: string,
    state: Extract<LibraryFileState, 'identified' | 'unidentified'>,
    reason: LibraryFileReason | null,
    candidates: LibraryFileCandidates | null,
    settled: {
      /** The title it was identified as; null for none. */
      titleId: string | null;
      /**
       * The choice that the decision was made with. One that a person made
       * meanwhile stays, and one whose title is gone from the library ends.
       */
      chosen: PendingFileRow['chosen'];
    },
  ): Promise<void>;
}

/**
 * TV files to look at again (#641). The provider may know the episode by now.
 * And a file that no episode points at is a second version, or its episode's
 * file is gone: it takes the place when that is free. So does a file with
 * several episodes when another one in its season lost its file.
 */
const waitingTvFile = or(
  and(eq(libraryFiles.state, 'unidentified'), eq(libraryFiles.reason, 'no_episode_number')),
  and(
    eq(libraryFiles.state, 'identified'),
    or(
      sql`not exists (select 1 from ${tvEpisodes} where ${tvEpisodes.libraryFileId} = ${libraryFiles.id})`,
      sql`exists (
        select 1 from tv_episodes own
        join tv_episodes other on other.season_id = own.season_id
        join library_files lost on lost.id = other.library_file_id
        where own.library_file_id = ${libraryFiles.id} and lost.gone_at is not null
      )`,
    ),
  ),
);

/**
 * Music files to look at again (#714 review): one that no track points at is a
 * second copy of a track, and takes its place once that file is gone.
 */
const waitingMusicFile = and(
  eq(libraryFiles.state, 'identified'),
  sql`not exists (select 1 from ${musicTracks} where ${musicTracks.libraryFileId} = ${libraryFiles.id})`,
);

export function createLibraryIdentifyStore(db: MediarrDb): LibraryIdentifyStore {
  return {
    async pending({ module, after, limit }) {
      const waiting = or(
        eq(libraryFiles.state, 'new'),
        // The files an import placed but could not attribute (#639):
        // identification is what settles them.
        and(eq(libraryFiles.state, 'unidentified'), eq(libraryFiles.reason, 'no_tracked_match')),
        module === 'tv' ? waitingTvFile : undefined,
        module === 'music' ? waitingMusicFile : undefined,
      );
      const cursor =
        after === null
          ? undefined
          : or(
              gt(libraryFiles.rootFolderId, after.rootFolderId),
              and(eq(libraryFiles.rootFolderId, after.rootFolderId), gt(libraryFiles.path, after.path)),
            );
      const rows = await db
        .select({
          id: libraryFiles.id,
          rootFolderId: libraryFiles.rootFolderId,
          rootPath: rootFolders.path,
          module: libraryFiles.module,
          path: libraryFiles.path,
          state: libraryFiles.state,
          reason: libraryFiles.reason,
          candidates: libraryFiles.candidates,
          firstSeenAt: libraryFiles.firstSeenAt,
          titleId: libraryFiles.titleId,
          choice: libraryFiles.choice,
        })
        .from(libraryFiles)
        .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
        .where(
          and(
            eq(libraryFiles.module, module),
            isNull(libraryFiles.goneAt),
            waiting,
            cursor,
          ),
        )
        .orderBy(asc(libraryFiles.rootFolderId), asc(libraryFiles.path))
        .limit(limit);
      return rows.map(({ titleId, choice, candidates, ...row }) => {
        const stored = parseChoice(choice);
        return {
          ...row,
          candidates: parseCandidates(candidates),
          chosen: titleId !== null && stored !== null ? { titleId, episode: stored.episode } : null,
        };
      });
    },

    async isAloneInFolder({ id, rootFolderId, path }) {
      const folder = path.slice(0, path.lastIndexOf('/') + 1);
      const [other] = await db
        .select({ id: libraryFiles.id })
        .from(libraryFiles)
        .where(
          and(
            eq(libraryFiles.rootFolderId, rootFolderId),
            ne(libraryFiles.id, id),
            isNull(libraryFiles.goneAt),
            // '0' is the character after '/'.
            folder === ''
              ? undefined
              : and(
                  gte(libraryFiles.path, folder),
                  lt(libraryFiles.path, `${folder.slice(0, -1)}0`),
                ),
            sql`coalesce(substring(${libraryFiles.path} from '^.*/'), '') = ${folder}`,
          ),
        )
        .limit(1);
      return other === undefined;
    },

    async isAloneBookInFolder({ id, rootFolderId, path }) {
      const folder = path.slice(0, path.lastIndexOf('/') + 1);
      const siblings = await db
        .select({ path: libraryFiles.path })
        .from(libraryFiles)
        .where(
          and(
            eq(libraryFiles.rootFolderId, rootFolderId),
            ne(libraryFiles.id, id),
            isNull(libraryFiles.goneAt),
            // '0' is the character after '/'.
            folder === ''
              ? undefined
              : and(
                  gte(libraryFiles.path, folder),
                  lt(libraryFiles.path, `${folder.slice(0, -1)}0`),
                ),
            sql`coalesce(substring(${libraryFiles.path} from '^.*/'), '') = ${folder}`,
          ),
        )
        .limit(MAX_FOLDER_SIBLINGS + 1);
      if (siblings.length > MAX_FOLDER_SIBLINGS) {
        return false;
      }
      // Files that differ only in their extension are one book (#707
      // second review): the folder holds one book when every sibling
      // carries this file's stem — a gone sibling is no book the folder
      // holds, and is already out of the query.
      const stem = bookFileStem(path);
      return siblings.every((sibling) => bookFileStem(sibling.path) === stem);
    },

    async setFileState(id, state, reason, candidates, { titleId, chosen }) {
      await db
        .update(libraryFiles)
        .set({
          ...{ state, reason, candidates, titleId },
          ...(chosen !== null && chosen.titleId !== titleId && { choice: null }),
        })
        .where(
          and(
            eq(libraryFiles.id, id),
            ne(libraryFiles.state, 'ignored'),
            chosen === null ? isNull(libraryFiles.choice) : eq(libraryFiles.titleId, chosen.titleId),
          ),
        );
    },
  };
}