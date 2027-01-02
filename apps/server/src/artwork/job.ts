import { posix } from 'node:path';
import { AUDIO_EXTENSIONS, extensionOf } from '@mediarr/module-audiobooks';
import { parseBookFormat, parseOpfCover } from '@mediarr/module-books';
import type { ArtworkType } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import {
  MediaFileError,
  type MediaFileAccess,
  type MediaFileErrorCode,
  type OpenMediaFile,
} from '../media-files/access.js';
import { openEpub } from '../media-files/epub.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { isInCache, type ArtworkCache, type PictureRef } from './cache.js';
import { FolderOwners, pictureFolders, picturesAmong } from './folders.js';
import {
  fromMusicFile,
  fromPictureFile,
  MAX_PICTURE_BYTES,
  versionOf,
  type Pictures,
} from './pictures.js';
import {
  CoverProviderError,
  isSameTitle,
  type CoverProvider,
  type CoverRequest,
} from './provider.js';
import type { ArtworkRow, ArtworkStore, ArtworkTitle } from './store.js';

/** A `cover.jpg` that somebody adds changes no file that the scans know. */
const LOOK_AGAIN_MS = 20 * 60 * 60 * 1000;
/** For titles that the provider had no cover of. */
const ASK_AGAIN_MS = 30 * 24 * 60 * 60 * 1000;
/** The provider is down, and is left alone until the next run. */
const MAX_FAILURES = 3;
/** One track without a cover may be a stray; several are not. */
const MAX_FILES = 3;

/** These say nothing about the file, so the title keeps what it has until the next run. */
const NOT_NOW: ReadonlySet<MediaFileErrorCode> = new Set([
  'folder_unresponsive',
  'folder_busy',
  'file_io_error',
]);
/** These are about the whole root folder, not about one file in it. */
const OFFLINE: ReadonlySet<MediaFileErrorCode> = new Set(['folder_unresponsive', 'folder_busy']);

export interface ArtworkSummary {
  /** Pictures that are new or others than before. */
  found: number;
  /** Titles whose folder or files could not be read. */
  skipped: number;
  /** Files of the cache that nothing needs any more. */
  removed: number;
}

export interface ArtworkJobDeps {
  store: Omit<ArtworkStore, 'version'>;
  cache: ArtworkCache;
  access: Pick<MediaFileAccess, 'open' | 'filesIn'>;
  provider: CoverProvider;
  logger: Pick<Logger, 'info' | 'warn'>;
  signal: AbortSignal;
  /**
   * Whether another run is asked for. Covers in new files are found in no time,
   * so they do not wait for hours of questions to the providers.
   */
  isNextWaiting?: () => boolean;
  now?: () => Date;
}

type OpenFile = <T>(task: (file: OpenMediaFile) => Promise<T>) => Promise<T>;

interface Found {
  source: NonNullable<ArtworkRow['source']>;
  sourceKey: string;
  pictures: Pictures;
}

/**
 * Finds the pictures that Mediarr keeps (issue #644): first everything in the
 * media folders, then what is left at the providers, slowly. The table says
 * what was looked at, so that a run that is cut off goes on where it was, and
 * an emptied cache is filled again.
 */
export async function runArtwork({
  store,
  cache,
  access,
  provider,
  logger,
  signal,
  isNextWaiting = () => false,
  now = () => new Date(),
}: ArtworkJobDeps): Promise<ArtworkSummary> {
  const summary: ArtworkSummary = { found: 0, skipped: 0, removed: 0 };
  try {
    await cache.prepare();
  } catch (error) {
    logger.warn({ err: error }, 'The folder for covers cannot be written to: see ARTWORK_DIR');
    return summary;
  }

  const titles = await store.titles();
  const cached = await cache.files();
  const keyOf = ({ kind, titleId, type }: Pick<ArtworkRow, 'kind' | 'titleId' | 'type'>) =>
    `${kind}:${titleId}:${type}`;
  const rows = new Map((await store.rows()).map((row) => [keyOf(row), row]));
  const owners = { file: new FolderOwners(), artist: new FolderOwners() };
  for (const { kind, id, folders } of titles) {
    for (const folder of folders) (kind === 'artist' ? owners.artist : owners.file).add(id, folder);
  }
  /** Root folders that did not answer in this run. */
  const offline = new Set<string>();
  /** Those with a folder that could be listed: not a disk that is unmounted. */
  const answering = new Set<string>();
  /** Titles that could not be looked at in this run. */
  const unseen = new Set<ArtworkTitle>();

  async function save(row: ArtworkRow, found?: Found): Promise<void> {
    if (found !== undefined) {
      const { source, sourceKey, pictures } = found;
      const version = versionOf(pictures);
      await cache.write({ ...row, version }, pictures);
      if (version !== row.version) summary.found += 1;
      row = { ...row, source, sourceKey, version };
    }
    // A row the run read at its start is updated, never re-inserted, and a
    // row it did not read is written through the guarded upsert: one removed
    // while the run worked stays removed, and one a person set by hand
    // meanwhile stays manual — the store's write says both, in its statement,
    // against the row the run read (#826 review).
    const known = rows.get(keyOf(row));
    if (known !== undefined) await store.update(row, known);
    else await store.save(row);
    rows.set(keyOf(row), row);
  }

  const newRow = ({ kind, id }: ArtworkTitle, type: ArtworkType): ArtworkRow => ({
    ...{ kind, titleId: id, type, checkedAt: now() },
    ...{ source: null, sourceKey: null, version: null },
    ...{ filesKey: null, providerKey: null, providerCheckedAt: null, providerFailedAt: null },
  });

  async function opened<T>(path: string, task: (file: OpenMediaFile) => Promise<T>): Promise<T> {
    const file = await access.open(path);
    try {
      return await task(file);
    } finally {
      // Not waited for: on a drive that went offline it takes until the drive is back.
      void file.close().catch(() => undefined);
    }
  }

  /** Looks in the title's folders and files. `kept`: it has the best of them already. */
  async function findInFiles(
    title: ArtworkTitle,
    row: ArtworkRow,
    hasNewFiles: boolean,
  ): Promise<Found | 'kept' | null> {
    const { kind } = title;
    // A picture a person set by hand is never replaced by a scan (#410):
    // the title keeps it until the cover is removed, or the cache loses it.
    if (row.source === 'manual') return 'kept';
    /** Skips a file that is damaged, not readable or gone. */
    async function attempt<T>(path: string, task: (open: OpenFile) => Promise<T>) {
      signal.throwIfAborted();
      try {
        return await task((read) => opened(path, read));
      } catch (error) {
        if (error instanceof MediaFileError && !NOT_NOW.has(error.code)) return null;
        throw error;
      }
    }

    const places = pictureFolders(
      title,
      row.type,
      title.folders,
      kind === 'artist' ? owners.artist : owners.file,
    );
    for (const { rootPath, folder, names } of places) {
      const path = posix.join(rootPath, folder);
      const files = await access.filesIn(path);
      // The root folder itself is there without its disk as well, but empty.
      if (folder !== '' || files.length > 0) answering.add(rootPath);
      for (const name of picturesAmong(files, names)) {
        const found = await attempt(posix.join(path, name), async (open) => {
          const sourceKey = await open((file) =>
            Promise.resolve(
              `${posix.join(folder, name)}:${file.size}:${file.modifiedAt.getTime()}`,
            ),
          );
          if (row.version !== null && row.source === 'folder' && row.sourceKey === sourceKey) {
            return 'kept' as const;
          }
          const pictures = await fromPictureFile(open, row.type, signal);
          return pictures && { source: 'folder' as const, sourceKey, pictures };
        });
        if (found !== null) return found;
      }
    }

    if (kind !== 'album' && kind !== 'book' && kind !== 'audiobook') return null;
    const isKept = row.version !== null && row.source === 'file';
    if (!hasNewFiles && row.source !== 'folder') return isKept ? 'kept' : null;
    const files = title.folders
      .flatMap(({ rootPath, files: paths }) => paths.map((path) => ({ rootPath, path })))
      .filter(({ path }) => {
        if (kind === 'album') return true;
        if (kind === 'book') return parseBookFormat(path) === 'epub';
        // An audiobook's embedded cover rides in its audio files (#410),
        // not in its ebook edition or its sidecars.
        return AUDIO_EXTENSIONS.has(extensionOf(path));
      })
      .slice(0, MAX_FILES);
    for (const { rootPath, path } of files) {
      const pictures = await attempt(posix.join(rootPath, path), (open) =>
        kind === 'book' ? open(fromEpub) : fromMusicFile(open, row.type, signal),
      );
      if (pictures !== null) return { source: 'file', sourceKey: path, pictures };
    }
    return null;
  }

  async function fromEpub(file: OpenMediaFile): Promise<Pictures | null> {
    const epub = await openEpub(file);
    const link = epub && parseOpfCover(epub.opfText);
    if (!epub || !link) return null;
    let name: string;
    try {
      name = decodeURIComponent(link);
    } catch {
      name = link;
    }
    const bytes = await epub.read(posix.join(posix.dirname(epub.opfPath), name), MAX_PICTURE_BYTES);
    return bytes && cache.asFile(bytes, (open) => fromPictureFile(open, 'cover', signal));
  }

  /** Takes note that a picture is gone from the cache or from the disk. */
  const without = (row: ArtworkRow): ArtworkRow => ({
    ...row,
    ...{ source: null, sourceKey: null, version: null },
  });

  async function lookInFolders(title: ArtworkTitle, type: ArtworkType): Promise<void> {
    const known = rows.get(keyOf({ ...title, titleId: title.id, type }));
    let row = known ?? newRow(title, type);
    const isLost = row.version !== null && !isInCache(cached, row as PictureRef);
    if (isLost) row = { ...without(row), filesKey: null, providerCheckedAt: null };
    if (title.filesKey === null) {
      // Its files are gone or were never there: what it has stays.
      if (isLost) await save(row);
      return;
    }
    const hasNewFiles = row.filesKey !== title.filesKey;
    if (!hasNewFiles && now().getTime() - row.checkedAt.getTime() < LOOK_AGAIN_MS) return;
    /** The title keeps what it has, unless that is lost. */
    async function skip(): Promise<void> {
      summary.skipped += 1;
      unseen.add(title);
      if (isLost) await save(row);
    }
    if (title.folders.some(({ rootPath }) => offline.has(rootPath))) return skip();
    let found: Awaited<ReturnType<typeof findInFiles>>;
    try {
      found = await findInFiles(title, row, hasNewFiles);
    } catch (error) {
      if (!(error instanceof MediaFileError)) throw error;
      // Also when a folder is not there: the disk may be unmounted.
      if (OFFLINE.has(error.code)) for (const { rootPath } of title.folders) offline.add(rootPath);
      return skip();
    }
    const looked = { ...row, filesKey: title.filesKey, checkedAt: now() };
    if (found === 'kept') await save(looked);
    else if (found !== null) {
      // The provider's picture makes room, and is asked for again if this one goes.
      if (row.source === 'provider') looked.providerCheckedAt = null;
      await save(looked, found);
    } else await save(row.source === 'provider' ? looked : without(looked));
  }

  const coverRowOf = ({ kind, id }: ArtworkTitle) =>
    rows.get(keyOf({ kind, titleId: id, type: 'cover' }));

  /** Its disk is away, and may have a cover. Otherwise only this title cannot be read. */
  const mayComeBack = (title: ArtworkTitle) =>
    unseen.has(title) &&
    title.folders.some(({ rootPath }) => offline.has(rootPath) || !answering.has(rootPath));

  /**
   * Those that got no answer come last, the longest ago first: a few that never
   * get one must not look like a provider that is down to all the others.
   */
  function inTurn(): ArtworkTitle[] {
    const failedAt = (title: ArtworkTitle) => coverRowOf(title)?.providerFailedAt?.getTime() ?? 0;
    return titles.toSorted((a, b) => failedAt(a) - failedAt(b));
  }

  async function askProviders(): Promise<void> {
    const failures = new Map<string, number>();
    for (const title of inTurn()) {
      const { request } = title;
      if (request === null || (failures.get(request.from) ?? 0) >= MAX_FAILURES) continue;
      if (mayComeBack(title)) continue;
      const row = coverRowOf(title);
      // A picture from the folder, from a file, or set by hand (#410) is the
      // title's cover; the provider is not asked over it.
      if (row?.source === 'folder' || row?.source === 'file' || row?.source === 'manual') continue;
      const providerKey = JSON.stringify(request);
      if (row?.providerKey === providerKey && row.providerCheckedAt !== null) {
        if (row.version !== null) continue;
        if (now().getTime() - row.providerCheckedAt.getTime() < ASK_AGAIN_MS) continue;
      }
      if (isNextWaiting()) return;
      signal.throwIfAborted();
      try {
        const bytes = await provider.cover(request, signal);
        const pictures =
          bytes && (await cache.asFile(bytes, (open) => fromPictureFile(open, 'cover', signal)));
        const answered = { providerKey, providerCheckedAt: now(), providerFailedAt: null };
        const before = row ?? newRow(title, 'cover');
        if (pictures) {
          const found = { source: 'provider' as const, sourceKey: request.from, pictures };
          await save({ ...without(before), ...answered }, found);
        } else {
          // What it gave for the same title before is better than nothing.
          const isKept =
            before.version !== null &&
            before.providerKey !== null &&
            isSameTitle(JSON.parse(before.providerKey) as CoverRequest, request);
          await save({ ...(isKept ? before : without(before)), ...answered });
        }
        failures.delete(request.from);
      } catch (error) {
        const isDrawing = error instanceof MediaFileError;
        if (!isDrawing && !(error instanceof CoverProviderError)) throw error;
        await save({ ...(row ?? newRow(title, 'cover')), providerFailedAt: now() });
        // The provider did answer.
        if (isDrawing) continue;
        const count = (failures.get(request.from) ?? 0) + 1;
        failures.set(request.from, count);
        if (count === MAX_FAILURES) {
          logger.warn(
            { provider: request.from, code: error.code },
            'The provider of covers does not answer; the next run asks it again',
          );
        }
      }
    }
  }

  async function tidyUp(): Promise<void> {
    const wanted = new Set(
      titles.flatMap(({ kind, id, types }) =>
        types.map((type) => keyOf({ kind, titleId: id, type })),
      ),
    );
    const left = await store.rows();
    await store.remove(left.filter((row) => !wanted.has(keyOf(row))));
    summary.removed = await cache.keepOnly(
      left.filter((row): row is ArtworkRow & { version: string } => {
        return row.version !== null && wanted.has(keyOf(row));
      }),
    );
  }

  try {
    for (const title of titles) {
      for (const type of title.types) {
        signal.throwIfAborted();
        await lookInFolders(title, type);
      }
    }
    await askProviders();
    await tidyUp();
    logger.info(summary, 'Finding covers completed');
  } catch (error) {
    if (signal.aborted) logger.info(summary, 'Finding covers interrupted by the shutdown');
    else if (error instanceof ToolMissingError) {
      logger.warn({ code: error.code }, 'Covers cannot be made: ffmpeg is not installed');
    } else throw error;
  }
  return summary;
}
