import type { AudiobookMetadataSource } from '@mediarr/shared';
import {
  audiobookTimelineFiles,
  emptyAudiobookMetadata,
  findAudiobookSidecars,
  foldAudiobookMetadata,
  mergeAudiobookChapters,
  orderAudiobookFiles,
  orderAudiobookFilesByStoredOrder,
  parseAudiobookAudioTags,
  parseAudiobookFolderPath,
  parseAudiobookMetadataJson,
  parseAudiobookPathNumbers,
  parseAudiobookNfo,
  parseAudiobookOpf,
  splitCredits,
  type AudiobookFileChapterFacts,
  type AudiobookFolderFacts,
  type AudiobookMetadata,
} from '@mediarr/module-audiobooks';
import type { Logger } from '../lib/logger.js';
import type { MediaFileErrorCode, MediaFileAccess } from '../media-files/access.js';
import { MediaFileError } from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import type { FileReader } from '../library-details/reader.js';
import type { FileDetails } from '../library-details/details.js';
import { MAX_DURATION_MS, type ProbeResult } from '../library-details/ffprobe.js';
import type { FileDetailsStore } from '../library-details/store.js';
import type { AudiobookSettingsStore } from './settings.js';
import type { AudiobookBookForReading, AudiobookScanStore } from './store.js';

/**
 * The audiobook read step (M24, issue #405): what the audio files and the
 * sidecars say about a book, folded into it. The grouping (#404) has by
 * then written the books and their files; this reads each book's audio
 * files through the file reader (#605) — a file is probed again only when
 * it is new or changed, judged by its size and modification time, the way
 * the details store already judges — reads the sidecars beside them, and
 * folds every source together in the order the precedence setting names:
 * each source in turn overwrites what the sources before it said, so the
 * last source in the list wins, and the fields a person locks keep their
 * value whatever the fold says (#405).
 *
 * The chapters ride the same fold: the audio files' own — OverDrive
 * markers, embedded chapters or one per file, in #405's order — are the
 * audio-tags source's, and a `metadata.json` sidecar's chapters are its
 * own, so reordering the setting changes which of them wins (#405).
 *
 * A file that cannot be read or probed is reported with a static code and
 * left out — the book goes on with the files around it, and the file is
 * probed again once it changes (#405). One odd book — a sidecar that
 * damages the fold, a row the store refuses — is reported with the book's
 * id and a static code and skipped; the run goes on with the next book
 * (#405 review). A folder that stops answering ends the run instead: a
 * read that may pass later is not settled now, the rule the
 * identification's review set (#687). ffprobe not installed ends the read
 * step with a static code, and the grouping's writes stay.
 */

/**
 * The sidecar files' size cap — the parsers' contract: they are one-pass
 * textual scans, and reading a larger file whole would defeat them (the
 * NFO reader's rule, #640).
 */
export const MAX_SIDECAR_BYTES = 1024 * 1024;

/**
 * The read errors that mean "not now": the folder stopped answering or is
 * busy, and the run is stopped and retried by the next trigger (#687's
 * rule). The rest — a file that is gone, not a file, not readable — means
 * this file has nothing to say, and the book goes on without it.
 */
const STOP_READ_CODES: ReadonlySet<MediaFileErrorCode> = new Set(['folder_unresponsive', 'folder_busy']);

/**
 * One audio file the read step worked on. Null details say the file could
 * not be read or probed this run: it keeps its place in the play order —
 * the numbers its path names stand in — and says nothing about the book
 * until the file changes and the next run probes it again (#405).
 */
interface ProbedAudio {
  /** The audiobook_files row's facts the order and the write work with. */
  file: {
    libraryFileId: string;
    path: string;
    discNumber: number | null;
    trackNumber: number | null;
    /** The stored order a corrected book reads as the order (#408 review). */
    playOrder: number | null;
  };
  details: FileDetails | null;
}

/** What one root folder's read wrote (or would have written). */
export interface AudiobookReadSummary {
  rootFolderId: string;
  /** The books the read step worked on. */
  books: number;
  booksUpdated: number;
  /** Audio files probed because they were new or changed. */
  filesProbed: number;
  /** Audio files whose stored details were still current. */
  filesCached: number;
  /** Audio files that could not be read or probed; a static code is logged per file. */
  filesFailed: number;
  chaptersRewritten: number;
  linksRewritten: number;
  filesUpdated: number;
}

export interface AudiobookReaderDeps {
  store: Pick<AudiobookScanStore, 'loadBooksForReading' | 'applyBookMetadata'>;
  /** The stored file details, for a set of files at once (#605, #405 review). */
  details: Pick<FileDetailsStore, 'files'>;
  /** The reader that probes a file and stores what it found (#605). */
  reader: Pick<FileReader, 'read'>;
  /** The one way to a sidecar file (#604). */
  access: MediaFileAccess;
  settings: Pick<AudiobookSettingsStore, 'get'>;
  logger: Pick<Logger, 'warn'>;
}

export interface AudiobookReader {
  /**
   * Reads every book of a root folder and applies what the sources say.
   * Throws when the folder stops answering mid-run — the next trigger
   * starts it over — and answers with a static code when ffprobe is not
   * installed, leaving the grouping's writes in place.
   */
  readRootFolder(rootFolderId: string, rootPath: string, signal: AbortSignal): Promise<AudiobookReadSummary>;
}

/** The folder names' source: the tokens the folder and file names carry (#404, #405). */
function folderSource(facts: AudiobookFolderFacts): AudiobookMetadata {
  const source = emptyAudiobookMetadata();
  const { parsed } = facts;
  source.title = parsed.title;
  source.subtitle = parsed.subtitle;
  source.asin = parsed.asin;
  // A folder dates its book by a year: the first of the year, #596's
  // convention, the way the grouping seeds it (#404).
  if (parsed.year !== null) {
    source.publishDate = `${parsed.year}-01-01`;
    source.publishPrecision = 'year';
  }
  source.authors = facts.authors;
  source.narrators = parsed.narrators;
  if (facts.series !== null) source.series = { name: facts.series, sequence: parsed.sequence };
  return source;
}

/** The `desc.txt` and `reader.txt` source: a description and a narrator list. */
function txtSource(descTxt: string | null, readerTxt: string | null): AudiobookMetadata {
  const source = emptyAudiobookMetadata();
  if (descTxt !== null) {
    const description = descTxt.trim();
    if (description !== '') source.description = description;
  }
  if (readerTxt !== null) {
    // Only the first line names the narrator(s), the way audiobookshelf
    // reads reader.txt (#405).
    const firstLine = readerTxt.split(/\r?\n/)[0]?.trim() ?? '';
    if (firstLine !== '') source.narrators = splitCredits(firstLine);
  }
  return source;
}

/**
 * Decodes a sidecar's bytes: the UTF-16 byte order marks decide, and a
 * file that carries none is UTF-8 like the rest (#405 review). The mark
 * itself is not text — every decoder here strips it, the way the
 * subtitle reader's does.
 */
function decodeSidecar(bytes: Buffer): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be').decode(bytes);
  }
  // The UTF-8 decoder strips the byte order mark too: `toString('utf8')`
  // leaves it in the text, and a metadata.json that carries one used to
  // reach JSON.parse as damage and lose the whole sidecar (#405 review).
  return new TextDecoder('utf-8').decode(bytes);
}

export function createAudiobookReader(deps: AudiobookReaderDeps): AudiobookReader {
  return { readRootFolder };

  async function readRootFolder(
    rootFolderId: string,
    rootPath: string,
    signal: AbortSignal,
  ): Promise<AudiobookReadSummary> {
    const summary: AudiobookReadSummary = {
      rootFolderId,
      books: 0,
      booksUpdated: 0,
      filesProbed: 0,
      filesCached: 0,
      filesFailed: 0,
      chaptersRewritten: 0,
      linksRewritten: 0,
      filesUpdated: 0,
    };
    const { subtitleFromFolder, metadataPrecedence } = await deps.settings.get();
    const books = await deps.store.loadBooksForReading(rootFolderId);
    try {
      for (const book of books) {
        if (signal.aborted) break;
        try {
          await readBook(book, rootPath, { subtitleFromFolder, metadataPrecedence }, signal, summary);
        } catch (error) {
          // The shutdown ends the run where it stands; what was written
          // stays, and the next trigger starts it over.
          if (signal.aborted) break;
          // ffprobe not installed ends the read step, and a folder that
          // stops answering ends the run (#687's rule): both go through
          // the handler behind this loop.
          if (error instanceof ToolMissingError) throw error;
          if (error instanceof MediaFileError && STOP_READ_CODES.has(error.code)) throw error;
          // One odd book — a sidecar that damages the fold, a row the
          // store refuses — ends nothing: the static code is the report,
          // named with the book's id, and the run goes on with the next
          // book (#405 review).
          const code = error instanceof MediaFileError ? error.code : 'book_read_failed';
          deps.logger.warn({ bookId: book.bookId, code }, 'Audiobook book could not be read');
        }
      }
    } catch (error) {
      // The shutdown ends the run where it stands; what was written stays,
      // and the next trigger starts it over.
      if (signal.aborted) return summary;
      if (error instanceof ToolMissingError) {
        deps.logger.warn(
          { code: error.code },
          'Audiobook metadata cannot be read: ffprobe is not installed',
        );
        return summary;
      }
      throw error;
    }
    return summary;
  }

  /** Reads one book's files and sidecars, folds the sources and applies what changed. */
  async function readBook(
    book: AudiobookBookForReading,
    rootPath: string,
    options: { subtitleFromFolder: boolean; metadataPrecedence: AudiobookMetadataSource[] },
    signal: AbortSignal,
    summary: AudiobookReadSummary,
  ): Promise<void> {
    // With the files that only this scan missed: the player lays out the book
    // by the same ones, and saved places stay right (#418).
    const audio = audiobookTimelineFiles(book.files.filter(({ role }) => role === 'audio'));
    const probed = await probeAudioFiles(book, audio, rootPath, signal, summary);

    // What the folder says, read through the same rules the grouping
    // applied (#404) — its title is also what the per-file chapters'
    // titles avoid, and the fold is not known until the sources run.
    const folderFacts = parseAudiobookFolderPath(
      {
        rootPath,
        // A book that was never scanned has no path; its first audio
        // file's path is the fallback the loose-file rule reads.
        bookPath: book.path ?? `${rootPath}/${audio[0]?.path ?? ''}`,
        audioPaths: audio.map(({ path }) => path),
      },
      { subtitleFromFolder: options.subtitleFromFolder },
    );

    // The play order refined from the tags: the tags' disc and track
    // numbers stand in for the ones the names carry, and the names stay
    // the fallback — read from the file's path, not from its stored row,
    // so a file renamed since the last scan never keeps the numbers an
    // earlier name carried (#405 review). A hand-corrected order is the
    // order (#408 review): the stored play order stands in for the
    // tags' numbers, the tags still refine disc and track, and the book
    // — and the chapters built from it — play in the order that was
    // corrected instead of the one the names and tags guess.
    const namedFiles = probed.map(({ file, details }) => {
      const numbers = parseAudiobookPathNumbers(file.path);
      return {
        file,
        details,
        path: file.path,
        discNumber: details?.tags?.disc ?? numbers.discNumber,
        trackNumber: details?.tags?.track ?? numbers.trackNumber,
        storedPlayOrder: file.playOrder,
      };
    });
    const ordered = book.lockedFields.includes('playOrder')
      ? orderAudiobookFilesByStoredOrder(namedFiles)
      : orderAudiobookFiles(namedFiles);

    const chapterFacts: AudiobookFileChapterFacts[] = ordered.map(({ path, details }) => ({
      path,
      durationMs: details?.durationMs ?? null,
      embedded: details?.chapters ?? null,
      markers: details?.overdriveMarkers ?? null,
      tagTitle: details?.tags?.title ?? null,
    }));
    const fileChapters = mergeAudiobookChapters(chapterFacts, folderFacts.parsed.title);

    const sidecars = findAudiobookSidecars(book.files);
    const [descTxt, readerTxt, metadataJson, opf, nfo] = await Promise.all([
      readSidecar(book.bookId, rootPath, sidecars.descTxt),
      readSidecar(book.bookId, rootPath, sidecars.readerTxt),
      readSidecar(book.bookId, rootPath, sidecars.metadataJson),
      readSidecar(book.bookId, rootPath, sidecars.opf),
      readSidecar(book.bookId, rootPath, sidecars.nfo),
    ]);

    // The first file in play order whose tags say anything carries the
    // audio-tags source, the way audiobookshelf reads the first file's
    // tags (#405); a file that could not be probed says nothing. The
    // files' own chapters ride the same source whether or not any file
    // carries tags: chapters are the files' structure, not their tags
    // (#405).
    const carrier = ordered.find(({ details }) => details !== null && details.tags !== null);
    const carrierTags = carrier?.details?.tags ?? null;
    const audioTags: AudiobookMetadata = {
      ...(carrierTags === null ? emptyAudiobookMetadata() : parseAudiobookAudioTags(carrierTags)),
      chapters: fileChapters,
    };

    const sources = new Map<AudiobookMetadataSource, AudiobookMetadata>([
      ['folder_names', folderSource(folderFacts)],
      ['audio_tags', audioTags],
      ['nfo', nfo === null ? emptyAudiobookMetadata() : parseAudiobookNfo(nfo)],
      ['txt', txtSource(descTxt, readerTxt)],
      ['opf', opf === null ? emptyAudiobookMetadata() : parseAudiobookOpf(opf)],
      [
        'metadata_json',
        metadataJson === null
          ? emptyAudiobookMetadata()
          : (parseAudiobookMetadataJson(metadataJson) ?? emptyAudiobookMetadata()),
      ],
    ]);
    const folded = foldAudiobookMetadata(
      options.metadataPrecedence.map((source) => sources.get(source) ?? emptyAudiobookMetadata()),
    );

    // The book's length: established once every audio file says one; a
    // file the reader could not read leaves the book's length unestablished.
    const durations = ordered.map(({ details }) => details?.durationMs ?? null);
    let durationMs: number | null = null;
    if (durations.length > 0 && durations.every((duration) => duration !== null)) {
      // A book of files that each run near twenty-four days sums past
      // what the integer column holds — the store answers 22003 — so the
      // sum keeps the cap, the way the chapters' times do (#405 review).
      const total = durations.reduce((sum: number, duration) => sum + (duration ?? 0), 0);
      durationMs = Math.min(total, MAX_DURATION_MS);
    }

    summary.books += 1;
    const applied = await deps.store.applyBookMetadata({
      bookId: book.bookId,
      metadata: folded,
      chapters: folded.chapters,
      durationMs,
      files: ordered.map(({ file, discNumber, trackNumber, playOrder }) => ({
        libraryFileId: file.libraryFileId,
        discNumber,
        trackNumber,
        playOrder,
      })),
    });
    if (applied.updated) summary.booksUpdated += 1;
    if (applied.chaptersRewritten) summary.chaptersRewritten += 1;
    if (applied.linksRewritten) summary.linksRewritten += 1;
    if (applied.filesUpdated) summary.filesUpdated += 1;
  }

  /**
   * Probes one book's audio files, one after another: a file whose stored
   * details are still current — the same size and modification time under
   * the same reader version — is not probed again (#405's rule), and a
   * file that cannot be read is reported with a static code and kept, with
   * no details, so one damaged file never stops the book nor its place in
   * the play order (#405). The stored details come in one query for the
   * whole book: asking per file took the read step minutes over a folder
   * of thousands (#405 review).
   */
  async function probeAudioFiles(
    book: AudiobookBookForReading,
    audio: AudiobookBookForReading['files'],
    rootPath: string,
    signal: AbortSignal,
    summary: AudiobookReadSummary,
  ): Promise<ProbedAudio[]> {
    const probed: ProbedAudio[] = [];
    const stored = await deps.details.files(audio.map(({ libraryFileId }) => libraryFileId));
    for (const file of audio) {
      signal.throwIfAborted();
      const row = stored.get(file.libraryFileId) ?? null;
      // The file row went away between the load and this read: the scanner
      // and the grouping sort it out; there is nothing here to read.
      if (row === null) continue;
      let result: ProbeResult;
      if (row.stored !== null) {
        result = row.stored;
        summary.filesCached += 1;
      } else if (file.missingSince !== null) {
        // The scan has just not found it, so there is nothing to probe.
        probed.push({ file, details: null });
        continue;
      } else {
        summary.filesProbed += 1;
        try {
          result = await deps.reader.read(row.file, { background: true, signal });
        } catch (error) {
          if (error instanceof MediaFileError) {
            if (STOP_READ_CODES.has(error.code)) throw error;
            summary.filesFailed += 1;
            deps.logger.warn(
              { bookId: book.bookId, libraryFileId: file.libraryFileId, code: error.code },
              'Audiobook file could not be read',
            );
            probed.push({ file, details: null });
            continue;
          }
          throw error;
        }
      }
      if ('error' in result) {
        // Damaged and the like: the static code is the report, and the
        // file keeps its place with no details until it changes (#405).
        summary.filesFailed += 1;
        deps.logger.warn(
          { bookId: book.bookId, libraryFileId: file.libraryFileId, code: result.error },
          'Audiobook file could not be probed',
        );
        probed.push({ file, details: null });
        continue;
      }
      probed.push({ file, details: result.details });
    }
    return probed;
  }

  /**
   * Reads one sidecar file, capped: a file that is too large, absent, not
   * a file or not readable has no sidecar as far as this book is
   * concerned, and a folder that stops answering ends the run (#687's
   * rule).
   */
  async function readSidecar(
    bookId: string,
    rootPath: string,
    relPath: string | null,
  ): Promise<string | null> {
    if (relPath === null) return null;
    let opened;
    try {
      opened = await deps.access.open(`${rootPath}/${relPath}`);
    } catch (error) {
      if (error instanceof MediaFileError) {
        if (STOP_READ_CODES.has(error.code)) throw error;
        return null;
      }
      throw error;
    }
    try {
      // The size cap is the parsers' contract: reading a larger file whole
      // would defeat their one-pass scans (#640's rule).
      if (opened.size > MAX_SIDECAR_BYTES) {
        deps.logger.warn({ bookId, size: opened.size }, 'Audiobook sidecar is too large to read');
        return null;
      }
      const buffer = Buffer.alloc(opened.size);
      const read = await opened.read(buffer, 0);
      // The tools write some sidecars in UTF-16: the byte order mark
      // decides, and a file without one is UTF-8 like the rest — a UTF-16
      // desc.txt used to reach the parsers as damage and the store as a
      // byte sequence it rejects (#405 review). Postgres text rejects a
      // NUL wherever it lands, whatever the file's encoding carried, so
      // the zero characters come off before the parsers see them.
      return decodeSidecar(buffer.subarray(0, read)).replaceAll('\u0000', '');
    } finally {
      // Not waited for: on a drive that went offline it takes until the
      // drive is back, and would hold up the run and the shutdown with it.
      void opened.close().catch(() => undefined);
    }
  }
}