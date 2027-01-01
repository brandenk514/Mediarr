import { extname } from 'node:path/posix';
import { sql, type SQL } from 'drizzle-orm';
import type { MediarrDb } from '@mediarr/db';
import type {
  LibraryFileState,
  LibrarySwitchFolder,
  LibrarySwitchModule,
  LibrarySwitchTitle,
  MatchedModule,
} from '@mediarr/shared';
import { LIBRARY_SWITCH_TITLES_LIMIT } from '@mediarr/shared';
import type { Transaction } from '../management/remove.js';
import { matchPaths, normalizePath, serverFolders } from './paths.js';

/**
 * What a switch from the media server to the media folders does with the titles
 * of one media type (issue #646). It only reads: the check shows it, and the
 * switch carries it out in the transaction that it was made in.
 */

/** A movie, episode, track or edition that has a file, or that the media server says is there. */
export interface Slot {
  id: string;
  titleId: string;
  title: string;
  year: number | null;
  isMonitored: boolean;
  /** It is in the library because of the media server, or by a path that no scan has found. */
  isOld: boolean;
  /** Where its file is, as the media server says; null when it does not say. */
  oldPath: string | null;
  /** Its library on the media server. */
  libraryId: string | null;
  /** It was in the library before the switch, once there was one. */
  wasSwitched: boolean;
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
  summary: LibrarySwitchModule;
  folders: LibrarySwitchFolder[];
}

type Reader = MediarrDb | Transaction;

async function rows<Row>(db: Reader, query: SQL): Promise<Row[]> {
  return [...(await db.execute(query))] as unknown as Row[];
}

/** For an album that the server has without any tracks; there is no row to change. */
const isPlaceholder = (id: string) => id.startsWith('album:');

const SLOTS: Record<MatchedModule, SQL> = {
  movies: sql`
    select m.id::text as "id", m.id as "titleId", m.title, m.year, m.monitored as "isMonitored",
      m.media_item_id is not null as "hasItem", mi.details->>'filePath' as "itemPath",
      m.file_path as "filePath", mi.media_library_id as "libraryId",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", null as "position",
      m.id in (select row_id from library_switch_rows where table_name = 'movies') as "wasSwitched"
    from movies m
    left join media_items mi on mi.id = m.media_item_id
    left join library_files lf on lf.id = m.library_file_id
    where m.media_item_id is not null or m.file_path is not null or m.library_file_id is not null
      or m.id in (select row_id from library_switch_rows where table_name = 'movies')
    order by m.title, m.id`,
  tv: sql`
    select e.id::text as "id", s.id as "titleId", s.title, extract(year from s.first_aired_at)::int as "year",
      s.monitored and e.monitored as "isMonitored",
      e.media_item_id is not null as "hasItem", mi.details->>'filePath' as "itemPath",
      e.file_path as "filePath", mi.media_library_id as "libraryId",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", n.season_number || '/' || e.episode_number as "position",
      e.id in (select row_id from library_switch_rows where table_name = 'tv_episodes') as "wasSwitched"
    from tv_episodes e
    join tv_seasons n on n.id = e.season_id
    join tv_series s on s.id = n.series_id
    left join media_items mi on mi.id = e.media_item_id
    left join library_files lf on lf.id = e.library_file_id
    where e.media_item_id is not null or e.file_path is not null or e.library_file_id is not null
      or e.id in (select row_id from library_switch_rows where table_name = 'tv_episodes')
    order by s.title, s.id, n.season_number, e.episode_number, e.id`,
  // An album of the media server is not looked for, whatever its tracks have.
  // Without the server its tracks count, so those without a file belong here.
  music: sql`
    select coalesce(t.id::text, 'album:' || a.id) as "id", a.id as "titleId", a.title, a.year,
      a.monitored and r.monitored as "isMonitored",
      t.media_item_id is not null
        or (a.media_item_id is not null and t.file_path is null and t.library_file_id is null) as "hasItem",
      mi.details->>'filePath' as "itemPath",
      t.file_path as "filePath", mi.media_library_id as "libraryId",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      null as "format", null as "position",
      coalesce(t.id in (select row_id from library_switch_rows where table_name = 'music_tracks'),
        a.id in (select row_id from library_switch_rows where table_name = 'music_albums')) as "wasSwitched"
    from music_albums a
    join music_artists r on r.id = a.artist_id
    left join music_tracks t on t.album_id = a.id
    left join media_items mi on mi.id = t.media_item_id
    left join library_files lf on lf.id = t.library_file_id
    where a.media_item_id is not null or t.media_item_id is not null
      or t.file_path is not null or t.library_file_id is not null
      or coalesce(t.id in (select row_id from library_switch_rows where table_name = 'music_tracks'),
        a.id in (select row_id from library_switch_rows where table_name = 'music_albums'))
    order by a.title, a.id, t.disc_number, t.track_number, t.id`,
  books: sql`
    select e.id::text as "id", b.id as "titleId", b.title, b.year,
      b.monitored and u.monitored as "isMonitored",
      e.media_item_id is not null as "hasItem", mi.details->>'filePath' as "itemPath",
      e.file_path as "filePath", mi.media_library_id as "libraryId",
      case when lf.gone_at is null then lf.id end as "fileId", lf.id is not null as "hasLink",
      lower(e.format) as "format", null as "position",
      e.id in (select row_id from library_switch_rows where table_name = 'book_editions') as "wasSwitched"
    from book_editions e
    join book_books b on b.id = e.book_id
    join book_authors u on u.id = b.author_id
    left join media_items mi on mi.id = e.media_item_id
    left join library_files lf on lf.id = e.library_file_id
    where e.media_item_id is not null or e.file_path is not null or e.library_file_id is not null
      or e.id in (select row_id from library_switch_rows where table_name = 'book_editions')
    order by b.title, b.id, e.id`,
};

async function readSlots(db: Reader, module: MatchedModule): Promise<Slot[]> {
  const found = await rows<
    Omit<Slot, 'isOld' | 'oldPath'> & {
      hasItem: boolean;
      itemPath: string | null;
      filePath: string | null;
    }
  >(db, SLOTS[module]);
  return found.map(({ hasItem, itemPath, filePath, ...slot }) => {
    // A path that a scan has written is one of the media folders.
    const path = itemPath ?? (slot.hasLink ? null : filePath);
    return {
      ...slot,
      isOld: hasItem || (!slot.hasLink && filePath !== null),
      oldPath: path === null ? null : normalizePath(path),
    };
  });
}

/** By the title: what the switch leaves without a file. */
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
  const titles = new Map<string, LibrarySwitchTitle>();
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
      .slice(0, LIBRARY_SWITCH_TITLES_LIMIT),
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
    sql`select id, path from media_libraries where path is not null`,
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
    folders: serverFolders(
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
      // Jellyfin's folders are joined with "|" (#20).
      new Map(
        libraries.map(({ id, path }) => [
          id,
          path.split('|').map((one) => normalizePath(one).replace(/(?<=.)\/+$/, '')),
        ]),
      ),
    ).map((folder) => ({ moduleId: module, ...folder })),
  };
}

/** What became of the titles that the last switch took over, as it is now. */
export async function resultOf(
  db: MediarrDb,
  module: MatchedModule,
): Promise<Pick<LibrarySwitchModule, 'moduleId' | 'files' | 'matched' | 'missing' | 'waiting'>> {
  const slots = await readSlots(db, module);
  const [waiting] = await rows<{ files: number }>(
    db,
    sql`select count(*)::int as files from library_files
      where module = ${module} and gone_at is null and state = 'new'`,
  );
  const hasFile = ({ fileId, hasLink, oldPath }: Slot) =>
    fileId !== null || (!hasLink && oldPath !== null);
  const switched = slots.filter(({ wasSwitched }) => wasSwitched);
  return {
    moduleId: module,
    files: switched.length,
    matched: switched.filter(hasFile).length,
    missing: missingOf(module, slots, ({ wasSwitched }) => wasSwitched, hasFile),
    waiting: waiting?.files ?? 0,
  };
}

/** The old slots of the library that there is a row for. */
export const oldSlots = ({ slots }: ModulePlan): Slot[] =>
  slots.filter(({ isOld, id }) => isOld && !isPlaceholder(id));
