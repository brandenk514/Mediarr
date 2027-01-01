import { sql, type SQL, type SQLChunk } from 'drizzle-orm';
import type { MatchedModule } from '@mediarr/shared';
import type { Transaction } from '../management/remove.js';
import { oldSlots, type ModulePlan, type Slot } from './plan.js';

/**
 * The switch from the media server to the media folders, and back (issue
 * #646). Every row that it changes goes into `library_switch_rows` first, as it
 * was. Monitoring, profiles, requests and grabs are not touched at all. Only a
 * title without a file loses its added date, which would keep it on Home.
 */

interface Kind {
  /** The rows that have a file. */
  slots: string;
  titles: string;
  /** The column of a title in the tables of grabs and of what users did with it. */
  column: string;
  /** The id at the metadata provider: two different ones are two titles. */
  key: string;
  /** What a removed duplicate knows and the title that stays may not. */
  facts: string[];
  /** The same for a removed edition or track. */
  slotFacts: string[];
}

const FILE = ['library_file_id', 'file_path', 'quality'];

const KINDS: Record<MatchedModule, Kind> = {
  movies: {
    slots: 'movies',
    titles: 'movies',
    column: 'movie_id',
    key: 'tmdb_id',
    facts: [
      ...['tmdb_id', 'sort_title', 'overview', 'poster_url', 'backdrop_path', 'year'],
      ...['theatrical_release_date', 'digital_release_date', 'physical_release_date'],
      'collection_id',
    ],
    slotFacts: [],
  },
  tv: {
    slots: 'tv_episodes',
    titles: 'tv_series',
    column: 'series_id',
    key: 'tmdb_id',
    facts: [
      ...['tmdb_id', 'sort_title', 'overview', 'poster_url', 'backdrop_path'],
      ...['first_aired_at', 'network', 'status'],
    ],
    slotFacts: [],
  },
  music: {
    slots: 'music_tracks',
    titles: 'music_albums',
    column: 'album_id',
    key: 'release_group_id',
    facts: [
      ...['release_mbid', 'release_group_id', 'year'],
      ...['first_release_date', 'first_release_precision'],
    ],
    slotFacts: ['track_number', 'title', 'duration_ms', 'isrc'],
  },
  books: {
    slots: 'book_editions',
    titles: 'book_books',
    column: 'book_id',
    key: 'work_key',
    facts: ['work_key', 'year', 'publish_date', 'publish_precision'],
    slotFacts: [
      ...['edition_key', 'isbn_10', 'isbn_13', 'publish_date', 'publish_precision', 'format'],
    ],
  },
};

const PROGRESS = ['movie_id', 'episode_id', 'album_id', 'book_id'];

/** What is kept of a row that the switch changes, by its table. */
const CHANGED: Record<string, string[]> = {
  movies: ['media_item_id', 'added_at', ...FILE, ...KINDS.movies.facts],
  tv_series: KINDS.tv.facts,
  tv_episodes: ['media_item_id', 'added_at', ...FILE],
  music_artists: ['media_item_id'],
  music_albums: ['media_item_id', 'added_at', ...KINDS.music.facts],
  music_tracks: ['media_item_id', ...FILE, ...KINDS.music.slotFacts],
  book_books: KINDS.books.facts,
  book_editions: ['media_item_id', 'added_at', ...FILE, ...KINDS.books.slotFacts],
  library_files: ['state', 'reason', 'candidates', 'title_id'],
  title_progress: PROGRESS,
};

/**
 * The tables that the switch removes rows from, parents first, with the column
 * that names the parent.
 */
const REMOVED: [table: string, parent?: [table: string, column: string]][] = [
  ['movies'],
  ['movie_versions', ['movies', 'movie_id']],
  ['tv_series'],
  ['tv_seasons', ['tv_series', 'series_id']],
  ['tv_episodes', ['tv_seasons', 'season_id']],
  ['music_artists'],
  ['music_albums', ['music_artists', 'artist_id']],
  ['music_tracks', ['music_albums', 'album_id']],
  ['book_authors'],
  ['book_books', ['book_authors', 'author_id']],
  ['book_editions', ['book_books', 'book_id']],
];

const LINKED_TO_ITEMS = [
  ...['movies', 'tv_episodes', 'music_artists', 'music_albums', 'music_tracks', 'book_editions'],
];

const name = (identifier: string) => sql.identifier(identifier);
const list = (parts: SQLChunk[], between = sql`, `) => sql.join(parts, between);

/** Rows of our own as a table, however many: Postgres takes 65,535 parameters. */
const given = (rows: readonly object[], columns: SQL) =>
  sql`jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) as given(${columns})`;
const idsOf = (ids: Iterable<string>) => sql`any(${`{${[...ids].join(',')}}`}::uuid[])`;

/** Waits for what is writing to the library, and holds off the rest until the end. */
export async function lockLibrary(tx: Transaction): Promise<void> {
  await tx.execute(sql`set local lock_timeout = '10s'`);
  await tx.execute(
    sql`lock table ${list(
      [
        ...['media_items', 'library_files', 'library_switch_rows'],
        ...REMOVED.map(([table]) => table),
        ...['download_grabs', 'media_requests', 'title_progress', 'title_not_interested'],
      ].map(name),
    )} in share row exclusive mode`,
  );
}

const jsonOf = (columns: readonly string[]) =>
  sql`jsonb_build_object(${list(columns.map((column) => sql`${column}::text, t.${name(column)}`))})`;

/** Keeps the rows as they are, unless that has happened already. */
async function remember(tx: Transaction, table: string, where: SQL): Promise<void> {
  await tx.execute(sql`
    insert into library_switch_rows (table_name, row_id, before)
    select ${table}, t.id, ${jsonOf(CHANGED[table]!)} from ${name(table)} t where ${where}
    on conflict do nothing`);
}

/** The same for rows that are about to be removed: the whole row. */
async function rememberRemoved(tx: Transaction, table: string, where: SQL): Promise<void> {
  const id = table === 'movie_versions' ? sql`null` : sql`t.id`;
  await tx.execute(sql`
    insert into library_switch_rows (table_name, row_id, before)
    select ${table}, ${id}, to_jsonb(t) || '{"__removed": true}' from ${name(table)} t
    where ${where}`);
}

/** Those of the duplicates that nothing hangs on that the old title could not take over. */
async function removable(tx: Transaction, plan: ModulePlan): Promise<[string, string][]> {
  const { titles, column, key } = KINDS[plan.module];
  if (plan.duplicates.size === 0) return [];
  const pairs = [...plan.duplicates].map(([from, to]) => ({ from, to }));
  const hasProfile =
    plan.module === 'movies' || plan.module === 'tv'
      ? sql`f.quality_profile_id is not null`
      : sql`false`;
  // A user has one place in a title: theirs may be in the old one already, or
  // come from another duplicate of it, such as the second disc of an album.
  const episodes = progressPairs(plan);
  const isInTheWay =
    plan.module === 'tv'
      ? // Or the episode is not known to be one of the other series.
        sql`exists (
          select 1 from title_progress p
          join tv_episodes e on e.id = p.episode_id
          join tv_seasons n on n.id = e.season_id and n.series_id = f.id
          left join ${given(episodes, sql`"from" uuid, "to" uuid`)} on given."from" = e.id
          where given."to" is null or exists (
            select 1 from title_progress o where o.user_id = p.user_id and (
              o.episode_id = given."to" or o.episode_id in (
                select twin."from" from (select * from ${given(episodes, sql`"from" uuid, "to" uuid`)}) twin
                where twin."to" = given."to" and twin."from" < given."from"
              )
            )
          )
        )`
      : sql`exists (
          select 1 from title_progress p join title_progress o on o.user_id = p.user_id
          where p.${name(column)} = f.id and (
            o.${name(column)} = t.id or o.${name(column)} in (
              select twin."from" from (select * from ${given(pairs, sql`"from" uuid, "to" uuid`)}) twin
              where twin."to" = t.id and twin."from" < f.id
            )
          )
        )`;
  const found = await tx.execute<{ from: string; to: string }>(sql`
    select pairs."from", pairs."to"
    from (select * from ${given(pairs, sql`"from" uuid, "to" uuid`)}) pairs
    join ${name(titles)} f on f.id = pairs."from"
    join ${name(titles)} t on t.id = pairs."to"
    where not (f.${name(key)} is not null and t.${name(key)} is not null and f.${name(key)} <> t.${name(key)})
      and not ${hasProfile}
      and not exists (select 1 from download_grabs g where g.${name(column)} = f.id)
      and not exists (select 1 from title_not_interested i where i.${name(column)} = f.id)
      and not exists (
        select 1 from media_requests r where r.added_title_id = f.id or r.library_title_id = f.id
      )
      and not exists (select 1 from library_files c where c.title_id = f.id and c.choice is not null)
      and not ${isInTheWay}`);
  return [...found].map(({ from, to }) => [from, to]);
}

/** The episodes of a duplicate series, and those of the old one with the same files. */
function progressPairs({ slots, links, duplicates }: ModulePlan) {
  const old = new Map<string, Slot[]>();
  const copies = new Map<string, Slot[]>();
  for (const slot of slots) {
    const isCopy = duplicates.has(slot.titleId);
    const fileId = isCopy ? slot.fileId : links.get(slot.id)?.id;
    if (fileId == null) continue;
    const byFile = isCopy ? copies : old;
    byFile.set(fileId, [...(byFile.get(fileId) ?? []), slot]);
  }
  return [...copies].flatMap(([fileId, own]) => {
    const others = old.get(fileId) ?? [];
    return own.flatMap(({ id, position }) => {
      // A file can hold several episodes. Only when it is one on both sides, it
      // is the same one whatever its number.
      const same =
        others.find((other) => other.position === position) ??
        (own.length === 1 && others.length === 1 ? others[0] : undefined);
      return same === undefined ? [] : [{ from: id, to: same.id }];
    });
  });
}

/** Adds what the removed row knew to the one that stays, where that knows nothing. */
async function inherit(
  tx: Transaction,
  table: string,
  facts: readonly string[],
  pairs: readonly [from: string, to: string][],
): Promise<void> {
  if (facts.length === 0 || pairs.length === 0) return;
  await tx.execute(sql`
    update ${name(table)} t
    set ${list(facts.map((fact) => sql`${name(fact)} = coalesce(t.${name(fact)}, (s.old).${name(fact)})`))}
    from (
      select distinct on (given."to") given."to", jsonb_populate_record(null::${name(table)}, r.before) as old
      from ${given(
        pairs.map(([from, to]) => ({ from, to })),
        sql`"from" uuid, "to" uuid`,
      )}
      join library_switch_rows r on r.table_name = ${table} and r.row_id = given."from"
      order by given."to", given."from"
    ) s
    where t.id = s."to"`);
}

/** Removes the titles that a scan added for files of an old title. */
async function removeDuplicates(tx: Transaction, plan: ModulePlan): Promise<void> {
  const { titles, column, facts } = KINDS[plan.module];
  const pairs = await removable(tx, plan);
  if (pairs.length === 0) return;
  const from = idsOf(pairs.map(([id]) => id));
  const pairTable = given(
    pairs.map(([old, to]) => ({ from: old, to })),
    sql`"from" uuid, "to" uuid`,
  );

  // Its other files, such as a second version, are now the old title's.
  await remember(tx, 'library_files', sql`t.title_id = ${from}`);
  await tx.execute(sql`
    update library_files t set title_id = given."to" from ${pairTable} where t.title_id = given."from"`);

  // What users did with it. It would be deleted with the title.
  const episodes = progressPairs(plan);
  if (plan.module === 'tv') {
    if (episodes.length > 0) {
      const inSeries = sql`(select e.id from tv_episodes e
        join tv_seasons n on n.id = e.season_id where n.series_id = ${from})`;
      await remember(tx, 'title_progress', sql`t.episode_id in ${inSeries}`);
      await tx.execute(sql`
        update title_progress t set episode_id = given."to"
        from ${given(episodes, sql`"from" uuid, "to" uuid`)}
        where t.episode_id = given."from" and t.episode_id in ${inSeries}`);
    }
  } else {
    await remember(tx, 'title_progress', sql`t.${name(column)} = ${from}`);
    await tx.execute(sql`
      update title_progress t set ${name(column)} = given."to" from ${pairTable}
      where t.${name(column)} = given."from"`);
  }

  await rememberRemoved(tx, titles, sql`t.id = ${from}`);
  let creators: SQL | null = null;
  switch (plan.module) {
    case 'movies':
      await rememberRemoved(tx, 'movie_versions', sql`t.movie_id = ${from}`);
      await tx.execute(sql`
        insert into movie_versions (movie_id, library_file_id, quality)
        select given."to", v.library_file_id, v.quality
        from movie_versions v join ${pairTable} on v.movie_id = given."from"
        on conflict do nothing`);
      break;
    case 'tv':
      await rememberRemoved(tx, 'tv_seasons', sql`t.series_id = ${from}`);
      await rememberRemoved(
        tx,
        'tv_episodes',
        sql`t.season_id in (select id from tv_seasons where series_id = ${from})`,
      );
      break;
    case 'music':
      await rememberRemoved(tx, 'music_tracks', sql`t.album_id = ${from}`);
      creators = sql`select artist_id from music_albums where id = ${from}`;
      break;
    case 'books':
      await rememberRemoved(tx, 'book_editions', sql`t.book_id = ${from}`);
      creators = sql`select author_id from book_books where id = ${from}`;
  }
  const emptied =
    creators === null
      ? []
      : [...(await tx.execute<Record<string, string>>(creators))].flatMap(Object.values);
  await tx.execute(sql`delete from ${name(titles)} t where t.id = ${from}`);
  await inherit(tx, titles, facts, pairs);

  // An artist or author that was only there for those titles.
  if (emptied.length === 0) return;
  const [table, titleColumn] =
    plan.module === 'music' ? ['music_artists', 'artist_id'] : ['book_authors', 'author_id'];
  const isEmpty = sql`t.id = ${idsOf(emptied as string[])} and t.quality_profile_id is null
    ${plan.module === 'music' ? sql`and t.media_item_id is null` : sql``}
    and not exists (select 1 from ${name(titles)} o where o.${name(titleColumn!)} = t.id)
    and not exists (select 1 from media_requests r where r.added_creator_id = t.id)`;
  await rememberRemoved(tx, table!, isEmpty);
  await tx.execute(sql`delete from ${name(table!)} t where ${isEmpty}`);
}

async function applyModule(tx: Transaction, plan: ModulePlan): Promise<void> {
  const { slots, titles, facts, slotFacts } = KINDS[plan.module];
  const old = oldSlots(plan);
  const links = old.flatMap(({ id, titleId }) => {
    const file = plan.links.get(id);
    return file === undefined
      ? []
      : [{ id, titleId, fileId: file.id, path: `${file.root}/${file.path}` }];
  });
  const empty = old.filter(({ id, fileId, hasLink }) => fileId === null && !hasLink && !plan.links.has(id));
  await remember(tx, slots, sql`t.id = ${idsOf(old.map(({ id }) => id))}`);
  if (facts.length > 0) {
    await remember(tx, titles, sql`t.id = ${idsOf(new Set(plan.duplicates.values()))}`);
  }

  // What the media server knew of the quality stays: it is the same file.
  await tx.execute(sql`
    update ${name(slots)} t
    set library_file_id = given."fileId", file_path = given.path,
      quality = coalesce(t.quality, (
        select o.quality from ${name(slots)} o
        where o.library_file_id = given."fileId" and o.quality is not null limit 1
      ))
    from ${given(links, sql`id uuid, "titleId" uuid, "fileId" uuid, path text`)}
    where t.id = given.id`);
  await tx.execute(sql`
    update ${name(slots)} t set file_path = null, quality = null
      ${plan.module === 'music' ? sql`` : sql`, added_at = null`}
    where t.id = ${idsOf(empty.map(({ id }) => id))}`);
  if (plan.module === 'music') {
    // An album has the date of its tracks.
    const withFile = new Set(
      plan.slots.flatMap(({ id, titleId, hasLink }) =>
        hasLink || plan.links.has(id) ? [titleId] : [],
      ),
    );
    const emptied = plan.slots.flatMap(({ isOld, titleId }) =>
      isOld && !withFile.has(titleId) ? [titleId] : [],
    );
    const isEmptied = sql`t.id = ${idsOf(new Set(emptied))}`;
    await remember(tx, titles, isEmptied);
    await tx.execute(sql`update ${name(titles)} t set added_at = null where ${isEmptied}`);
  }

  if (plan.module === 'movies') {
    // The file has the movie's own place now.
    const isLinked = sql`exists (
      select 1 from ${given(links, sql`id uuid, "fileId" uuid`)}
      where given.id = t.movie_id and given."fileId" = t.library_file_id
    )`;
    await rememberRemoved(tx, 'movie_versions', isLinked);
    await tx.execute(sql`delete from movie_versions t where ${isLinked}`);
  }

  if (plan.sameTitle.size > 0) {
    const ids = idsOf(plan.sameTitle.keys());
    await rememberRemoved(tx, slots, sql`t.id = ${ids}`);
    await tx.execute(sql`delete from ${name(slots)} t where t.id = ${ids}`);
    await inherit(tx, slots, slotFacts, [...plan.sameTitle]);
  }
  await removeDuplicates(tx, plan);

  // The files are settled. One that a kept duplicate has as well stays its file.
  const isNew = sql`(t.title_id is null or not exists (
    select 1 from ${name(titles)} o where o.id = t.title_id
  ) or t.state <> 'identified')`;
  await remember(tx, 'library_files', sql`t.id = ${idsOf(links.map(({ fileId }) => fileId))} and ${isNew}`);
  await tx.execute(sql`
    update library_files t
    set state = 'identified', reason = null, candidates = null, title_id = given."titleId"
    from ${given(links, sql`"titleId" uuid, "fileId" uuid`)}
    where t.id = given."fileId" and ${isNew}`);
}

/** Carries out the plans. The library has to be locked, and the plans made after that. */
export async function applySwitch(tx: Transaction, plans: readonly ModulePlan[]): Promise<void> {
  await tx.execute(sql`delete from library_switch_rows`);
  for (const table of LINKED_TO_ITEMS) await remember(tx, table, sql`t.media_item_id is not null`);
  for (const plan of plans) await applyModule(tx, plan);
  for (const table of LINKED_TO_ITEMS) {
    await tx.execute(
      sql`update ${name(table)} set media_item_id = null where media_item_id is not null`,
    );
  }
  for (const [table, columns] of Object.entries(CHANGED)) {
    await tx.execute(sql`
      update library_switch_rows r set after = ${jsonOf(columns)} from ${name(table)} t
      where r.table_name = ${table} and r.row_id = t.id and not r.before ? '__removed'`);
  }
}

const exists = (table: string, id: SQL) =>
  sql`exists (select 1 from ${name(table)} x where x.id = ${id})`;

/**
 * Puts back what the switch changed, as far as nothing else has changed it
 * since: a better file that arrived meanwhile stays, and so does every choice
 * of a person.
 */
export async function revertSwitch(tx: Transaction): Promise<void> {
  // A link to a file or collection that is gone by now cannot come back.
  for (const [column, table] of [
    ['library_file_id', 'library_files'],
    ['collection_id', 'movie_collections'],
  ] as const) {
    await tx.execute(sql`
      update library_switch_rows r set before = r.before || jsonb_build_object(${column}::text, null)
      where r.table_name <> 'movie_versions' and r.before->>${column} is not null
        and not ${exists(table, sql`(r.before->>${column})::uuid`)}`);
  }

  const changedRows = (table: string) => sql`(
    select row_id, jsonb_populate_record(null::${name(table)}, before) as b,
      jsonb_populate_record(null::${name(table)}, after) as a
    from library_switch_rows where table_name = ${table} and after is not null
  ) s`;
  const old = (column: string) => sql`(s.b).${name(column)}`;
  const own = (column: string) => sql`(s.a).${name(column)}`;
  const isUnchanged = (column: string) =>
    sql`t.${name(column)} is not distinct from ${own(column)}`;

  for (const [table, columns] of Object.entries(CHANGED)) {
    if (table === 'title_progress') continue;
    const hasSameFile = sql`(
      ${isUnchanged('library_file_id')} and (t.library_file_id is not null or t.file_path is null)
      and (${list(FILE.map(old))}) is distinct from (${list(FILE.map(own))})
    )`;
    const values = columns.map((column) => {
      const isRestored =
        column === 'media_item_id'
          ? sql`t.media_item_id is null and ${exists('media_items', old(column))}`
          : columns.includes('library_file_id') && FILE.includes(column)
            ? hasSameFile
            : isUnchanged(column);
      return sql`${name(column)} = case when ${isRestored} then ${old(column)} else t.${name(column)} end`;
    });
    await tx.execute(sql`
      update ${name(table)} t set ${list(values)} from ${changedRows(table)} where t.id = s.row_id`);
  }

  // The versions that went to another movie, before they come back to theirs.
  await tx.execute(sql`
    delete from movie_versions v using library_switch_rows r
    where r.table_name = 'movie_versions' and v.library_file_id = (r.before->>'library_file_id')::uuid`);
  for (const [table, parent] of REMOVED) {
    await tx.execute(sql`
      insert into ${name(table)}
      select s.* from library_switch_rows r, jsonb_populate_record(null::${name(table)}, r.before) s
      where r.table_name = ${table} and r.before ? '__removed'
        and ${parent === undefined ? sql`true` : exists(parent[0], sql`s.${name(parent[1])}`)}
        and ${table === 'movie_versions' ? exists('library_files', sql`s.library_file_id`) : sql`true`}
      on conflict do nothing`);
  }

  const [movie, episode, album, book] = PROGRESS;
  const isThere = (column: string, table: string) =>
    sql`(${old(column)} is null or ${exists(table, old(column))})`;
  await tx.execute(sql`
    update title_progress t
    set ${list(PROGRESS.map((column) => sql`${name(column)} = ${old(column)}`))}
    from ${changedRows('title_progress')}
    where t.id = s.row_id and ${list(PROGRESS.map(isUnchanged), sql` and `)}
      and ${isThere(movie!, 'movies')} and ${isThere(episode!, 'tv_episodes')}
      and ${isThere(album!, 'music_albums')} and ${isThere(book!, 'book_books')}`);
  await tx.execute(sql`delete from library_switch_rows`);
}
