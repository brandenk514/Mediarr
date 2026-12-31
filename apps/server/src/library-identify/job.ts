import { isDeepStrictEqual } from 'node:util';
import { describeJobFailure } from '@mediarr/queue';
import type {
  BookFileEvidence,
  BookIdentifyOutcome,
  BooksMetadataErrorReason,
} from '@mediarr/module-books';
import type {
  MusicFileEvidence,
  MusicIdentifyOptions,
  MusicIdentifyOutcome,
} from '@mediarr/module-music';
import type {
  MovieFileEvidence,
  MovieIdentifyOutcome,
  MovieMetadataErrorReason,
} from '@mediarr/module-movies';
import type { TvIdentifyOutcome, TvLibraryFile } from '@mediarr/module-tv';
import type { LibraryFileCandidates, MatchedModule } from '@mediarr/shared';
import { MediaFileError } from '../media-files/access.js';
import type { Logger } from '../lib/logger.js';
import type { ReadBook } from './book-reader.js';
import type { ReadMusic } from './music-reader.js';
import { parseNameIds, titleFolderOf } from './names.js';
import type { ReadNfo } from './nfo-reader.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';

/** The movie, series, album or book that an outcome names. */
export function titleOf(
  outcome: Extract<
    MovieIdentifyOutcome | TvIdentifyOutcome | BookIdentifyOutcome | MusicIdentifyOutcome,
    { outcome: 'linked' | 'version' }
  >,
): string {
  if ('movieId' in outcome) return outcome.movieId;
  if ('seriesId' in outcome) return outcome.seriesId;
  return 'albumId' in outcome ? outcome.albumId : outcome.bookId;
}

export function withTvChoice(file: PendingFileRow): TvLibraryFile {
  const { chosen, ...row } = file;
  return {
    ...row,
    choice: chosen === null ? null : { seriesId: chosen.titleId, episode: chosen.episode },
  };
}

/** The modules whose files identification knows how to settle (#640, #641, #643, #642). */
const RULED_MODULES: readonly MatchedModule[] = ['movies', 'tv', 'books', 'music'];

const PAGE_SIZE = 100;

/**
 * Whether the guesses are other ones than the stored ones (#645). None at all
 * says nothing: a provider that did not answer gives none either.
 */
function hasNewGuesses(
  stored: LibraryFileCandidates | null,
  guesses: LibraryFileCandidates,
): boolean {
  return guesses.length > 0 && !isDeepStrictEqual(stored, JSON.parse(JSON.stringify(guesses)));
}

/**
 * The provider answers that end the run when they come several times in a
 * row (#687 review): while TMDB cannot be reached, times out, is
 * rate-limiting or rejects the key, every further file would fail the same
 * way — 300 files made 300 failing calls, and with the client's timeout a
 * large library kept the job busy for hours. The files wait anyway, and the
 * next run picks them up. One such answer alone says nothing about the next
 * file: a single slow lookup must not hold up the whole library. The other reasons — a malformed upstream
 * body, an unparseable answer — may be per-response, and the run goes on
 * past them. The books provider (#643) has no `unauthorized`: OpenLibrary
 * is anonymous — its unreachable, timeout and rate_limited ride the same
 * rule.
 */
const RUN_ENDING_REASONS: ReadonlySet<
  MovieMetadataErrorReason | BooksMetadataErrorReason
> = new Set(['unreachable', 'timeout', 'rate_limited', 'unauthorized']);
const MAX_FAILURES_IN_A_ROW = 3;

export interface LibraryIdentifySummary {
  /** Files the run settled, or tried and left waiting. */
  processed: number;
  /** Files that a movie or an episode now points at — the versions are counted apart. */
  linked: number;
  /** The movies, series and albums born here: a clear match, or a file's own name (#640, #642). */
  created: number;
  /** Files kept beside a better one. TV and music have no table for them: see the store's `pending` (#641). */
  versions: number;
  /** Files that settled with nothing clear: the candidates ride for #645. */
  unidentified: number;
  /** The provider could not be reached, or an NFO could not be read: those files wait for the next run (#640, #687 review). */
  waiting: number;
  /** Why the run ended before it had tried every file; absent when it did not. */
  endedReason?: MovieMetadataErrorReason | BooksMetadataErrorReason;
}

export interface LibraryIdentifyDeps {
  store: LibraryIdentifyStore;
  /** The movie rules (#640). */
  movieIdentify: (evidence: MovieFileEvidence) => Promise<MovieIdentifyOutcome>;
  /** The TV rules (#641), made for this run: they remember each folder's series. */
  tvIdentify: (file: TvLibraryFile) => Promise<TvIdentifyOutcome>;
  /** The book rules (#643). */
  bookIdentify: (evidence: BookFileEvidence) => Promise<BookIdentifyOutcome>;
  /** The music rules (#642), made for this run: they remember each album folder's album. */
  musicIdentify: (
    evidence: MusicFileEvidence,
    options: MusicIdentifyOptions,
  ) => Promise<MusicIdentifyOutcome>;
  /** Gives movies that lost their file another version that is still there. */
  promoteVersions: () => Promise<number>;
  /** After the last file of a module that this run gets to. */
  onModuleDone: (module: MatchedModule) => Promise<void>;
  readNfo: ReadNfo;
  readBook: ReadBook;
  readMusic: ReadMusic;
  logger: Pick<Logger, 'info' | 'warn'>;
  signal: AbortSignal;
}

/**
 * Identifies the files waiting in the root folders (M25, issue #640): what
 * the module rules settle, it writes; what they cannot, it records for #645.
 * The table knows which files are left, so a run that is cut off needs no
 * other memory — the next one picks up where this left off. A file whose
 * provider could not be reached keeps its state and waits for the next run,
 * never recorded as unknown.
 *
 * Every file is settled or skipped by itself (#687 review): one file that
 * throws — a bad id, a broken row — used to end the run there, and so did
 * every later run, leaving all files after it `new`. A file that throws
 * keeps its state, the failure is logged with its static code, and the run
 * goes on. The run itself ends early when several files in a row get an
 * answer that means the provider cannot be reached at all (#687 review) —
 * the files left wait anyway, and the next one tries them.
 */
export async function runLibraryIdentify({
  store,
  movieIdentify,
  tvIdentify,
  bookIdentify,
  musicIdentify,
  promoteVersions,
  onModuleDone,
  readNfo,
  readBook,
  readMusic,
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

  async function identifyMovie(file: PendingFileRow): Promise<MovieIdentifyOutcome> {
    const fileName = file.path.slice(file.path.lastIndexOf('/') + 1);
    // A file in the root folder itself has no folder name — the root
    // folder's own path is not part of the file's claim.
    const titleFolder = titleFolderOf(file.path);
    const folderName =
      titleFolder === '' ? null : titleFolder.slice(titleFolder.lastIndexOf('/') + 1);
    const evidence: MovieFileEvidence = {
      fileId: file.id,
      filePath: file.path,
      absolutePath: `${file.rootPath}/${file.path}`,
      folderName,
      fileName,
      nameIds: parseNameIds([folderName, fileName]),
      nfo: await readNfo(file),
    };
    return movieIdentify(evidence);
  }

  async function identifyBook(file: PendingFileRow): Promise<BookIdentifyOutcome> {
    const evidence: BookFileEvidence = {
      fileId: file.id,
      filePath: file.path,
      absolutePath: `${file.rootPath}/${file.path}`,
      // The reader's throws are the run's waits: a folder that did not
      // answer is caught below, like the NFO reader's (#687 review).
      ...(await readBook(file)),
    };
    return bookIdentify(evidence);
  }

  /** Music files that wait for the others of their folder (#714 review). */
  let later: Array<{ file: PendingFileRow; isAlbumTagged: boolean }> = [];

  async function identifyMusic(
    file: PendingFileRow,
    options: MusicIdentifyOptions,
  ): Promise<MusicIdentifyOutcome> {
    const evidence: MusicFileEvidence = {
      fileId: file.id,
      filePath: file.path,
      absolutePath: `${file.rootPath}/${file.path}`,
      // The reader's throws are the run's waits: a read that could not run
      // now is caught below, like the book reader's (#687 review). The
      // rules call no provider (#642), so nothing here waits on MusicBrainz.
      ...(await readMusic(file)),
    };
    return musicIdentify(evidence, options);
  }

  /**
   * Settles or skips one file by itself (#687 review). Resolves the reason
   * when the provider's answer means that it cannot be reached at all, and
   * null otherwise. `repeated` stands for an answer that counted before.
   */
  async function identifyOne(
    file: PendingFileRow,
    { canComeBack }: { canComeBack: boolean } = { canComeBack: true },
  ): Promise<MovieMetadataErrorReason | BooksMetadataErrorReason | 'repeated' | null> {
    try {
      const outcome =
        file.module === 'tv'
          ? await tvIdentify(withTvChoice(file))
          : file.module === 'books'
            ? await identifyBook(file)
            : file.module === 'music'
              ? await identifyMusic(file, {
                  canComeBack,
                  chosenAlbumId: file.chosen?.titleId ?? null,
                })
              : await identifyMovie(file);
      if (outcome.outcome === 'later') {
        later.push({ file, isAlbumTagged: outcome.isAlbumTagged });
        return null;
      }
      summary.processed += 1;
      const settled = (titleId: string | null) => ({ titleId, chosen: file.chosen });
      switch (outcome.outcome) {
        case 'linked':
          summary.linked += 1;
          if (outcome.created) summary.created += 1;
          await store.setFileState(file.id, 'identified', null, null, settled(titleOf(outcome)));
          break;
        case 'version':
          summary.versions += 1;
          await store.setFileState(file.id, 'identified', null, null, settled(titleOf(outcome)));
          break;
        case 'unidentified':
          summary.unidentified += 1;
          // TV files are tried again with every run (#641), and written only
          // when that changes something.
          if (
            file.state !== 'unidentified' ||
            file.reason !== outcome.reason ||
            hasNewGuesses(file.candidates, outcome.candidates)
          ) {
            await store.setFileState(
              file.id,
              'unidentified',
              outcome.reason,
              outcome.candidates,
              // The series that a person chose stays: only the episode is not known.
              settled(outcome.reason === 'no_episode_number' ? (file.chosen?.titleId ?? null) : null),
            );
          }
          break;
        case 'waiting':
          // The provider could not be reached: the file keeps its state for
          // the next run (#640).
          summary.waiting += 1;
          // One answer for a whole folder is one failure, not one per file.
          if ('repeated' in outcome && outcome.repeated) return 'repeated';
          return RUN_ENDING_REASONS.has(outcome.reason) ? outcome.reason : null;
      }
      return null;
    } catch (error) {
      summary.processed += 1;
      if (error instanceof MediaFileError) {
        // #687 review: the NFO could not be read right now — the folder did
        // not answer, is busy, or an I/O error — which is not "no NFO": the
        // file waits for the next run, because a match by name now would
        // never be corrected.
        summary.waiting += 1;
        return null;
      }
      // One bad file must not end the run after it (#687 review): log the
      // failure with its static code and go on; the file keeps its state
      // for the next one.
      logger.warn(describeJobFailure(undefined, error), 'Library identification skipped a file');
      return null;
    }
  }

  try {
    try {
      await promoteVersions();
    } catch (error) {
      // The files to identify do not depend on it, and the next run tries again.
      logger.warn(describeJobFailure(undefined, error), 'Promoting movie versions failed');
    }
    let endedReason: MovieMetadataErrorReason | BooksMetadataErrorReason | null = null;
    let failuresInARow = 0;
    for (const module of RULED_MODULES) {
      let after: { rootFolderId: string; path: string } | null = null;
      for (;;) {
        signal.throwIfAborted();
        const files = await store.pending({ module, after, limit: PAGE_SIZE });
        for (const file of files) {
          signal.throwIfAborted();
          const failure = await identifyOne(file);
          if (failure === 'repeated') continue;
          failuresInARow = failure === null ? 0 : failuresInARow + 1;
          if (failuresInARow === MAX_FAILURES_IN_A_ROW) {
            endedReason = failure;
            break;
          }
        }
        if (endedReason !== null || files.length < PAGE_SIZE) break;
        const last = files.at(-1)!;
        after = { rootFolderId: last.rootFolderId, path: last.path };
      }
      const comingBack = [
        ...later.filter((held) => held.isAlbumTagged),
        ...later.filter((held) => !held.isAlbumTagged),
      ];
      later = [];
      for (const { file } of comingBack) {
        signal.throwIfAborted();
        await identifyOne(file, { canComeBack: false });
      }
      await onModuleDone(module);
      if (endedReason !== null) break;
    }
    if (endedReason === null) {
      logger.info(summary, 'Library identification completed');
    } else {
      // The files left keep their state; the next run picks them up (#640).
      summary.endedReason = endedReason;
      logger.info(
        summary,
        'Library identification ended early — the provider could not be reached',
      );
    }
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