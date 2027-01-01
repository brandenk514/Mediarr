import { extname } from 'node:path/posix';
import { sql, type SQL } from 'drizzle-orm';
import type { MediarrDb } from '@mediarr/db';
import type {
  LibraryFileState,
  LibraryMatchFolder,
  LibraryMatchModule,
  LibraryMatchTitle,
  MatchedModule,
} from '@mediarr/shared';
import { LIBRARY_MATCH_TITLES_LIMIT } from '@mediarr/shared';
import type { Transaction } from '../management/remove.js';
import { matchPaths, normalizePath, oldFolders } from './paths.js';

/**
 * What matching an older library to the media folders does with the titles of
 * one media type (issue #648). It only reads: the check shows it, and matching
 * carries it out in the transaction that it was made in.
 */

/** A movie, episode, track or edition that has a file, or had one in the older library. */
export interface Slot {
  id: string;
  titleId: string;
  title: string;
  year: number | null;
  isMonitored: boolean;
  /** The older library had a file for it. */
  isOld: boolean;
  /** Where that was; null when nobody said. */
  oldPath: string | null;
  /** Which library it was in there. */
  libraryId: string | null;
  /** Where the file is that it has now. */
  filePath: string | null;
  /** Its file in the media folders, if that is there. */
  fileId: string | null;
  hasLink: boolean;
  /** Only of a book's edition. */
  format: string | null;
  /** Only of an episode: its season and number. */
  position: string | null;
}

interface FolderFile {
  id: string;
  root: string;
  path: string;
  state: LibraryFileState;
  titleId: string | null;
  isChosen: boolean;
}

export interface ModulePlan {
  module: MatchedModule;
  slots: Slot[];
  /** The files that old slots get, by the slot's id. */
  links: Map<string, FolderFile>;
  /** The version of a movie that gets the free place, by the movie's id. */
  promoted: Set<string>;
  /**
   * Slots that a scan added next to an old one of the same title, for the same
   * file; the old one that stays is the value.
   */
  sameTitle: Map<string, string>;
  /** Titles that a scan added for files that an old title has; that title is the value. */
  duplicates: Map<string, string>;
  summary: LibraryMatchModule;
  folders: LibraryMatchFolder[];
}

type Reader = MediarrDb | Transaction;

async function rows<Row>(db: Reader, query: SQL): Promise<Row[]> {
  return [...(await db.execute(query))] as unknown as Row[];
}

/** For an album without any tracks; there is no row to change. */
const isPlaceholder = (id: string) => id.startsWith('album:');

const SLOTS: Record<MatchedModule, SQL> = {
  movies: sql`
    select m.id::text as "id", m.id as "titleId", m.title, m.year, m.monitored as "isMonitored",
      old.row_id is not null as "isOld", old.path as "oldPath", old.library_id as "libraryId",
      m.file_path as "filePath",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", null as "position"
    from movies m
    left join library_old_files old on old.module = 'movies' and old.row_id = m.id
    left join library_files lf on lf.id = m.library_file_id
    where old.row_id is not null or m.file_path is not null or m.library_file_id is not null
    order by m.title, m.id`,
  tv: sql`
    select e.id::text as "id", s.id as "titleId", s.title, extract(year from s.first_aired_at)::int as "year",
      s.monitored and e.monitored as "isMonitored",
      old.row_id is not null as "isOld", old.path as "oldPath", old.library_id as "libraryId",
      e.file_path as "filePath",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", n.season_number || '/' || e.episode_number as "position"
    from tv_episodes e
    join tv_seasons n on n.id = e.season_id
    join tv_series s on s.id = n.series_id
    left join library_old_files old on old.module = 'tv' and old.row_id = e.id
    left join library_files lf on lf.id = e.library_file_id
    where old.row_id is not null or e.file_path is not null or e.library_file_id is not null
    order by s.title, s.id, n.season_number, e.episode_number, e.id`,
  music: sql`
    select coalesce(t.id::text, 'album:' || a.id) as "id", a.id as "titleId", a.title, a.year,
      a.monitored and r.monitored as "isMonitored",
      old.row_id is not null as "isOld", old.path as "oldPath", old.library_id as "libraryId",
      t.file_path as "filePath",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", null as "position"
    from music_albums a
    join music_artists r on r.id = a.artist_id
    left join music_tracks t on t.album_id = a.id
    left join library_old_files old on old.module = 'music' and old.row_id = coalesce(t.id, a.id)
    left join library_files lf on lf.id = t.library_file_id
    where old.row_id is not null or t.file_path is not null or t.library_file_id is not null
    order by a.title, a.id, t.disc_number, t.track_number, t.id`,
  books: sql`
    select e.id::text as "id", b.id as "titleId", b.title, b.year,
      b.monitored and u.monitored as "isMonitored",
      old.row_id is not null as "isOld", old.path as "oldPath", old.library_id as "libraryId",
      e.file_path as "filePath",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      lower(e.format) as "format", null as "position"
    from book_editions e
    join book_books b on b.id = e.book_id
    join book_authors u on u.id = b.author_id
    left join library_old_files old on old.module = 'books' and old.row_id = e.id
    left join library_files lf on lf.id = e.library_file_id
    where old.row_id is not null or e.file_path is not null or e.library_file_id is not null
    order by b.title, b.id, e.id`,
};

async function readSlots(db: Reader, module: MatchedModule): Promise<Slot[]> {
  const found = await rows<Slot>(db, SLOTS[module]);
  return found.map((slot) => ({
    ...slot,
    oldPath: slot.oldPath === null ? null : normalizePath(slot.oldPath),
  }));
}

/** By the title: what is left without a file. */
function missingOf(
  module: MatchedModule,
  slots: readonly Slot[],
  isOf: (slot: Slot) => boolean,
  hasFile: (slot: Slot) => boolean,
) {
  // One edition is enough for a book: nobody looks for the others.
  const inLibrary = new Set(
    module === 'books' ? slots.filter(hasFile).map(({ titleId }) => titleId) : [],
  );
  const titles = new Map<string, LibraryMatchTitle>();
  for (const slot of slots) {
    if (!isOf(slot) || hasFile(slot)) continue;
    const isMonitored = slot.isMonitored && !inLibrary.has(slot.titleId);
    const known = titles.get(slot.titleId);
    if (known === undefined) {
      const { titleId: id, title, year } = slot;
      titles.set(id, { id, title, year, files: 1, isMonitored });
    } else {
      known.files += 1;
      known.isMonitored ||= isMonitored;
    }
  }
  const all = [...titles.values()];
  return {
    titles: all.length,
    monitored: all.filter(({ isMonitored }) => isMonitored).length,
    // First those that a search would be started for.
    items: all
      .sort((a, b) => Number(b.isMonitored) - Number(a.isMonitored))
      .slice(0, LIBRARY_MATCH_TITLES_LIMIT),
  };
}

export async function planModule(db: Reader, module: MatchedModule): Promise<ModulePlan> {
  const slots = await readSlots(db, module);
  const files = await rows<FolderFile>(
    db,
    sql`select lf.id, rf.path as "root", lf.path, lf.state, lf.title_id as "titleId",
        lf.choice is not null as "isChosen"
      from library_files lf join root_folders rf on rf.id = lf.root_folder_id
      where lf.module = ${module} and lf.gone_at is null
      order by rf.path, lf.path`,
  );
  const fileById = new Map(files.map((file) => [file.id, file]));
  const old = slots.filter(({ isOld }) => isOld);
  const byTitle = new Map<string, Slot[]>();
  for (const slot of slots) {
    const others = byTitle.get(slot.titleId);
    if (others === undefined) byTitle.set(slot.titleId, [slot]);
    else others.push(slot);
  }

  // 1. and 2. By the path, as it is or with another start.
  const withPath = (some: readonly Slot[]) =>
    some.flatMap(({ id, oldPath }) => (oldPath === null ? [] : [{ id, path: oldPath }]));
  const matches = matchPaths(
    module,
    withPath(old.filter(({ fileId }) => fileId === null)),
    files,
    withPath(old.filter(({ fileId }) => fileId !== null)),
  );
  const links = new Map<string, FolderFile>();
  for (const slot of old) {
    const file = fileById.get(matches.files.get(slot.id) ?? '');
    // Somebody said that the file is another title.
    if (file === undefined || (file.isChosen && file.titleId !== slot.titleId)) continue;
    links.set(slot.id, file);
  }

  // 3. By the title. Identification went by ids, names and episode numbers, and
  // most of what it found is linked. What is left are a movie's other versions,
  // and a book's file that it added as an edition of its own.
  const promoted = new Set<string>();
  const sameTitle = new Map<string, string>();
  const unlinked = old.filter(({ id, fileId }) => fileId === null && !links.has(id));
  if (module === 'movies') {
    const versions = await rows<{ movieId: string; fileId: string }>(
      db,
      sql`select v.movie_id as "movieId", v.library_file_id as "fileId" from movie_versions v
        join library_files lf on lf.id = v.library_file_id and lf.gone_at is null
        order by lf.path`,
    );
    const byMovie = new Map(versions.toReversed().map((one) => [one.movieId, one.fileId]));
    for (const { id } of unlinked) {
      const file = fileById.get(byMovie.get(id) ?? '');
      if (file === undefined) continue;
      links.set(id, file);
      promoted.add(id);
    }
  }
  const taken = new Set([...links.values()].map(({ id }) => id));
  if (module === 'books') {
    for (const slot of unlinked) {
      const format = slot.format ?? extname(slot.oldPath ?? '').slice(1).toLowerCase();
      const same = byTitle
        .get(slot.titleId)!
        .find(
          ({ isOld, fileId, format: other }) =>
            !isOld && fileId !== null && other === format && !taken.has(fileId),
        );
      const file = fileById.get(same?.fileId ?? '');
      if (file === undefined) continue;
      links.set(slot.id, file);
      taken.add(file.id);
    }
  }

  // The files that a scan had given to a title of their own.
  const titleOfFile = new Map<string, Set<string>>();
  const slotOfFile = new Map<string, Slot>();
  for (const slot of old) {
    const file = links.get(slot.id);
    if (file === undefined) continue;
    titleOfFile.set(file.id, (titleOfFile.get(file.id) ?? new Set()).add(slot.titleId));
    slotOfFile.set(file.id, slot);
  }
  const duplicates = new Map<string, string>();
  for (const [titleId, own] of byTitle) {
    if (own.some(({ isOld }) => isOld)) {
      if (module !== 'music' && module !== 'books') continue;
      for (const slot of own) {
        const holder = slotOfFile.get(slot.fileId ?? '');
        if (!slot.isOld && holder?.titleId === titleId) sameTitle.set(slot.id, holder.id);
      }
      continue;
    }
    const takers = new Set<string>();
    const isWholeTaken = own.every(({ fileId }) => {
      const titles = titleOfFile.get(fileId ?? '');
      titles?.forEach((id) => takers.add(id));
      return titles !== undefined;
    });
    const [taker] = takers;
    if (isWholeTaken && takers.size === 1) duplicates.set(titleId, taker!);
  }

  const fileOf = ({ id, fileId }: Slot) => links.get(id) ?? fileById.get(fileId ?? '');
  const used = new Set(old.flatMap((slot) => fileOf(slot)?.id ?? []));
  const free = files.filter(({ id }) => !used.has(id));
  const countFree = (state: LibraryFileState) => free.filter((file) => file.state === state).length;
  const libraries = await rows<{ id: string; path: string }>(
    db,
    sql`select distinct library_id as id, library_folders as path from library_old_files
      where module = ${module} and library_id is not null and library_folders is not null`,
  );
  return {
    module,
    slots,
    links,
    promoted,
    sameTitle,
    duplicates,
    summary: {
      moduleId: module,
      files: old.length,
      matched: old.filter((slot) => fileOf(slot) !== undefined).length,
      missing: missingOf(
        module,
        slots,
        ({ isOld }) => isOld,
        (slot) => fileOf(slot) !== undefined,
      ),
      newFiles: countFree('identified'),
      unidentified: countFree('unidentified'),
      waiting: countFree('new'),
    },
    folders: oldFolders(
      old.flatMap((slot) =>
        slot.oldPath === null
          ? []
          : [
              {
                path: slot.oldPath,
                libraryId: slot.libraryId,
                foundIn: fileOf(slot)?.root ?? null,
              },
            ],
      ),
      // The folders of one library are joined with "|".
      new Map(
        libraries.map(({ id, path }) => [
          id,
          path.split('|').map((one) => normalizePath(one).replace(/(?<=.)\/+$/, '')),
        ]),
      ),
    ).map((folder) => ({ moduleId: module, ...folder })),
  };
}

/** What became of the titles of the older library, as it is now. */
export async function resultOf(
  db: MediarrDb,
  module: MatchedModule,
): Promise<Pick<LibraryMatchModule, 'moduleId' | 'files' | 'matched' | 'missing' | 'waiting'>> {
  const slots = await readSlots(db, module);
  const [waiting] = await rows<{ files: number }>(
    db,
    sql`select count(*)::int as files from library_files
      where module = ${module} and gone_at is null and state = 'new'`,
  );
  const hasFile = ({ fileId, hasLink, filePath }: Slot) =>
    fileId !== null || (!hasLink && filePath !== null);
  const old = slots.filter(({ isOld }) => isOld);
  return {
    moduleId: module,
    files: old.length,
    matched: old.filter(hasFile).length,
    missing: missingOf(module, slots, ({ isOld }) => isOld, hasFile),
    waiting: waiting?.files ?? 0,
  };
}

/** The old slots of the library that there is a row for. */
export const oldSlots = ({ slots }: ModulePlan): Slot[] =>
  slots.filter(({ isOld, id }) => isOld && !isPlaceholder(id));
