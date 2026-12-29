import type { MovieFileEvidence, MovieIdentifyOutcome } from '@mediarr/module-movies';
import type { RootFolderModule } from '@mediarr/shared';
import type { Logger } from '../lib/logger.js';
import { parseNameIds } from './names.js';
import type { ReadNfo } from './nfo-reader.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';

/** The modules whose files identification knows how to settle (#640). TV joins the same run with #641. */
const RULED_MODULES: readonly RootFolderModule[] = ['movies'];

const PAGE_SIZE = 100;

export interface LibraryIdentifySummary {
  /** Files the run settled, or tried and left waiting. */
  processed: number;
  /** Files the movie now points at — the versions are counted apart. */
  linked: number;
  /** Of those, the movies born here: a clear match, or a file's own name (#640). */
  created: number;
  /** Files kept beside a better one (#640's movie_versions). */
  versions: number;
  /** Files that settled with nothing clear: the candidates ride for #645. */
  unidentified: number;
  /** The provider could not be reached: those files wait for the next run (#640). */
  waiting: number;
}

export interface LibraryIdentifyDeps {
  store: LibraryIdentifyStore;
  /** The movie rules (#640); the same evidence shape serves every module. */
  movieIdentify: (evidence: MovieFileEvidence) => Promise<MovieIdentifyOutcome>;
  readNfo: ReadNfo;
  logger: Pick<Logger, 'info'>;
  signal: AbortSignal;
}

/**
 * Identifies the files waiting in the root folders (M25, issue #640): what
 * the module rules settle, it writes; what they cannot, it records for #645.
 * The table knows which files are left, so a run that is cut off needs no
 * other memory — the next one picks up where this left off. A file whose
 * provider could not be reached keeps its state and waits for the next run,
 * never recorded as unknown. Unexpected errors end the run and are logged as
 * a failed job, like the file reading's (#605): one broken file must not hide
 * behind the others.
 */
export async function runLibraryIdentify({
  store,
  movieIdentify,
  readNfo,
  logger,
  signal,
}: LibraryIdentifyDeps): Promise<LibraryIdentifySummary> {
  const summary: LibraryIdentifySummary = {
    processed: 0,
    linked: 0,
    created: 0,
    versions: 0,
    unidentified: 0,
    waiting: 0,
  };

  async function identifyOne(file: PendingFileRow): Promise<void> {
    const segments = file.path.split('/');
    const fileName = segments.pop() ?? file.path;
    // The immediate parent folder's name; a file in the root folder itself
    // has none — the root folder's own path is not part of the file's claim.
    const folderName = segments.length > 0 ? (segments.at(-1) ?? null) : null;
    const evidence: MovieFileEvidence = {
      fileId: file.id,
      filePath: file.path,
      absolutePath: `${file.rootPath}/${file.path}`,
      folderName,
      fileName,
      nameIds: parseNameIds([folderName, fileName]),
      nfo: await readNfo(file),
    };
    const outcome: MovieIdentifyOutcome = await movieIdentify(evidence);
    summary.processed += 1;
    switch (outcome.outcome) {
      case 'linked':
        summary.linked += 1;
        if (outcome.created) summary.created += 1;
        await store.setFileState(file.id, 'identified', null, null);
        break;
      case 'version':
        summary.versions += 1;
        await store.setFileState(file.id, 'identified', null, null);
        break;
      case 'unidentified':
        summary.unidentified += 1;
        await store.setFileState(file.id, 'unidentified', outcome.reason, outcome.candidates);
        break;
      case 'waiting':
        // The provider could not be reached: the file keeps its state for
        // the next run (#640).
        summary.waiting += 1;
        break;
    }
  }

  try {
    for (const module of RULED_MODULES) {
      let after: { rootFolderId: string; path: string } | null = null;
      for (;;) {
        signal.throwIfAborted();
        const files = await store.pending({ module, after, limit: PAGE_SIZE });
        for (const file of files) {
          signal.throwIfAborted();
          await identifyOne(file);
        }
        if (files.length < PAGE_SIZE) break;
        const last = files.at(-1)!;
        after = { rootFolderId: last.rootFolderId, path: last.path };
      }
    }
    logger.info(summary, 'Library identification completed');
  } catch (error) {
    if (signal.aborted) {
      // The files not settled keep their state; the next run picks them up.
      logger.info(summary, 'Library identification interrupted by the shutdown');
    } else {
      throw error;
    }
  }
  return summary;
}