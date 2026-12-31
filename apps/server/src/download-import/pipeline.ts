import { createHash } from 'node:crypto';
import type {
  DownloadImportMode,
  DownloadImportSettings,
  RemotePathMapping,
  RootFolderModule,
  TorrentDto,
} from '@mediarr/shared';
import {
  discFolderNumber,
  indexLooseTrackNumbers,
  musicFolderKey,
} from '@mediarr/module-music';
import {
  linkPlacedFiles,
  type PlacedFileLinkInput,
  type PlacementLinkDeps,
} from './placement-link.js';
import type { DownloadClientFile } from '../download-clients/clients.js';
import type { DownloadClientService } from '../download-clients/service.js';
import type { DownloadGrabRow, DownloadGrabStore } from '../grabs/store.js';
import { isSample } from '../library-scan/skip-rules.js';
import { isMediaFile } from '../media-files/media-types.js';
import type { RootFolderMonitor } from '../root-folders/monitor.js';
import type { RootFolderRow, RootFolderStore } from '../root-folders/store.js';
import type { Logger } from '../lib/logger.js';
import {
  isSingleAlbum,
  isSingleBook,
  isSingleMovie,
  type BookGrabScope,
  type MusicGrabScope,
} from './attribution.js';
import { classifyCategory } from './categories.js';
import { besideOtherVersion, effectiveFormat, joinPath, planTarget } from './layout.js';
import { isRetryDue, selectExpiredSentGrabs, type SentGrab, type TrackedImport } from './failures.js';
import { errnoCode, type FsOps } from './fsops.js';
import type { ImportLock } from './lock.js';
import { resolveClientPath } from './path-mapping.js';
import { resolveTorrentId } from './sent-grabs.js';
import type { DownloadImportSettingsStore } from './settings.js';
import type { DownloadImportRow, DownloadImportStore } from './store.js';

/**
 * The download→library import pipeline (#32): detects completed torrents
 * across the configured download clients, attributes their media files
 * with the modules' filename parsers, and places them into the module's
 * root folder under the entity-folder layout — hardlinking by default so
 * seeding continues (the mode is a setting), copying where the library is
 * on another filesystem. Every processed torrent gets a tracking row;
 * failures carry static reasons and are reported, never silently dropped,
 * and the fixable ones are attempted again (see failures.ts). On ≥1 placed
 * file the sweep enqueues a module.sync job so the library catches up as
 * soon as the media server has scanned.
 *
 * Grab attribution (#29): a torrent the grab pipeline pushed carries its
 * grab record — the record's root-folder override steers placement when
 * it still applies, and the sweep stamps the record with its verdict so
 * the wanted-episode sweep's dedupe reflects reality.
 *
 * Grab-scope attribution (#280): a music or book download is placed under
 * the album/book its grab recorded — the tracked names outrank the folder
 * guesses, and books attribute within the torrent's own folder, so the
 * download directory is never an artist or an author.
 */

/**
 * Link failures that mean "no hardlink possible here" — a copy is the
 * fallback, so files always arrive and the download stays in place to
 * seed, at the cost of the disk space the link would have saved. EEXIST
 * is deliberately absent: that's a race the conflict check already covers,
 * and it surfaces as io_error.
 */
const LINK_FALLBACK_CODES = new Set(['EXDEV', 'EPERM', 'EOPNOTSUPP', 'ENOTSUP', 'ENOSYS']);

export interface DownloadImportDeps extends PlacementLinkDeps {
  /** The download-client service: lists configured clients and their torrents. */
  clientService: Pick<DownloadClientService, 'list' | 'listTorrents' | 'listTorrentFiles'>;
  importStore: DownloadImportStore;
  settingsStore: DownloadImportSettingsStore;
  rootFolderStore: Pick<RootFolderStore, 'list'>;
  /** Checks the target folder before anything is placed in it (#604). */
  rootFolderMonitor: Pick<RootFolderMonitor, 'check'>;
  /** Stored naming formats per module; null → the shared default. */
  namingFormats: {
    tv: () => Promise<string | null>;
    movies: () => Promise<string | null>;
    music: () => Promise<string | null>;
    books: () => Promise<string | null>;
  };
  /** Enqueues a module.sync sweep after successful placements. */
  enqueueModuleSync: () => Promise<string>;
  /**
   * Post-import catch-up (#294): queues the library.scan job, which asks
   * the media servers to rescan the libraries of the modules that received
   * files. Only the hand-off to the queue — the requests themselves can
   * take a timeout per library.
   */
  enqueueLibraryScan: (moduleIds: RootFolderModule[]) => Promise<unknown>;
  /**
   * Grab records (#29): the sweep reads the root-folder override a grab
   * recorded for the torrent and stamps the grab with its verdict. The
   * scope lookups (#280) read the album/book a music or book grab
   * recorded — attribution's authority for those downloads.
   */
  grabStore: Pick<
    DownloadGrabStore,
    | 'listSent'
    | 'setTorrentId'
    | 'findByTorrent'
    | 'stampStatusByTorrent'
    | 'expireSentGrabs'
    | 'grabsWithFiledItem'
    | 'findAlbumScope'
    | 'findBookScope'
  >;
  /** Shared by the sweep and the manual retry: one import attempt at a time. */
  importLock: ImportLock;
}

export type DownloadImportLogger = Pick<Logger, 'warn' | 'error'>;

export interface DownloadImportSweepSummary {
  clients: number;
  /** Completed torrents attempted: untracked ones, plus failures due a retry. */
  checked: number;
  imported: number;
  failed: number;
  filesImported: number;
  filesSkipped: number;
  /** Stale `sent` grabs failed by the expiry rule (#281). */
  grabsExpired: number;
  syncEnqueued: boolean;
  /** The #294 catch-up (media-server scans + delayed re-sync) was queued. */
  refreshScheduled: boolean;
}

interface TorrentImportContext {
  clientService: Pick<DownloadClientService, 'listTorrentFiles'>;
  fsOps: FsOps;
  settings: DownloadImportSettings;
  /** Resolved once per sweep — a settings change applies to the next sweep. */
  namingFormats: Record<RootFolderModule, string>;
  rootFolders: RootFolderRow[];
  rootFolderMonitor: Pick<RootFolderMonitor, 'check'>;
  /** The grab-scope lookups (#280): the album/book names a grab recorded. */
  grabStore: Pick<DownloadGrabStore, 'findAlbumScope' | 'findBookScope'>;
  /** What placed files are recorded and linked with (#639). */
  placement: PlacementLinkDeps;
  logger: DownloadImportLogger;
}

interface TorrentOutcome {
  status: 'imported' | 'failed';
  reason: string | null;
  moduleId: RootFolderModule | null;
  filesImported: number;
  filesSkipped: number;
}

interface MediaFile {
  /** Where this server finds the file: the client's path, mapped (#336). */
  path: string;
  /**
   * The path as the client reports it — what attribution reads. The music
   * and book parsers take names from the directories, and the folders of
   * this server's own mount are never an artist or an author.
   */
  clientPath: string;
  /**
   * The client-reported name relative to the torrent's save path — what
   * the books attribution reads (#280), so the download directory itself
   * is never mistaken for an author. Also tells a single album or book
   * from a collection, and a release folder from an artist's.
   */
  torrentPath: string;
  size: number;
}

function isCompleted(torrent: TorrentDto): boolean {
  // Seeding implies completion; so does a full progress bar or a reported
  // completion time — any of the three qualifies, never guessed from less.
  return torrent.progress >= 1 || torrent.completedAt !== null || torrent.status === 'seeding';
}

/**
 * Resolves a client-reported file name under the torrent's save path. null
 * for a name that would climb out of it — clients sanitize these, but the
 * name originates in a torrent somebody else made. Windows spellings count
 * too (#388); only the check normalizes, since a backslash is an ordinary
 * filename character on Linux.
 */
function torrentFilePath(savePath: string, name: string): string | null {
  const normalized = name.replaceAll('\\', '/');
  const isAbsolute = normalized.startsWith('/') || /^[a-z]:\//i.test(normalized);
  return isAbsolute || normalized.split('/').includes('..') ? null : joinPath(savePath, name);
}

/**
 * The torrent's own finished media files. The client names them, because
 * the save path is normally shared: walking it would pick up every other
 * torrent in the folder, unfinished ones included. A movie sample is not
 * one of them (#639 review): the library's own sample rule (#637) says
 * so, so the import never places, links or counts a sample — one beside
 * the file it samples would otherwise split the torrent's movie count, or
 * collide with the file it samples.
 */
function selectMediaFiles(
  files: DownloadClientFile[],
  clientSavePath: string,
  remotePathMappings: readonly RemotePathMapping[],
  moduleId: RootFolderModule,
): MediaFile[] {
  // #336: the client names paths as its container sees them; everything
  // that touches the filesystem goes through this client's mappings.
  const savePath = resolveClientPath(clientSavePath, remotePathMappings);
  const found: MediaFile[] = [];
  for (const file of files) {
    const clientPath = torrentFilePath(clientSavePath, file.name);
    // The sample rule reads a file's own name; the client's name may
    // carry the torrent's folders, which are no part of it.
    const name = clientPath === null ? '' : clientPath.slice(clientPath.lastIndexOf('/') + 1);
    if (
      clientPath !== null &&
      file.complete &&
      isMediaFile(moduleId, clientPath) &&
      // The rule's subject in the import is the movie (#639 review): a TV
      // sample keeps the treatment the TV import has always given it.
      !(moduleId === 'movies' && isSample(moduleId, name, file.size))
    ) {
      found.push({
        path: joinPath(savePath, file.name),
        clientPath,
        torrentPath: file.name,
        size: file.size,
      });
    }
  }
  // Deterministic processing order: sorted by path.
  found.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return found;
}

/**
 * Whether the file sits directly in the torrent's top folder, or in a disc
 * folder of it ("Pink Floyd - The Wall/CD1/"). Only there is the folder
 * above the album the download directory; deeper down it is one of the
 * torrent's own ("Pink Floyd/The Wall - Live/").
 */
function isInTopFolder(file: MediaFile): boolean {
  const folders = file.torrentPath.split('/').slice(0, -1);
  if (folders.length > 1 && discFolderNumber(folders[folders.length - 1] ?? '') !== null) {
    folders.pop();
  }
  return folders.length === 1;
}

/**
 * The fallback root-folder rule (#32): the earliest-created row, id as
 * tie-break — deterministic. A grab's recorded override is checked first
 * by resolveRootFolder.
 */
function pickRootFolder(
  rows: RootFolderRow[],
  moduleId: RootFolderModule,
): RootFolderRow | null {
  let best: RootFolderRow | null = null;
  for (const row of rows) {
    if (row.moduleId !== moduleId) {
      continue;
    }
    if (
      best === null ||
      row.createdAt < best.createdAt ||
      (row.createdAt.getTime() === best.createdAt.getTime() && row.id < best.id)
    ) {
      best = row;
    }
  }
  return best;
}

/**
 * Resolves the placement root folder (#29): a grab's recorded override
 * wins when the folder still exists and matches the torrent's module —
 * the set-null FK covers deletion, the module check covers a row that no
 * longer fits. Otherwise the #32 fallback rule applies.
 */
function resolveRootFolder(
  rows: RootFolderRow[],
  moduleId: RootFolderModule,
  grab: DownloadGrabRow | null,
): RootFolderRow | null {
  if (grab !== null && grab.rootFolderId !== null) {
    const override = rows.find((row) => row.id === grab.rootFolderId);
    if (override !== undefined && override.moduleId === moduleId) {
      return override;
    }
  }
  return pickRootFolder(rows, moduleId);
}

/**
 * Copies a file into the library where neither a link nor a rename can
 * reach it. The bytes land under a temporary name first, so the media
 * server never sees half a file; that name is stable per target and not a
 * media extension, so a crashed copy is replaced by the next attempt.
 */
async function copyFile(
  fsOps: FsOps,
  source: string,
  target: string,
  noteOwnWrite: PlacementLinkDeps['noteOwnWrite'],
): Promise<void> {
  const slash = target.lastIndexOf('/');
  const digest = createHash('sha256').update(target.slice(slash + 1)).digest('hex').slice(0, 16);
  const partial = joinPath(target.slice(0, slash), `.mediarr-${digest}.partial`);
  // The copy's own name is noted before a byte is written (#647 review): a
  // copy takes minutes, and the watcher must not read its events as changes
  // to the folder — the import asks for that folder's scan itself. Noting
  // only when the placement is done is too late: the events landed minutes
  // ago. What a crashed copy left goes first, so the note finds nothing
  // under the name and never keeps the state of the old copy.
  await fsOps.remove(partial);
  await noteOwnWrite?.(partial);
  try {
    await fsOps.copy(source, partial);
    // A copy can take minutes, and rename replaces silently.
    if ((await fsOps.stat(target)) !== null) {
      throw new Error('Target appeared while copying');
    }
    await fsOps.rename(partial, target);
  } catch (error) {
    try {
      await fsOps.remove(partial);
    } catch {
      // The copy's own failure is the one worth reporting.
    }
    throw error;
  }
}

/**
 * Tells the watcher about every folder from the root folder down to
 * `directory` (#647 review): the folders the import creates appear one
 * event each, and each is the import's own change — noted before they are
 * created, they stay out of the watcher's scans, and a new series folder is
 * not read as a change of the whole root folder. The set keeps a
 * multi-file torrent from noting the same folder again.
 */
async function noteCreatedFolders(
  noteOwnWrite: PlacementLinkDeps['noteOwnWrite'],
  rootPath: string,
  directory: string,
  noted: Set<string>,
): Promise<void> {
  const prefix = `${rootPath}/`;
  // planTarget builds every target under the root; a stray path is the
  // watcher's schedule's to cover, never a folder noted by accident.
  if (!directory.startsWith(prefix)) return;
  let current = rootPath;
  for (const segment of directory.slice(prefix.length).split('/')) {
    current = joinPath(current, segment);
    if (noted.has(current)) continue;
    noted.add(current);
    await noteOwnWrite?.(current);
  }
}

async function placeFile(
  fsOps: FsOps,
  source: string,
  target: string,
  mode: DownloadImportMode,
  noteOwnWrite: PlacementLinkDeps['noteOwnWrite'],
): Promise<void> {
  try {
    await (mode === 'move' ? fsOps.rename(source, target) : fsOps.link(source, target));
    return;
  } catch (error) {
    const code = errnoCode(error);
    const canCopy =
      code !== null && (mode === 'move' ? code === 'EXDEV' : LINK_FALLBACK_CODES.has(code));
    if (!canCopy) {
      throw error;
    }
  }
  await copyFile(fsOps, source, target, noteOwnWrite);
  if (mode === 'move') {
    try {
      await fsOps.remove(source);
    } catch {
      // The file has landed; a download-side copy that can't be deleted
      // costs disk space, not the import.
    }
  }
}

/**
 * Why an attempt ended without a verdict: nothing is recorded and the next
 * sweep asks again. `client_error`: the client couldn't name the torrent's
 * files. `root_folder_not_checked`: other root folders that do not answer
 * left no thread to look at this one, so it may well be fine (#604).
 */
type NoVerdict = 'client_error' | 'root_folder_not_checked';

async function importTorrent(
  clientId: string,
  torrent: TorrentDto,
  context: TorrentImportContext,
  grab: DownloadGrabRow | null,
  /** The client's remote path mappings (#336); empty = paths assumed 1:1. */
  remotePathMappings: readonly RemotePathMapping[],
): Promise<TorrentOutcome | NoVerdict> {
  const classification = classifyCategory(torrent.category);
  if (classification.kind === 'unclassified') {
    return {
      status: 'failed',
      reason: classification.reason,
      moduleId: null,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  const moduleId = classification.moduleId;
  if (moduleId === 'audiobooks') {
    // #403: the module manages its library, but the download import does
    // not support it until #415 — the torrent is recorded as failed with
    // a static reason, never guessed into another module.
    return {
      status: 'failed',
      reason: 'module_not_supported',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  if (torrent.downloadPath === null) {
    return {
      status: 'failed',
      reason: 'no_save_path',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  const rootFolder = resolveRootFolder(context.rootFolders, moduleId, grab);
  if (rootFolder === null) {
    return {
      status: 'failed',
      reason: 'no_root_folder',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  // Before anything is placed (#604): creating the target directory would
  // otherwise bring back a root folder whose disk is not mounted, inside the
  // container, and a dead network drive would hold up every later import.
  const { state } = await context.rootFolderMonitor.check(rootFolder.path, { forImport: true });
  if (state === 'unknown') {
    context.logger.warn(
      { clientId, torrentId: torrent.id, rootFolderId: rootFolder.id },
      'Root folder could not be checked before an import: others do not answer',
    );
    return 'root_folder_not_checked';
  }
  if (state !== 'writable') {
    return {
      status: 'failed',
      reason: state === 'read_only' ? 'root_folder_read_only' : 'root_folder_unavailable',
      moduleId,
      filesImported: 0,
      filesSkipped: 0,
    };
  }
  let torrentFiles: DownloadClientFile[];
  try {
    torrentFiles = await context.clientService.listTorrentFiles(clientId, torrent.id);
  } catch (error) {
    context.logger.warn(
      { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
      'Torrent file listing failed',
    );
    return 'client_error';
  }
  const files = selectMediaFiles(
    torrentFiles,
    torrent.downloadPath,
    remotePathMappings,
    moduleId,
  );
  if (files.length === 0) {
    return { status: 'failed', reason: 'no_files', moduleId, filesImported: 0, filesSkipped: 0 };
  }

  // eslint-disable-next-line security/detect-object-injection -- moduleId comes from the RootFolderModule enum; namingFormats is a fixed per-module record
  const format = context.namingFormats[moduleId];

  // Grab-scope attribution (#280): the album or book the grab recorded is
  // the authority for music and books placement — the download folder's
  // guesses lose to it. Best-effort like the grab lookup itself: a failed
  // scope query degrades to folder attribution, never fails the import.
  // The scope names one album or book, so a collection grabbed for one of
  // its items keeps folder attribution: applying it to every file would
  // file the other items under the wrong name.
  const torrentPaths = files.map((file) => file.torrentPath);
  let musicScope: MusicGrabScope | null = null;
  let bookScope: BookGrabScope | null = null;
  if (
    grab !== null &&
    moduleId === 'music' &&
    grab.albumId !== null &&
    isSingleAlbum(torrentPaths)
  ) {
    try {
      musicScope = await context.grabStore.findAlbumScope(grab.albumId);
    } catch (error) {
      context.logger.warn(
        { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
        'Grab album scope lookup failed',
      );
    }
  } else if (
    grab !== null &&
    moduleId === 'books' &&
    grab.bookId !== null &&
    isSingleBook(torrentPaths)
  ) {
    try {
      bookScope = await context.grabStore.findBookScope(grab.bookId);
    } catch (error) {
      context.logger.warn(
        { clientId, torrentId: torrent.id, code: rpcErrorCode(error) },
        'Grab book scope lookup failed',
      );
    }
  }

  let filesImported = 0;
  let filesSkipped = 0;
  let duplicateSkips = 0;
  /** Tracks that the library already has in the same format, and keeps. */
  let keptTracks = 0;
  /**
   * What landed — or was already in place — and gets recorded and linked
   * (#639). A file placed before a conflict or an IO failure stays; the
   * re-run finds it as a duplicate and links it there.
   */
  const placed: PlacedFileLinkInput[] = [];
  /** The folders the placement noted for the watcher (#647 review), so a
   * multi-file torrent notes each one once. */
  const notedFolders = new Set<string>();
  /**
   * Set when placement died half way (#639 review): the verdict is the
   * placement failure, but the files that landed before it are recorded
   * and linked first — a conflict is not retried by itself, and whatever
   * is on the disk must show in the library either way.
   */
  let placementFailure: 'target_conflict' | 'io_error' | null = null;
  const looseNumbers = indexLooseTrackNumbers(files.map((file) => file.clientPath));

  const isOneVideo =
    (moduleId === 'tv' || moduleId === 'movies') &&
    files.filter((file) => planTarget(moduleId, file.clientPath, rootFolder.path, format) !== null)
      .length === 1;

  try {
    for (const file of files) {
      // Books attribute within the torrent's own folder (#280): the client
      // path's leading segments are the download directory, never an
      // author. Music and the video modules keep the client path — their
      // rules read the torrent's own directories, and musicPath tells the
      // music parser when the folder above is the download directory.
      const attributionPath = moduleId === 'books' ? file.torrentPath : file.clientPath;
      const musicPath = {
        releaseFolder: isInTopFolder(file),
        folderNumbers: looseNumbers.get(musicFolderKey(file.clientPath)),
      };
      const target = planTarget(moduleId, attributionPath, rootFolder.path, format, {
        musicScope,
        bookScope,
        musicPath,
      });
      if (target === null) {
        // The layout can't attribute this file (a sample, a loose file):
        // skipped and counted, never guessed.
        filesSkipped += 1;
        continue;
      }
      let targetPath = joinPath(target.directory, target.fileName);
      let existing = await context.fsOps.stat(targetPath);
      if (
        existing !== null &&
        !existing.isDirectory &&
        existing.size !== file.size &&
        grab !== null &&
        isOneVideo
      ) {
        // An upgrade (#595), or another release that somebody picked by hand:
        // it goes next to the file that is there, and the library shows the
        // new one. Nothing is deleted. Not for packs, which could bring worse
        // files for some of their episodes.
        const beside = besideOtherVersion(target, moduleId, file.clientPath, grab.title);
        if (beside !== null) {
          targetPath = joinPath(beside.directory, beside.fileName);
          existing = await context.fsOps.stat(targetPath);
        }
      }
      if (
        existing !== null &&
        !existing.isDirectory &&
        existing.size !== file.size &&
        musicScope !== null &&
        !placed.some(({ placedPath }) => placedPath === targetPath)
      ) {
        // A release of an album that the library has in part (#595): the name
        // holds the format, so the track that is there is as good as this one.
        // It stays, and the others still land. Two tracks of the release
        // itself that want one name are a conflict all the same.
        filesSkipped += 1;
        keptTracks += 1;
        continue;
      }
      if (existing !== null) {
        if (existing.isDirectory || existing.size !== file.size) {
          // A directory in the file's place, or a same-named file of a
          // different size: a real conflict — abort the torrent, reported.
          // Files placed before the conflict stay; a re-run skips them as
          // duplicates.
          placementFailure = 'target_conflict';
          break;
        }
        // Equal size at the target: already imported (idempotent re-run).
        // It still gets recorded and linked (#639): an attempt that died
        // before the link step is repaired here, and the link's guards
        // make a row that already points at the file a no-op.
        filesSkipped += 1;
        duplicateSkips += 1;
        placed.push({ placedPath: targetPath, releasePath: file.clientPath, attributionPath, musicPath });
        continue;
      }
      // Checked before mkdir: a download folder this server can't see must
      // not leave a trail of empty library folders behind.
      if ((await context.fsOps.stat(file.path)) === null) {
        throw new Error('Source file is missing');
      }
      // The folders the mkdir creates are the import's own change, noted
      // before they are created (#647 review): the watcher must not read a
      // new series folder as a change of the whole root folder.
      await noteCreatedFolders(
        context.placement.noteOwnWrite,
        rootFolder.path,
        target.directory,
        notedFolders,
      );
      await context.fsOps.mkdir(target.directory);
      await placeFile(
        context.fsOps,
        file.path,
        targetPath,
        context.settings.mode,
        context.placement.noteOwnWrite,
      );
      if (context.settings.fileMode !== null) {
        try {
          // Hardlinked files share an inode: the chmod also touches the
          // download-side copy — inherent to hardlinking, same as Sonarr.
          await context.fsOps.chmod(targetPath, Number.parseInt(context.settings.fileMode, 8));
        } catch {
          // Permissions are best-effort: the file has landed, and a chmod
          // failure never fails the import — the placement is the outcome.
        }
      }
      filesImported += 1;
      placed.push({ placedPath: targetPath, releasePath: file.clientPath, attributionPath, musicPath });
    }
  } catch {
    // Placement IO failed (a save path this server can't see, a disk
    // fault): reported as io_error with whatever landed before the
    // failure — never silently dropped.
    context.logger.error(
      {
        clientId,
        torrentId: torrent.id,
        reason: 'io_error',
      },
      'Download import placement failed',
    );
    placementFailure = 'io_error';
  }

  // #639: record what landed in library_files and link it to the rows it
  // names, so the library shows the import's work right away — without a
  // media server. This runs before any verdict: files that landed before
  // a conflict or an IO failure are recorded and linked too (#639
  // review). The step is best-effort per file inside (the placement is
  // the outcome), and it asks for scans of the folders the files landed
  // in.
  let linkFailures = 0;
  if (placed.length > 0) {
    // A pack grabbed for one of its movies holds several (#639 review):
    // the grab's movie names the torrent's files only while it holds one
    // movie — otherwise every file is matched by title and year, the way
    // an ungrabbed download is, and the pack's other movies are not
    // linked to the movie the grab recorded. The count reads every file
    // of the torrent, not only the ones that landed: a pack that dies
    // half way must not read as a single movie and name its one landed
    // file with the grab's movie.
    const grabMovieId = grab?.movieId ?? null;
    linkFailures = await linkPlacedFiles(
      context.placement,
      {
        moduleId,
        rootFolderId: rootFolder.id,
        rootPath: rootFolder.path,
        musicScope,
        bookScope,
        seriesId: grab?.seriesId ?? null,
        movieId:
          grabMovieId !== null && isSingleMovie(files.map((file) => file.clientPath))
            ? grabMovieId
            : null,
        // The album and book ids only ride when their scope lookup proved
        // the row — the placement's own authority rule (#280).
        albumId: musicScope !== null ? (grab?.albumId ?? null) : null,
        bookId: bookScope !== null ? (grab?.bookId ?? null) : null,
        // The title is about the whole download, so it grades one video only.
        releaseTitle: isOneVideo ? (grab?.title ?? null) : null,
      },
      placed,
      context.logger,
    );
  }

  if (placementFailure !== null) {
    return {
      status: 'failed',
      reason: placementFailure,
      moduleId,
      filesImported,
      filesSkipped,
    };
  }
  if (linkFailures > 0) {
    // A failed record or link must have a way to try again (#639
    // review): the files are placed, but the verdict is a retryable
    // failure — the next sweep re-runs the torrent, which places nothing
    // and re-links what is in place, and the manual retry answers it
    // instead of not_retryable.
    context.logger.warn(
      { clientId, torrentId: torrent.id, files: linkFailures },
      'Placed files could not be recorded or linked; the next sweep tries again',
    );
    return { status: 'failed', reason: 'link_failed', moduleId, filesImported, filesSkipped };
  }

  if (filesImported === 0) {
    if (duplicateSkips > 0) {
      // Everything attributable was already in place: an idempotent
      // success. Files the layout can't attribute don't change that, just
      // as they don't fail a first run (#386).
      return { status: 'imported', reason: null, moduleId, filesImported: 0, filesSkipped };
    }
    if (keptTracks > 0) {
      // Another copy of what the library has: nothing of it was of use.
      return { status: 'failed', reason: 'target_conflict', moduleId, filesImported: 0, filesSkipped };
    }
    return { status: 'failed', reason: 'unparseable', moduleId, filesImported: 0, filesSkipped };
  }
  return { status: 'imported', reason: null, moduleId, filesImported, filesSkipped };
}

/**
 * The per-sweep import context: settings, naming formats and root folders
 * resolve ONCE (a settings change applies to the next sweep — the
 * filename-attribution posture, #98). A manual retry (#281) builds the
 * same context, so a retried torrent places exactly like a swept one.
 */
async function buildContext(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<TorrentImportContext> {
  const settings = await deps.settingsStore.getSettings();
  const [storedTv, storedMovies, storedMusic, storedBooks] = await Promise.all([
    deps.namingFormats.tv(),
    deps.namingFormats.movies(),
    deps.namingFormats.music(),
    deps.namingFormats.books(),
  ]);
  const namingFormats: Record<RootFolderModule, string> = {
    tv: effectiveFormat('tv', storedTv),
    movies: effectiveFormat('movies', storedMovies),
    music: effectiveFormat('music', storedMusic),
    books: effectiveFormat('books', storedBooks),
    // #403/#415: audiobooks carry no naming format or setting yet, and
    // the pipeline fails an audiobook torrent before it reads this entry.
    audiobooks: effectiveFormat('audiobooks', null),
  };
  const rootFolders = await deps.rootFolderStore.list();
  return {
    clientService: deps.clientService,
    fsOps: deps.fsOps,
    settings,
    namingFormats,
    rootFolders,
    rootFolderMonitor: deps.rootFolderMonitor,
    grabStore: deps.grabStore,
    placement: {
      fsOps: deps.fsOps,
      linkStores: deps.linkStores,
      libraryFiles: deps.libraryFiles,
      scanFolder: deps.scanFolder,
      noteOwnWrite: deps.noteOwnWrite,
    },
    logger,
  };
}

/**
 * Links a client's `sent` grabs to its torrents and settles the ones whose
 * torrent already has a verdict; returns those still waiting for one.
 *
 * Linking (#29): a .torrent add through qBittorrent returns no id, and a
 * hybrid magnet's id is not the one the client lists, so the record is
 * updated before attribution can read it.
 *
 * Settling (#281): the sweep passes over a torrent it has already dealt
 * with, so a repeated grab of one would never be stamped. It takes the
 * recorded verdict, not an expiry one.
 */
async function reconcileSentGrabs(
  deps: Pick<DownloadImportDeps, 'grabStore'>,
  logger: DownloadImportLogger,
  clientId: string,
  sentGrabs: readonly SentGrab[],
  torrents: readonly TorrentDto[],
  tracked: ReadonlyMap<string, TrackedImport>,
  modulesWithRootFolder: ReadonlySet<RootFolderModule>,
): Promise<SentGrab[]> {
  const now = new Date();
  const verdicts = new Map(
    [...tracked].filter(([, verdict]) => !isRetryDue(verdict, modulesWithRootFolder, now)),
  );
  const settledIds = new Set(verdicts.keys());
  const completedFirst = [
    ...torrents.filter((torrent) => isCompleted(torrent)),
    ...torrents.filter((torrent) => !isCompleted(torrent)),
  ];
  const pending: SentGrab[] = [];
  for (const grab of sentGrabs) {
    const torrentId = resolveTorrentId(grab, completedFirst, settledIds, now);
    const verdict = torrentId === null ? undefined : verdicts.get(torrentId);
    try {
      if (torrentId !== null && torrentId !== grab.torrentId) {
        await deps.grabStore.setTorrentId(grab.id, torrentId);
      }
      if (torrentId !== null && verdict !== undefined) {
        await deps.grabStore.stampStatusByTorrent(
          clientId,
          torrentId,
          verdict.status,
          verdict.reason,
        );
        continue;
      }
      pending.push({ ...grab, torrentId });
    } catch (error) {
      // Left out of this sweep's expiry: with its record out of date the
      // grab can't be judged. The next sweep tries again.
      logger.warn(
        { clientId, grabId: grab.id, code: rpcErrorCode(error) },
        'Sent grab reconciliation failed',
      );
    }
  }
  return pending;
}

/**
 * Whether the media servers must scan for this torrent (#294): its files
 * are in the library. That includes an import whose files were all in
 * place already — a torrent only gets here again when the attempt that
 * placed them ended before recording it — and one that failed half way.
 */
function owesScan(outcome: TorrentOutcome): boolean {
  return outcome.moduleId !== null && (outcome.status === 'imported' || outcome.filesImported > 0);
}

/**
 * Hands every scan still owed to the queue (#294), including those of an
 * earlier sweep that stopped before it got here. Cleared only once the job
 * is queued, so a failure leaves them to the next sweep. Never throws: the
 * placements landed, and it also runs while an error is on its way out.
 */
async function handOffPendingScans(
  deps: Pick<DownloadImportDeps, 'importStore' | 'enqueueLibraryScan'>,
  logger: DownloadImportLogger,
): Promise<boolean> {
  try {
    const pending = await deps.importStore.pendingScans();
    const moduleIds = new Set(pending.flatMap((row) => (row.moduleId === null ? [] : [row.moduleId])));
    if (moduleIds.size === 0) {
      return false;
    }
    await deps.enqueueLibraryScan([...moduleIds]);
    await deps.importStore.clearPendingScans(pending.map((row) => row.id));
    return true;
  } catch {
    logger.warn({ code: 'schedule_failed' }, 'Post-import library scan scheduling failed');
    return false;
  }
}

export async function runDownloadImport(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<DownloadImportSweepSummary> {
  let summary: DownloadImportSweepSummary;
  let refreshScheduled: boolean;
  try {
    summary = await sweepClients(deps, logger);
  } finally {
    // Also when the sweep aborts: the files it placed are in the library.
    refreshScheduled = await handOffPendingScans(deps, logger);
  }
  return { ...summary, refreshScheduled };
}

async function sweepClients(
  deps: DownloadImportDeps,
  logger: DownloadImportLogger,
): Promise<DownloadImportSweepSummary> {
  const context = await buildContext(deps, logger);
  const modulesWithRootFolder = new Set(context.rootFolders.map((row) => row.moduleId));

  const clients = await deps.clientService.list();
  const summary: DownloadImportSweepSummary = {
    clients: clients.length,
    checked: 0,
    imported: 0,
    failed: 0,
    filesImported: 0,
    filesSkipped: 0,
    grabsExpired: 0,
    syncEnqueued: false,
    refreshScheduled: false,
  };

  for (const client of clients) {
    // Read BEFORE the client's torrents (#281): a grab is recorded after
    // its torrent was added, so every grab in this snapshot had its chance
    // to be listed. One made while the sweep copies files is not judged
    // against a listing older than itself. A failure degrades attribution
    // and expiry, never the sweep.
    let sentGrabs: SentGrab[] = [];
    try {
      sentGrabs = await deps.grabStore.listSent(client.id);
    } catch (error) {
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Sent grab listing failed',
      );
    }
    let torrents: TorrentDto[];
    try {
      torrents = await deps.clientService.listTorrents(client.id);
    } catch (error) {
      // One unreachable client never aborts the sweep — and with no rows
      // written, its torrents stay untracked and retry on the next sweep.
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Download client listing failed',
      );
      continue;
    }
    const tracked = await deps.importStore.trackedTorrents(client.id);
    const pendingGrabs = await reconcileSentGrabs(
      deps,
      logger,
      client.id,
      sentGrabs,
      torrents,
      tracked,
      modulesWithRootFolder,
    );
    for (const torrent of torrents) {
      if (!isCompleted(torrent)) {
        continue;
      }
      const previous = tracked.get(torrent.id);
      if (previous !== undefined && !isRetryDue(previous, modulesWithRootFolder, new Date())) {
        continue;
      }
      // A manual retry is placing files: this torrent stays as it is and
      // the next sweep takes it up.
      const release = deps.importLock.tryAcquire();
      if (release === null) {
        continue;
      }
      try {
        summary.checked += 1;
        // Attribution (#29): best-effort enrichment — when the lookup
        // fails, the torrent imports with the fallback root folder and the
        // record goes unstamped; the library outcome is what matters.
        let grab: DownloadGrabRow | null = null;
        try {
          grab = await deps.grabStore.findByTorrent(client.id, torrent.id);
        } catch (error) {
          logger.warn(
            { clientId: client.id, torrentId: torrent.id, code: rpcErrorCode(error) },
            'Grab attribution lookup failed',
          );
        }
        let outcome: TorrentOutcome | NoVerdict;
        try {
          outcome = await importTorrent(
            client.id,
            torrent,
            context,
            grab,
            client.remotePathMappings,
          );
        } catch (error) {
          // A safety net: importTorrent reports its own IO failures, so
          // reaching here means an unexpected fault. Record it (never
          // silently dropped) and log for diagnosis. A write failure here
          // (database down) propagates: infrastructure failures are loud.
          logger.error(
            { clientId: client.id, torrentId: torrent.id, code: errnoCode(error) ?? 'internal_error' },
            'Download import failed',
          );
          await deps.importStore.record({
            clientId: client.id,
            torrentId: torrent.id,
            name: torrent.name,
            moduleId: null,
            status: 'failed',
            reason: 'io_error',
            filesImported: 0,
            filesSkipped: 0,
            scanPending: false,
          });
          summary.failed += 1;
          continue;
        }
        if (typeof outcome === 'string') {
          continue;
        }
        // A write failure (database down) propagates: infrastructure
        // failures are loud, and the retry re-runs the sweep idempotently.
        await deps.importStore.record({
          clientId: client.id,
          torrentId: torrent.id,
          name: torrent.name,
          moduleId: outcome.moduleId,
          status: outcome.status,
          reason: outcome.reason,
          filesImported: outcome.filesImported,
          filesSkipped: outcome.filesSkipped,
          scanPending: owesScan(outcome),
        });
        if (outcome.status === 'imported') {
          summary.imported += 1;
        } else {
          summary.failed += 1;
        }
        summary.filesImported += outcome.filesImported;
        summary.filesSkipped += outcome.filesSkipped;
        // The sweep's verdict stamps the grab record (#29): idempotent
        // (an imported grab is never reopened) and a no-op when the
        // torrent wasn't grabbed. A failed stamp is logged, never fatal —
        // the import outcome is durably recorded above.
        try {
          await deps.grabStore.stampStatusByTorrent(
            client.id,
            torrent.id,
            outcome.status === 'imported' ? 'imported' : 'failed',
            outcome.reason,
          );
        } catch {
          logger.warn(
            { clientId: client.id, torrentId: torrent.id },
            'Grab status stamp failed',
          );
        }
      } finally {
        release();
      }
    }
    // Stale `sent` grabs (#281): a torrent that left the client (removed,
    // or never added) can never be imported, and one that never completed
    // within the stale window blocks the item's auto-search forever. Both
    // fail the grab with a release-fault reason so the wanted sweeps take
    // it up again. Best-effort: a failed expiry query is logged, never
    // fatal — the import verdicts above are what matter.
    try {
      const expiry = selectExpiredSentGrabs(
        pendingGrabs,
        new Set(torrents.map((entry) => entry.id)),
        new Date(),
      );
      if (expiry.goneIds.length > 0) {
        summary.grabsExpired += await deps.grabStore.expireSentGrabs(
          expiry.goneIds,
          'torrent_gone',
        );
      }
      // A grab that never got a torrent id may well have been imported
      // without anything linking the two. When its item has its files, the
      // grab blocks nothing, and calling it failed would be a guess.
      const unidentified = new Set(
        pendingGrabs.filter((grab) => grab.torrentId === null).map((grab) => grab.id),
      );
      const filed = await deps.grabStore.grabsWithFiledItem(
        expiry.staleIds.filter((id) => unidentified.has(id)),
      );
      const staleIds = expiry.staleIds.filter((id) => !filed.has(id));
      if (staleIds.length > 0) {
        summary.grabsExpired += await deps.grabStore.expireSentGrabs(staleIds, 'stale');
      }
    } catch (error) {
      logger.warn(
        { clientId: client.id, code: rpcErrorCode(error) },
        'Stale grab expiry failed',
      );
    }
  }

  if (summary.filesImported > 0) {
    try {
      await deps.enqueueModuleSync();
      summary.syncEnqueued = true;
    } catch {
      // The placements landed; a failed sync enqueue is logged, not fatal —
      // the daily sweep remains the backstop.
      logger.warn({ code: 'enqueue_failed' }, 'Module sync enqueue after download import failed');
    }
  }
  return summary;
}

/** What a manual retry (#281) concluded: a verdict was recorded, or the retry could not run. */
export type DownloadImportRetryResult =
  | { kind: 'retried'; row: DownloadImportRow | null }
  | { kind: 'torrent_gone' }
  /** The torrent is still downloading: importing now would place part of it. */
  | { kind: 'not_completed' }
  /** The sweep or another retry is placing files right now. */
  | { kind: 'busy' }
  /** Too many other root folders do not answer to look at this one (#604). */
  | { kind: 'root_folder_not_checked' }
  | { kind: 'client_error' };

/**
 * Manual retry (#281): re-runs one failed torrent's import on demand —
 * forced, whatever the automatic retry rule says, because an admin who
 * hits retry has usually just fixed the cause (added the root folder,
 * removed the conflicting file). The verdict is recorded and the grab
 * stamped exactly like the sweep's; any placed file enqueues the module
 * sync.
 */
export async function retryDownloadImport(
  deps: DownloadImportDeps,
  row: DownloadImportRow,
  logger: DownloadImportLogger,
): Promise<DownloadImportRetryResult> {
  const release = deps.importLock.tryAcquire();
  if (release === null) {
    return { kind: 'busy' };
  }
  try {
    return await retryLocked(deps, row, logger);
  } finally {
    release();
    // After the lock: the next import need not wait for the queue.
    await handOffPendingScans(deps, logger);
  }
}

async function retryLocked(
  deps: DownloadImportDeps,
  row: DownloadImportRow,
  logger: DownloadImportLogger,
): Promise<DownloadImportRetryResult> {
  let torrents: TorrentDto[];
  // #336: the retry resolves paths through the client's stored mappings
  // exactly like the sweep — one list() read carries them.
  let remotePathMappings: readonly RemotePathMapping[];
  try {
    const client = (await deps.clientService.list()).find((entry) => entry.id === row.clientId);
    remotePathMappings = client?.remotePathMappings ?? [];
    torrents = await deps.clientService.listTorrents(row.clientId);
  } catch (error) {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId, code: rpcErrorCode(error) },
      'Retry listing failed',
    );
    return { kind: 'client_error' };
  }
  const torrent = torrents.find((entry) => entry.id === row.torrentId);
  if (torrent === undefined) {
    return { kind: 'torrent_gone' };
  }
  if (!isCompleted(torrent)) {
    return { kind: 'not_completed' };
  }
  const context = await buildContext(deps, logger);
  // Attribution override (#29) — best-effort, same as the sweep.
  let grab: DownloadGrabRow | null = null;
  try {
    grab = await deps.grabStore.findByTorrent(row.clientId, row.torrentId);
  } catch (error) {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId, code: rpcErrorCode(error) },
      'Grab attribution lookup failed',
    );
  }
  const outcome = await importTorrent(row.clientId, torrent, context, grab, remotePathMappings);
  if (typeof outcome === 'string') {
    // No verdict, nothing recorded; the caller answers "try again later".
    return { kind: outcome };
  }
  // A write failure (database down) propagates: infrastructure failures
  // are loud — the same posture as the sweep.
  const recorded = await deps.importStore.record({
    clientId: row.clientId,
    torrentId: row.torrentId,
    name: torrent.name,
    moduleId: outcome.moduleId,
    status: outcome.status,
    reason: outcome.reason,
    filesImported: outcome.filesImported,
    filesSkipped: outcome.filesSkipped,
    scanPending: owesScan(outcome),
  });
  try {
    await deps.grabStore.stampStatusByTorrent(
      row.clientId,
      row.torrentId,
      outcome.status === 'imported' ? 'imported' : 'failed',
      outcome.reason,
    );
  } catch {
    logger.warn(
      { clientId: row.clientId, torrentId: row.torrentId },
      'Grab status stamp failed',
    );
  }
  // Like the sweep: files placed before a failure are in the library too.
  if (outcome.filesImported > 0) {
    try {
      await deps.enqueueModuleSync();
    } catch {
      // The placements landed; a failed sync enqueue is logged, not fatal
      // — the daily sweep remains the backstop.
      logger.warn(
        { code: 'enqueue_failed' },
        'Module sync enqueue after manual retry failed',
      );
    }
  }
  // record() answers null only when a racing sweep imported the torrent
  // first — the row is then readable and its verdict is the final one.
  return { kind: 'retried', row: recorded ?? (await deps.importStore.get(row.id)) };
}

/**
 * Static reason code for a listing failure: the download-client service
 * maps RPC failures to errors carrying static codes; anything else is an
 * internal fault.
 */
function rpcErrorCode(error: unknown): string {
  const code = (error as { code?: unknown })?.code;
  return typeof code === 'string' ? code : 'internal_error';
}