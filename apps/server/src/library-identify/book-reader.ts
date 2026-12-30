import {
  bookFileStem,
  EPUB_ZIP_LIMITS,
  findEndOfCentralDirectory,
  hasOpfFacts,
  inflateEntry,
  MAX_PDF_SCAN_WINDOW_BYTES,
  parseBookFormat,
  parseCentralDirectory,
  parseContainerXml,
  parseLocalHeader,
  parseOpf,
  parsePdfDetails,
  type BookFileDetails,
  type BookOpfFacts,
  type ZipEntry,
} from '@mediarr/module-books';
import {
  MediaFileError,
  type MediaFileAccess,
  type OpenMediaFile,
} from '../media-files/access.js';
import type { Logger } from '../lib/logger.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';
import { WAITING_READ_CODES } from './nfo-reader.js';

/**
 * Reads what a book file and its sidecar say about the book (M25, issue
 * #643): the EPUB's zip container (META-INF/container.xml → the OPF), a
 * PDF's /Info and XMP details, and the metadata.opf / <stem>.opf sidecars
 * Calibre and the user's own tooling write beside the file. metadata.opf
 * speaks for the folder, not the file: it is read only when the folder
 * holds one book — and files that differ only in their extension are one
 * book (#707 second review, point 1; the movies' movie.nfo keeps its
 * file-count rule, #687) — while <stem>.opf carries the file's own name
 * and is always the file's. MOBI and AZW3 carry no header reader in this
 * slice — the documented decision on identify.ts — and go on with their
 * path, as every format without a reader does.
 *
 * The reads go through the one gate of the process (#604), and every read
 * is capped before it happens: the tail window and the central directory
 * by the zip module's limits, each entry's data by the compressed cap,
 * deflation by maxOutputLength — container.xml by a limit much smaller
 * than an entry's (#643 review: the one file every EPUB carries is the
 * one file a bomb hides behind) — a zip bomb fails as a length error, it
 * never runs to memory (reading/zip.ts owns the checks; this file owns the
 * reads). A sidecar that cannot be read because it is absent has no
 * sidecar as far as identification is concerned; one that cannot be read
 * RIGHT NOW throws, and the file waits for the next run (#687 review's
 * rule, the NFO reader's).
 *
 * A file whose container cannot be parsed — damaged, truncated, or beyond
 * the limits — comes back `unreadable`: the rule records it with its
 * reason and the scan goes on past it (#643). A file with no reader comes
 * back `ok` with no details: the path speaks for it, as it does today. An
 * OPF that parsed but says nothing matchable is no details either (#640's
 * rule) — an EPUB without details goes on with its path.
 */
export interface BookReadResult {
  /** metadata.opf / <stem>.opf beside the file, when one parsed with facts. */
  sidecar: BookFileDetails | null;
  /** The file's own details, when a reader found any. */
  file: BookFileDetails | null;
  /** 'unreadable' when a known ebook format's container could not be parsed. */
  fileStatus: 'ok' | 'unreadable';
}

export type ReadBook = (file: PendingFileRow) => Promise<BookReadResult>;

/** The sidecar OPF size cap: an OPF is metadata — kilobytes, not megabytes. */
const MAX_OPF_SIDECAR_BYTES = 1024 * 1024;

export function createBookReader({
  access,
  logger,
  store,
}: {
  access: MediaFileAccess;
  logger: Pick<Logger, 'warn'>;
  /** Whether the folder holds one book — the metadata.opf rule (#707's). */
  store: Pick<LibraryIdentifyStore, 'isAloneBookInFolder'>;
}): ReadBook {
  return async (row) => {
    const sidecar = await readSidecar(row);
    const format = parseBookFormat(row.path);
    if (format === 'epub') {
      return { sidecar, ...(await readEpub(row)) };
    }
    if (format === 'pdf') {
      return { sidecar, ...(await readPdf(row)) };
    }
    // MOBI, AZW3, FB2 and the rest: no header reader in this slice (#643's
    // documented decision) — the path speaks for the file, as it does today.
    return { sidecar, file: null, fileStatus: 'ok' };
  };

  /**
   * The EPUB's package document, through its zip container: the tail
   * window's end-of-central-directory record, the directory it claims,
   * META-INF/container.xml, and the OPF that document points at. Null at
   * every step that does not add up — no record, a directory that lies, a
   * container or an entry beyond the limits, data that does not inflate —
   * which the caller records as `unreadable`. The walk is bounded work by
   * construction (every read is capped), so no timer is needed.
   */
  async function readEpub(
    row: PendingFileRow,
  ): Promise<{ file: BookFileDetails | null; fileStatus: 'ok' | 'unreadable' }> {
    let opened;
    try {
      opened = await access.open(`${row.rootPath}/${row.path}`);
    } catch (error) {
      if (error instanceof MediaFileError) {
        if (WAITING_READ_CODES.has(error.code)) {
          throw error;
        }
        // The file itself cannot be opened: unreadable — a sidecar that
        // parsed still speaks for it (the rule's gate).
        return { file: null, fileStatus: 'unreadable' };
      }
      throw error;
    }
    try {
      const opfText = await readEpubPackage(opened, row);
      if (opfText === null) {
        return { file: null, fileStatus: 'unreadable' };
      }
      const facts = parseOpf(opfText);
      return { file: hasOpfFacts(facts) ? toDetails(facts) : null, fileStatus: 'ok' };
    } finally {
      // Not waited for: on a drive that went offline it takes until the
      // drive is back, and would hold up the run and the shutdown with it.
      void opened.close().catch(() => undefined);
    }
  }

  /** The OPF text inside an opened EPUB; null when the container cannot be walked. */
  async function readEpubPackage(opened: OpenMediaFile, row: PendingFileRow): Promise<string | null> {
    const size = opened.size;
    const tailSize = Math.min(size, EPUB_ZIP_LIMITS.maxTailBytes);
    const tail = await readAt(opened, tailSize, size - tailSize);
    if (tail === null) {
      return null;
    }
    const directory = findEndOfCentralDirectory(tail);
    if (directory === null) {
      return null;
    }
    // The directory must fit in the file: a record that points past the
    // end is damage or a lie.
    if (directory.centralDirectoryOffset + directory.centralDirectorySize > size) {
      return null;
    }
    const central = await readAt(opened, directory.centralDirectorySize, directory.centralDirectoryOffset);
    if (central === null) {
      return null;
    }
    const entries = parseCentralDirectory(central, {
      entryCount: directory.entryCount,
      fileSize: size,
    });
    if (entries === null) {
      return null;
    }
    const container = entries.find((entry) => entry.name === 'META-INF/container.xml');
    if (container === undefined) {
      return null;
    }
    // The container is a pointer: its own, much smaller cap (#643 review).
    const containerText = await readEntry(
      opened,
      container,
      size,
      row,
      EPUB_ZIP_LIMITS.maxContainerBytes,
    );
    if (containerText === null) {
      return null;
    }
    const opfPath = parseContainerXml(containerText);
    if (opfPath === null) {
      return null;
    }
    // The full-path is relative to the zip's root, the EPUB spec's rule;
    // an entry it does not name is a damaged container.
    const opf = entries.find((entry) => entry.name === opfPath);
    if (opf === undefined) {
      return null;
    }
    return readEntry(opened, opf, size, row, EPUB_ZIP_LIMITS.maxEntryInflatedBytes);
  }

  /**
   * One zip entry's text: its local header, then its data at the offset
   * the header declares, inflated within the limits. The compressed size
   * is the directory's claim, capped before the read — an entry beyond
   * the limits is a bomb or a lie, and is never read, never inflated. The
   * inflated cap is the caller's: the container rides the smaller one
   * (#643 review), the package document the entry's own.
   */
  async function readEntry(
    opened: OpenMediaFile,
    entry: ZipEntry,
    fileSize: number,
    row: PendingFileRow,
    maxInflatedBytes: number,
  ): Promise<string | null> {
    if (entry.localHeaderOffset + 30 > fileSize) {
      return null;
    }
    const local = await readAt(opened, 30, entry.localHeaderOffset);
    if (local === null) {
      return null;
    }
    const header = parseLocalHeader(local);
    if (header === null) {
      return null;
    }
    if (entry.compressedSize > EPUB_ZIP_LIMITS.maxEntryCompressedBytes) {
      logger.warn(
        { libraryFileId: row.id, size: entry.compressedSize },
        'Book zip entry is too large to read',
      );
      return null;
    }
    const dataStart = entry.localHeaderOffset + header.dataStart;
    if (dataStart + entry.compressedSize > fileSize) {
      return null;
    }
    const data = await readAt(opened, entry.compressedSize, dataStart);
    if (data === null) {
      return null;
    }
    const inflated = inflateEntry(data, entry.method, maxInflatedBytes);
    if (inflated === null) {
      return null;
    }
    return new TextDecoder().decode(inflated);
  }

  /**
   * The PDF's details, through two bounded windows — the file's head and
   * tail. A .pdf whose head is not "%PDF-" is damaged, not a PDF without
   * details: `unreadable`, and the scan goes on past it (#643).
   */
  async function readPdf(row: PendingFileRow): Promise<{ file: BookFileDetails | null; fileStatus: 'ok' | 'unreadable' }> {
    let opened;
    try {
      opened = await access.open(`${row.rootPath}/${row.path}`);
    } catch (error) {
      if (error instanceof MediaFileError) {
        if (WAITING_READ_CODES.has(error.code)) {
          throw error;
        }
        return { file: null, fileStatus: 'unreadable' };
      }
      throw error;
    }
    try {
      const windowSize = Math.min(opened.size, MAX_PDF_SCAN_WINDOW_BYTES);
      const head = await readAt(opened, windowSize, 0);
      if (head === null || !isPdf(head)) {
        return { file: null, fileStatus: 'unreadable' };
      }
      const tailPosition = Math.max(0, opened.size - windowSize);
      // A file that fits in one window has no second window to read.
      const tail = tailPosition === 0 ? head : await readAt(opened, windowSize, tailPosition);
      if (tail === null) {
        return { file: null, fileStatus: 'ok' };
      }
      const details = parsePdfDetails(head, tail);
      if (details === null || (details.title === null && details.author === null)) {
        // A PDF without usable details says nothing — the path speaks for
        // the file, as it does today. (details null on a "%PDF-" head
        // cannot happen; the magic check passed — defensive, costs nothing.)
        return { file: null, fileStatus: 'ok' };
      }
      return {
        file: {
          title: details.title,
          authors: details.author === null ? [] : [details.author],
          isbn10: null,
          isbn13: null,
          language: null,
          series: null,
          publisher: null,
          year: null,
          source: 'pdf',
        },
        fileStatus: 'ok',
      };
    } finally {
      void opened.close().catch(() => undefined);
    }
  }

  /**
   * The sidecar OPF beside the file (#643): Calibre's `metadata.opf`
   * first — the issue's own ask — then the user's `<stem>.opf`
   * convention. metadata.opf speaks for the folder, not the file: one
   * beside two books in one folder names both the same book, so it is
   * read only when the folder holds one book — files that differ only in
   * their extension are one book (#707 second review, point 1; the
   * movies' movie.nfo keeps its file-count rule, #687) — <stem>.opf
   * carries the file's own name and is always the file's. An OPF that
   * parsed but says nothing matchable (#640's rule): the next candidate
   * may.
   */
  async function readSidecar(row: PendingFileRow): Promise<BookFileDetails | null> {
    const cut = row.path.lastIndexOf('/');
    const dir = cut === -1 ? '' : row.path.slice(0, cut);
    // The stem is the file's own name with ITS extension off — the movies
    // module's baseStem only cuts video extensions, so ebook files would
    // keep theirs and the "<stem>.opf" candidate would never resolve.
    const fileName = cut === -1 ? row.path : row.path.slice(cut + 1);
    const dot = fileName.lastIndexOf('.');
    const stem = dot > 0 ? fileName.slice(0, dot) : fileName;
    const alone = await store.isAloneBookInFolder(row);
    // "Dune.kepub.epub" has its own "Dune.kepub.opf" first, then the
    // "Dune.opf" of the book it is a format of.
    const names = new Set([
      ...(alone ? ['metadata.opf'] : []),
      `${stem}.opf`,
      `${bookFileStem(row.path)}.opf`,
    ]);
    const candidates = [...names].map((name) => (dir === '' ? name : `${dir}/${name}`));
    for (const candidate of candidates) {
      const text = await readSidecarText(row, candidate);
      if (text === null) {
        continue;
      }
      const facts = parseOpf(text);
      if (hasOpfFacts(facts)) {
        return toDetails(facts);
      }
    }
    return null;
  }

  /** The sidecar's content; null when there is none. Throws when it cannot be read right now. */
  async function readSidecarText(row: PendingFileRow, path: string): Promise<string | null> {
    let opened;
    try {
      opened = await access.open(`${row.rootPath}/${path}`);
    } catch (error) {
      if (error instanceof MediaFileError) {
        if (WAITING_READ_CODES.has(error.code)) {
          throw error;
        }
        // Absent, not a file, not readable: no sidecar — the file goes on
        // with its own container and its path.
        return null;
      }
      throw error;
    }
    try {
      if (opened.size > MAX_OPF_SIDECAR_BYTES) {
        logger.warn(
          { libraryFileId: row.id, size: opened.size },
          'Book sidecar OPF is too large to read',
        );
        return null;
      }
      const buffer = Buffer.alloc(opened.size);
      const read = await opened.read(buffer, 0);
      return buffer.subarray(0, read).toString('utf8');
    } finally {
      void opened.close().catch(() => undefined);
    }
  }
}

/**
 * The bytes at a position, or null when the read runs past the file's end
 * — damage, never a short read passed off as whole. Zero-length reads are
 * legitimate (an empty entry), and answer empty.
 */
async function readAt(
  opened: OpenMediaFile,
  length: number,
  position: number,
): Promise<Uint8Array | null> {
  if (length === 0) {
    return Buffer.alloc(0);
  }
  if (position < 0 || position + length > opened.size) {
    return null;
  }
  const buffer = Buffer.alloc(length);
  const read = await opened.read(buffer, position);
  return read === length ? buffer : null;
}

function isPdf(head: Uint8Array): boolean {
  return (
    head.length >= 5 &&
    head[0] === 0x25 &&
    head[1] === 0x50 &&
    head[2] === 0x44 &&
    head[3] === 0x46 &&
    head[4] === 0x2d
  );
}

function toDetails(facts: BookOpfFacts): BookFileDetails {
  return { ...facts, source: 'opf' };
}