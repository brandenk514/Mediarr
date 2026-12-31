import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { schema, type MediarrDb } from '@mediarr/db';
import type { MusicFileTags } from '@mediarr/module-music';
import {
  MATCHED_MODULE,
  type MatchedModule,
  type MatchFilesRequest,
  type MatchFilesResponse,
} from '@mediarr/shared';
import { CodedError } from '../lib/coded-error.js';
import { isAnyOf } from '../lib/is-any-of.js';
import { createKeyedQueue } from '../lib/keyed-queue.js';
import { parseCandidates, parseChoice, type StoredChoice } from '../library-identify/choice.js';
import type { Transaction } from '../management/remove.js';
import type { AddRequestService } from '../mcp/add-request.js';
import { LIBRARY, removeAddedCreator } from '../requests/store.js';
import { fromProvider } from '../titles/lookup.js';
import {
  linkFiles,
  lockTitle,
  monitorAdded,
  startMonitoring,
  stopMonitoringEmptied,
  titlesOfFiles,
  unlinkFiles,
  type LinkDeps,
  type LinkOutcome,
} from './links.js';
import { parseReason } from './store.js';

const { libraryFiles, rootFolders, downloadGrabs } = schema;

export interface FileMatcherDeps {
  db: MediarrDb;
  /** Adds the title when the library does not have it. */
  addRequest: Pick<
    AddRequestService,
    'addMovie' | 'addSeries' | 'addRequestedAlbum' | 'addRequestedBook'
  >;
  tv: LinkDeps['tv'];
  /**
   * The tags of a music file, which say what track it is; null when there are
   * none to be had. Throws while the file cannot be read.
   */
  readTags(fileId: string): Promise<MusicFileTags | null>;
  /** Looks at the files that are left: a second version may take a place that is free now. */
  startIdentify(): Promise<void>;
  now?: () => Date;
}

export interface FileMatcher {
  /** Gives files the title that a person chose, instead of the one they have. */
  match(request: MatchFilesRequest): Promise<MatchFilesResponse>;
  /** Puts the files back to what they were before the last match. */
  undo(fileIds: readonly string[]): Promise<void>;
}

/** The title of a match, and what of it this match added to the library. */
interface Target {
  id: string;
  addedTitleId: string | null;
  addedCreatorId: string | null;
}

/** A failed add, as an answer. */
const REFUSALS = {
  provider_not_configured: 503,
  not_found: 404,
  title_conflict: 409,
  creator_not_monitored: 409,
  unusable_title: 409,
} as const;

const NOTHING = {
  ...{ reason: null, candidates: null, titleId: null, choice: null },
} as const;

/** The files with the locks that hold off identification and other matches. */
async function lockFiles(tx: Transaction, ids: readonly string[]) {
  const rows = await tx
    .select({ file: libraryFiles, rootPath: rootFolders.path })
    .from(libraryFiles)
    .innerJoin(rootFolders, eq(rootFolders.id, libraryFiles.rootFolderId))
    .where(
      and(isAnyOf(libraryFiles.id, ids), isNull(libraryFiles.goneAt), inArray(libraryFiles.state, ['identified', 'unidentified'])),
    )
    .orderBy(asc(libraryFiles.rootFolderId), asc(libraryFiles.path))
    .for('update', { of: libraryFiles });
  return rows.map(({ file, rootPath }) => ({ ...file, rootPath, choice: parseChoice(file.choice) }));
}

type LockedFile = Awaited<ReturnType<typeof lockFiles>>[number];

export function createFileMatcher(deps: FileMatcherDeps): FileMatcher {
  const { db, addRequest } = deps;
  const linkDeps: LinkDeps = { tv: deps.tv, now: deps.now ?? (() => new Date()) };
  // One after the other: two matches of the same files would undo each other.
  const inTurn = createKeyedQueue();
  const alone = <T>(work: () => Promise<T>) => inTurn('match', work);

  async function resolveTitle(module: MatchedModule, title: MatchFilesRequest['title']): Promise<Target> {
    if ('titleId' in title) {
      return { id: title.titleId, addedTitleId: null, addedCreatorId: null };
    }
    const { providerId, year } = title;
    const [newId, newCreatorId] = [randomUUID(), randomUUID()];
    const isVideo = module === 'movies' || module === 'tv';
    if (isVideo && !/^\d{1,9}$/.test(providerId)) throw new CodedError(400, 'invalid_request');
    const added = await fromProvider(async () => {
      const video = { tmdbId: Number(providerId), newId, hasFiles: true };
      const work = { providerId, newId, newCreatorId, hasFiles: true };
      switch (module) {
        case 'movies': {
          const movie = await addRequest.addMovie(video);
          return movie.status === 'tracked' ? { ...movie, id: movie.detail.id, creatorId: null } : movie;
        }
        case 'tv': {
          const series = await addRequest.addSeries(video);
          return series.status === 'tracked'
            ? { ...series, id: series.detail.series.id, creatorId: null }
            : series;
        }
        case 'music':
          return addRequest.addRequestedAlbum(work);
        case 'books':
          return addRequest.addRequestedBook({ ...work, year });
      }
    });
    if (added.status !== 'tracked') {
      const code = added.status === 'not_found' ? 'title_not_found' : added.status;
      throw new CodedError(REFUSALS[added.status], code);
    }
    return {
      id: added.id,
      addedTitleId: added.id === newId ? newId : null,
      addedCreatorId: added.creatorId === newCreatorId ? newCreatorId : null,
    };
  }

  /** Removes a title that a match added, unless something else has come to need it. */
  async function removeAdded(
    tx: Transaction,
    module: MatchedModule,
    { addedTitleId: id, addedCreatorId }: Pick<StoredChoice, 'addedTitleId' | 'addedCreatorId'>,
  ): Promise<void> {
    if (id === null) return;
    const { grabs, remove } = LIBRARY[module];
    if ((await lockTitle(tx, module, id)) !== null) {
      const [file] = await tx
        .select({ id: libraryFiles.id })
        .from(libraryFiles)
        .where(and(eq(libraryFiles.titleId, id), ne(libraryFiles.state, 'new')))
        .limit(1);
      const [grab] = await tx
        .select({ id: downloadGrabs.id })
        .from(downloadGrabs)
        .where(eq(grabs, id))
        .limit(1);
      if (file !== undefined || grab !== undefined) return;
      if ((await remove(tx, id)) !== 'removed') return;
    }
    await removeAddedCreator(tx, { module, addedCreatorId });
  }

  const readTags = async (module: MatchedModule, files: readonly { id: string }[]) => {
    const tags = new Map<string, MusicFileTags | null>();
    if (module !== 'music') return tags;
    for (const { id } of files) tags.set(id, await deps.readTags(id));
    return tags;
  };

  /** Moves the files to a title. All of them were unlinked before. */
  async function link(
    tx: Transaction,
    module: MatchedModule,
    titleId: string,
    files: readonly { file: LockedFile; episode: StoredChoice['episode'] }[],
    tags: ReadonlyMap<string, MusicFileTags | null>,
    choiceOf: (file: LockedFile) => Omit<StoredChoice, 'episode'>,
  ): Promise<Map<string, LinkOutcome>> {
    const outcomes = await linkFiles(
      tx,
      module,
      titleId,
      files.map(({ file, episode }) => ({ ...file, episode, tags: tags.get(file.id) ?? null })),
      linkDeps,
    );
    for (const { file, episode } of files) {
      const outcome = outcomes.get(file.id)!;
      const choice: StoredChoice = { episode, ...choiceOf(file) };
      await tx
        .update(libraryFiles)
        .set({
          state: outcome.state,
          reason: outcome.state === 'identified' ? null : outcome.reason,
          candidates: outcome.state === 'identified' ? null : outcome.candidates,
          ...{ titleId, choice },
        })
        .where(eq(libraryFiles.id, file.id));
    }
    return outcomes;
  }

  async function matchTo(
    target: Target,
    { module, fileIds, episode }: MatchFilesRequest,
    tags: ReadonlyMap<string, MusicFileTags | null>,
  ): Promise<MatchFilesResponse> {
    return db.transaction(async (tx) => {
      const locked = (await lockFiles(tx, fileIds)).filter(
        (file) => file.module === module && file.reason !== 'name_not_utf8',
      );
      const title = await lockTitle(tx, module, target.id);
      if (title === null) throw new CodedError(404, 'title_not_found');
      const titles = await titlesOfFiles(tx, module, locked);
      const files = locked.filter(
        (file) =>
          file.state !== 'identified' || episode !== null || titles.get(file.id) !== target.id,
      );
      if (files.length === 0) throw new CodedError(409, 'nothing_to_match');
      const ids = files.map(({ id }) => id);
      await unlinkFiles(tx, module, ids);
      // Not theirs any more, while it is decided whether a title has files left.
      await tx.update(libraryFiles).set({ titleId: null }).where(isAnyOf(libraryFiles.id, ids));
      const left = new Set([...titles.values()].filter((id) => id !== target.id));
      const stopped = await stopMonitoringEmptied(tx, module, [...left]);
      const stoppedIds = new Set(stopped.map(({ id }) => id));
      const outcomes = await link(
        tx,
        module,
        target.id,
        files.map((file) => ({ file, episode })),
        tags,
        (file) => {
          const titleId = titles.get(file.id) ?? null;
          return {
            before: {
              state: file.state === 'identified' ? 'identified' : 'unidentified',
              reason: parseReason(file.reason),
              candidates: parseCandidates(file.candidates),
              titleId,
              episode: file.choice?.episode ?? null,
            },
            addedTitleId: target.addedTitleId,
            addedCreatorId: target.addedCreatorId,
            stoppedMonitoring: titleId !== null && stoppedIds.has(titleId),
          };
        },
      );
      if (target.addedTitleId !== null) await monitorAdded(tx, module, target.addedTitleId);
      return {
        ...{ titleId: target.id, title, fileIds: ids },
        withoutEpisode: [...outcomes.values()].filter(({ state }) => state === 'unidentified').length,
        stoppedMonitoring: stopped.map((one) => one.title),
      };
    });
  }

  return {
    match: (request) =>
      alone(async () => {
        const [file] = await db
          .select({ id: libraryFiles.id })
          .from(libraryFiles)
          .where(and(isAnyOf(libraryFiles.id, request.fileIds), eq(libraryFiles.module, request.module)))
          .limit(1);
        // Both before a title is added for nothing.
        if (file === undefined) throw new CodedError(404, 'files_not_found');
        const tags = await readTags(request.module, request.fileIds.map((id) => ({ id })));
        const target = await resolveTitle(request.module, request.title);
        try {
          const answer = await matchTo(target, request, tags);
          await deps.startIdentify();
          return answer;
        } catch (error) {
          await db.transaction((tx) => removeAdded(tx, request.module, target));
          throw error;
        }
      }),

    undo: (fileIds) =>
      alone(async () => {
        const kept = await db
          .select({
            id: libraryFiles.id,
            module: libraryFiles.module,
            choice: libraryFiles.choice,
          })
          .from(libraryFiles)
          .where(and(isAnyOf(libraryFiles.id, fileIds), or(eq(libraryFiles.state, 'identified'), eq(libraryFiles.state, 'unidentified'))));
        // Nothing either when their folder has become one whose files get no title.
        const module = MATCHED_MODULE.safeParse(kept[0]?.module).data;
        if (module === undefined) throw new CodedError(409, 'nothing_to_undo');
        // The others are not linked again, so nobody needs to know their track.
        const tags = await readTags(
          module,
          kept.filter(({ choice }) => parseChoice(choice)?.before?.state === 'identified'),
        );
        await db.transaction(async (tx) => {
          const files = (await lockFiles(tx, fileIds)).flatMap((file) => {
            const { choice } = file;
            return file.module === module && choice?.before
              ? [{ file, choice, before: choice.before }]
              : [];
          });
          if (files.length === 0) throw new CodedError(409, 'nothing_to_undo');
          const ids = files.map(({ file }) => file.id);
          await unlinkFiles(tx, module, ids);
          await tx.update(libraryFiles).set({ state: 'new', ...NOTHING }).where(isAnyOf(libraryFiles.id, ids));

          const byTitle = new Map<string, typeof files>();
          for (const one of files) {
            const { state, reason, candidates, titleId, episode } = one.before;
            if (state === 'identified' && titleId !== null) {
              byTitle.set(titleId, [...(byTitle.get(titleId) ?? []), one]);
            } else if (state === 'unidentified') {
              const choice: StoredChoice | null =
                titleId === null ? null : { ...withoutUndo(), episode };
              await tx
                .update(libraryFiles)
                .set({ state, reason, candidates, titleId, choice })
                .where(eq(libraryFiles.id, one.file.id));
            }
          }
          for (const [titleId, group] of byTitle) {
            // Gone from the library since: identification decides anew.
            if ((await lockTitle(tx, module, titleId)) === null) continue;
            await link(
              tx,
              module,
              titleId,
              group.map(({ file, before }) => ({ file, episode: before.episode })),
              tags,
              withoutUndo,
            );
          }
          const resumed = files.filter(({ choice }) => choice.stoppedMonitoring);
          await startMonitoring(tx, module, [
            ...new Set(resumed.map(({ before }) => before.titleId).filter((id) => id !== null)),
          ]);
          const added = new Map(files.map(({ choice }) => [choice.addedTitleId, choice]));
          for (const choice of added.values()) await removeAdded(tx, module, choice);
        });
        await deps.startIdentify();
      }),
  };
}

/** The choice of a file that a person put back to a title. */
const withoutUndo = (): Omit<StoredChoice, 'episode'> => ({
  ...{ before: null, addedTitleId: null, addedCreatorId: null, stoppedMonitoring: false },
});
