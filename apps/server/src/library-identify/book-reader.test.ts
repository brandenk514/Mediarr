import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EPUB_ZIP_LIMITS, MAX_PDF_SCAN_WINDOW_BYTES } from '@mediarr/module-books';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';
import type { Logger } from '../lib/logger.js';
import type { LibraryIdentifyStore, PendingFileRow } from './store.js';
import { createBookReader } from './book-reader.js';
import { buildZip, containerXml, diskAccess, enc, sidecarOpf } from './test-book-files.js';

/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */

/**
 * The book reader (M25, issue #643): the EPUB's zip container walked to
 * its package document, the PDF's two bounded windows, and the metadata.opf
 * / <stem>.opf sidecars — with the limits the issue names: a zip bomb fails
 * as a length error, an entry beyond the caps is never read, and a file
 * whose container cannot be walked comes back `unreadable` while a sidecar
 * that parsed still speaks for it. The reads go through the access, so the
 * fake stands in for the gate and the root-folder checks (#604).
 */

const ROOT = '/media/books';

function bookIn(path: string): PendingFileRow {
  return {
    id: 'lf-1',
    rootFolderId: 'rf-1',
    rootPath: ROOT,
    module: 'books',
    path,
    state: 'new',
    reason: null,
    firstSeenAt: new Date(0),
    candidates: null,
    chosen: null,
  };
}

function fakeFileBytes(bytes: Uint8Array, overrides: Partial<OpenMediaFile> = {}): OpenMediaFile {
  const buffer = Buffer.from(bytes);
  return {
    path: '/fake',
    rootFolderId: 'rf-1',
    size: buffer.length,
    modifiedAt: new Date(),
    inode: '1',
    device: '1',
    handle: {} as OpenMediaFile['handle'],
    read: vi.fn(async (target: Buffer, position: number) => {
      const count = Math.min(target.length, buffer.length - position);
      if (count <= 0) {
        return 0;
      }
      buffer.copy(target, 0, position, position + count);
      return count;
    }),
    close: vi.fn(async () => undefined),
    ...overrides,
  };
}

function fakeAccess(files: Map<string, OpenMediaFile | MediaFileError>): MediaFileAccess {
  return {
    resolve: async () => {
      throw new Error('the reader only opens');
    },
    open: async (storedPath: string) => {
      const found = files.get(storedPath);
      if (found === undefined) {
        throw new MediaFileError('file_not_found');
      }
      if (found instanceof MediaFileError) {
        throw found;
      }
      return found;
    },
    filesBeside: async () => [],
    filesIn: async () => [],
  };
}

/** A stand-in store answering whether the folder holds one book (#707 second review's rule). */
function oneBookInFolder(alone: boolean) {
  return { isAloneBookInFolder: vi.fn(async () => alone) };
}

function readerFor(
  access: MediaFileAccess,
  warn: ReturnType<typeof vi.fn>,
  store: Pick<LibraryIdentifyStore, 'isAloneBookInFolder'> = oneBookInFolder(true),
) {
  return createBookReader({
    access,
    logger: { warn } as unknown as Pick<Logger, 'warn'>,
    store,
  });
}


function patchU32(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  new DataView(copy.buffer).setUint32(at, value, true);
  return copy;
}

/** The first file of a built zip: its central record starts at the directory's start. */
function firstCentralOffset(zip: Uint8Array): number {
  return new DataView(zip.buffer).getUint32(zip.byteLength - 6, true);
}

function epubZip(opfMethod: 0 | 8 = 8, containerPath = 'OEBPS/content.opf'): Uint8Array {
  return buildZip([
    { name: 'META-INF/container.xml', data: enc(containerXml(containerPath)) },
    { name: 'OEBPS/content.opf', data: enc(OPF), method: opfMethod },
    { name: 'mimetype', data: enc('application/epub+zip') },
  ]);
}

const OPF = `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<metadata>
<dc:title>Dune</dc:title>
<dc:creator opf:role="aut">Frank Herbert</dc:creator>
<dc:identifier opf:scheme="ISBN">978-0441013593</dc:identifier>
<dc:language>en</dc:language>
<dc:publisher>Ace Books</dc:publisher>
<dc:date>1965</dc:date>
</metadata>
</package>`;

const DUNE_EPUB_DETAILS = {
  title: 'Dune',
  authors: ['Frank Herbert'],
  isbn10: null,
  isbn13: '9780441013593',
  language: 'en',
  series: null,
  publisher: 'Ace Books',
  year: 1965,
  source: 'opf',
};

function sidecarDetails(title: string, author: string) {
  return {
    title,
    authors: [author],
    isbn10: null,
    isbn13: null,
    language: null,
    series: null,
    publisher: null,
    year: null,
    source: 'opf',
  };
}

// The /Info object the trailer names — the only place a title is read from
// (#643 review: /Title is also a bookmark's key).
const PDF_INFO =
  '%PDF-1.4\n1 0 obj\n<< /Title (Dune) /Author (Frank Herbert) >>\nendobj\ntrailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n';
const PDF_SILENT = '%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n';
const DUNE_PDF_DETAILS = {
  title: 'Dune',
  authors: ['Frank Herbert'],
  isbn10: null,
  isbn13: null,
  language: null,
  series: null,
  publisher: null,
  year: null,
  source: 'pdf',
};

describe('createBookReader — the EPUB container', () => {
  it('reads the package document through the container', async () => {
    const zip = epubZip(8);
    const warn = vi.fn();
    const reader = readerFor(
      fakeAccess(
        new Map([[`${ROOT}/Frank Herbert/Dune - Frank Herbert.epub`, fakeFileBytes(zip)]]),
      ),
      warn,
    );
    const result = await reader(bookIn('Frank Herbert/Dune - Frank Herbert.epub'));
    expect(result).toEqual({
      sidecar: null,
      file: DUNE_EPUB_DETAILS,
      fileStatus: 'ok',
    });
    expect(warn).not.toHaveBeenCalled();
  });

  it('reads a stored package document too', async () => {
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(epubZip(0))]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result.file).toEqual(DUNE_EPUB_DETAILS);
    expect(result.fileStatus).toBe('ok');
  });

  it('records a file whose zip has no end record as unreadable', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(enc('PK\u0003\u0004not a zip at all'))]]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
  });

  it('refuses a central directory that points past the file', async () => {
    const zip = epubZip();
    // The EOCD's central-directory offset sits at size - 6: point it at the
    // file's end and the directory it claims does not fit in the file —
    // damage or a lie, never read.
    const lying = patchU32(zip, zip.byteLength - 6, zip.byteLength);
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(lying)]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
  });

  it('refuses a container the package document does not name', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(epubZip(8, 'OEBPS/missing.opf'))]]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
  });

  it('refuses an entry that claims more than the compressed cap', async () => {
    const zip = epubZip();
    // The container entry is the zip's first file: its central record's
    // compressed size sits at the directory's start + 20.
    const lying = patchU32(
      zip,
      firstCentralOffset(zip) + 20,
      EPUB_ZIP_LIMITS.maxEntryCompressedBytes + 1,
    );
    const warn = vi.fn();
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(lying)]])),
      warn,
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
    expect(warn).toHaveBeenCalledWith(
      { libraryFileId: 'lf-1', size: EPUB_ZIP_LIMITS.maxEntryCompressedBytes + 1 },
      'Book zip entry is too large to read',
    );
  });

  it('answers ok with no details when the OPF says nothing matchable', async () => {
    const silent = buildZip([
      { name: 'META-INF/container.xml', data: enc(containerXml('OEBPS/content.opf')) },
      {
        name: 'OEBPS/content.opf',
        data: enc(
          '<?xml version="1.0" encoding="UTF-8"?>\n<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:language>en</dc:language></metadata></package>',
        ),
        method: 8,
      },
    ]);
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.epub`, fakeFileBytes(silent)]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'ok' });
  });

  it('keeps a sidecar that parsed when the container is damaged', async () => {
    const warn = vi.fn();
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(enc(sidecarOpf('Sidecar Dune', 'Someone')))],
          [`${ROOT}/Dune.epub`, fakeFileBytes(enc('PK\u0003\u0004damaged'))],
        ]),
      ),
      warn,
    );
    const result = await reader(bookIn('Dune.epub'));
    // The sidecar speaks for the damaged file (#643 step 2's evidence).
    expect(result).toEqual({
      sidecar: sidecarDetails('Sidecar Dune', 'Someone'),
      file: null,
      fileStatus: 'unreadable',
    });
  });
});

describe('createBookReader — the PDF windows', () => {
  it('reads the /Info details from the head window', async () => {
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, fakeFileBytes(enc(PDF_INFO))]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: DUNE_PDF_DETAILS, fileStatus: 'ok' });
  });

  it('does not read a /Title no trailer names', async () => {
    // #643 review: /Title is also a bookmark's key — a window full of
    // bookmarks must not name the title. Only the object the trailer
    // points at (here object 2, with no /Title) answers for it.
    const pdf =
      '%PDF-1.4\n' +
      '1 0 obj\n<< /Title (Bookmarked Chapter) /Parent 3 0 R >>\nendobj\n' +
      '2 0 obj\n<< /Author (Frank Herbert) >>\nendobj\n' +
      'trailer\n<< /Size 3 /Info 2 0 R >>\nstartxref\n0\n%%EOF\n';
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, fakeFileBytes(enc(pdf))]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({
      sidecar: null,
      file: { ...DUNE_PDF_DETAILS, title: null },
      fileStatus: 'ok',
    });
  });

  it('records a .pdf that is not a PDF as unreadable', async () => {
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, fakeFileBytes(enc('PK\u0003\u0004junk'))]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
  });

  it('answers ok with no details for a PDF that says nothing', async () => {
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, fakeFileBytes(enc(PDF_SILENT))]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'ok' });
  });

  it('reads the tail window of a file beyond one window', async () => {
    // Beyond the cap: the head window carries the magic, the tail the /Info
    // object and the trailer that names it — two bounded reads, never the
    // whole file.
    const tail =
      '1 0 obj\n<< /Title (Dune) /Author (Frank Herbert) >>\nendobj\ntrailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n';
    const total = MAX_PDF_SCAN_WINDOW_BYTES + 65_536;
    const bytes = new Uint8Array(total);
    bytes.set(enc('%PDF-1.4\n'), 0);
    const tailBytes = enc(tail);
    bytes.set(tailBytes, total - tailBytes.byteLength);
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, fakeFileBytes(bytes)]])),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: DUNE_PDF_DETAILS, fileStatus: 'ok' });
  });

  it('keeps the sidecar beside the file details', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(enc(sidecarOpf('Sidecar Dune', 'Someone')))],
          [`${ROOT}/Dune.pdf`, fakeFileBytes(enc(PDF_INFO))],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({
      sidecar: sidecarDetails('Sidecar Dune', 'Someone'),
      file: DUNE_PDF_DETAILS,
      fileStatus: 'ok',
    });
  });
});

describe('createBookReader — the formats without a reader', () => {
  it.each([
    'Dune - Frank Herbert.mobi',
    'Dune - Frank Herbert.azw3',
    'Dune - Frank Herbert.azw',
    'Dune - Frank Herbert.fb2',
    'Dune - Frank Herbert.txt',
  ])('leaves %s to its path', async (path) => {
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/${path}`, fakeFileBytes(enc('whatever'))]])),
      vi.fn(),
    );
    const result = await reader(bookIn(path));
    // The documented decision on identify.ts (#643): no header reader in
    // this slice — the path speaks for the file, as it does today.
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'ok' });
  });
});

describe('createBookReader — the sidecars', () => {
  it('reads the metadata.opf beside the file', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [
            `${ROOT}/Frank Herbert/metadata.opf`,
            fakeFileBytes(enc(sidecarOpf('Sidecar Dune', 'Someone'))),
          ],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Frank Herbert/Dune - Frank Herbert.mobi'));
    expect(result).toEqual({
      sidecar: sidecarDetails('Sidecar Dune', 'Someone'),
      file: null,
      fileStatus: 'ok',
    });
  });

  it('reads the sidecars of a file sitting at the root', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(enc(sidecarOpf('Root Sidecar', 'Rooter')))],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    expect(result.sidecar).toEqual(sidecarDetails('Root Sidecar', 'Rooter'));
  });

  it('falls back to the stem sidecar', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/Dune - Frank Herbert.opf`, fakeFileBytes(enc(sidecarOpf('Stem Sidecar', 'Stemmer')))],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    expect(result.sidecar).toEqual(sidecarDetails('Stem Sidecar', 'Stemmer'));
  });

  it("reads a Kobo file's own sidecar before the one of the book beside it", async () => {
    const own = [`${ROOT}/Dune.kepub.opf`, fakeFileBytes(enc(sidecarOpf('Kobo', 'Own')))] as const;
    const book = [`${ROOT}/Dune.opf`, fakeFileBytes(enc(sidecarOpf('Book', 'Shared')))] as const;
    const read = async (files: Map<string, OpenMediaFile>) => {
      const reader = readerFor(fakeAccess(files), vi.fn(), oneBookInFolder(false));
      return (await reader(bookIn('Dune.kepub.epub'))).sidecar;
    };
    expect(await read(new Map([own, book]))).toEqual(sidecarDetails('Kobo', 'Own'));
    expect(await read(new Map([book]))).toEqual(sidecarDetails('Book', 'Shared'));
  });

  it('prefers metadata.opf over the stem sidecar', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(enc(sidecarOpf('From Metadata', 'First')))],
          [`${ROOT}/Dune - Frank Herbert.opf`, fakeFileBytes(enc(sidecarOpf('From Stem', 'Second')))],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    expect(result.sidecar).toEqual(sidecarDetails('From Metadata', 'First'));
  });

  it('skips metadata.opf when the folder holds more than one book', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(enc(sidecarOpf('Folder Sidecar', 'First')))],
          [
            `${ROOT}/Dune - Frank Herbert.opf`,
            fakeFileBytes(enc(sidecarOpf('Stem Sidecar', 'Second'))),
          ],
        ]),
      ),
      vi.fn(),
      oneBookInFolder(false),
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    // #643 review (#687's movie.nfo rule), as extended by #707 second
    // review: one metadata.opf names every book in its folder, so it is
    // read only when the folder holds one book — files that differ only
    // in their extension are one book; the stem sidecar carries the
    // file's own name and always is.
    expect(result.sidecar).toEqual(sidecarDetails('Stem Sidecar', 'Second'));
  });

  it('asks whether the folder holds one book before reading sidecars', async () => {
    const store = oneBookInFolder(true);
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune - Frank Herbert.mobi`, fakeFileBytes(enc('whatever'))]])),
      vi.fn(),
      store,
    );
    const row = bookIn('Dune - Frank Herbert.mobi');
    await reader(row);
    expect(store.isAloneBookInFolder).toHaveBeenCalledWith(row);
  });

  it('goes past a sidecar that says nothing to the next', async () => {
    const reader = readerFor(
      fakeAccess(
        new Map([
          [
            `${ROOT}/metadata.opf`,
            fakeFileBytes(
              enc(
                '<?xml version="1.0" encoding="UTF-8"?>\n<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:language>en</dc:language></metadata></package>',
              ),
            ),
          ],
          [`${ROOT}/Dune - Frank Herbert.opf`, fakeFileBytes(enc(sidecarOpf('Stem Sidecar', 'Stemmer')))],
        ]),
      ),
      vi.fn(),
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    // #640's rule: an OPF that parsed but says nothing matchable is no
    // sidecar — the next candidate may.
    expect(result.sidecar).toEqual(sidecarDetails('Stem Sidecar', 'Stemmer'));
  });

  it('caps the sidecar read', async () => {
    const warn = vi.fn();
    const reader = readerFor(
      fakeAccess(
        new Map([
          [`${ROOT}/metadata.opf`, fakeFileBytes(new Uint8Array(1024 * 1024 + 1))],
        ]),
      ),
      warn,
    );
    const result = await reader(bookIn('Dune - Frank Herbert.mobi'));
    // An OPF is metadata — kilobytes, not megabytes (#643's cap).
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'ok' });
    expect(warn).toHaveBeenCalledWith(
      { libraryFileId: 'lf-1', size: 1024 * 1024 + 1 },
      'Book sidecar OPF is too large to read',
    );
  });

  it('waits when the sidecar cannot be read right now', async () => {
    const busy = new MediaFileError('folder_busy');
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/metadata.opf`, busy]])),
      vi.fn(),
    );
    // #687 review's rule: a sidecar that cannot be read NOW is not "no
    // sidecar" — the file waits for the next run.
    await expect(reader(bookIn('Dune - Frank Herbert.mobi'))).rejects.toBe(busy);
  });
});

describe('createBookReader — the waits and the holes', () => {
  it.each(['folder_unresponsive', 'folder_busy', 'file_io_error'] as const)(
    'waits when the file cannot be opened right now (%s)',
    async (code) => {
      const busy = new MediaFileError(code);
      const reader = readerFor(
        fakeAccess(new Map([[`${ROOT}/Dune.epub`, busy]])),
        vi.fn(),
      );
      await expect(reader(bookIn('Dune.epub'))).rejects.toBe(busy);
    },
  );

  it('waits when a PDF cannot be opened right now', async () => {
    const busy = new MediaFileError('folder_unresponsive');
    const reader = readerFor(
      fakeAccess(new Map([[`${ROOT}/Dune.pdf`, busy]])),
      vi.fn(),
    );
    await expect(reader(bookIn('Dune.pdf'))).rejects.toBe(busy);
  });

  it.each(['file_not_found', 'file_not_readable', 'not_a_file', 'file_outside_root_folder'] as const)(
    'records the file as unreadable when it cannot be opened (%s)',
    async (code) => {
      const error = new MediaFileError(code);
      const reader = readerFor(
        fakeAccess(new Map([[`${ROOT}/Dune.epub`, error]])),
        vi.fn(),
      );
      // The file itself cannot be opened: unreadable — a sidecar that
      // parsed would still speak for it (the rule's gate).
      const result = await reader(bookIn('Dune.epub'));
      expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'unreadable' });
    },
  );
});

describe('createBookReader — real files on disk', () => {
  // The fakes above serve bytes from memory; these write the same files to
  // a temp folder and read them back through node:fs — the reader's
  // position reads, sizes and caps run against a real filesystem, over a
  // real FileHandle (#604's OpenMediaFile shape).
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'mediarr-book-reader-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('reads an EPUB written to the folder', async () => {
    await writeFile(path.join(dir, 'Dune.epub'), epubZip(8));
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const result = await reader(bookIn('Dune.epub'));
    expect(result).toEqual({ sidecar: null, file: DUNE_EPUB_DETAILS, fileStatus: 'ok' });
  });

  it('reads a PDF written to the folder', async () => {
    await writeFile(path.join(dir, 'Dune.pdf'), enc(PDF_INFO));
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: DUNE_PDF_DETAILS, fileStatus: 'ok' });
  });

  it('reads the tail window of a PDF beyond one window on disk', async () => {
    // Beyond the cap on a real filesystem: the position reads near the
    // file's end must come back whole or not at all.
    const tail =
      '1 0 obj\n<< /Title (Dune) /Author (Frank Herbert) >>\nendobj\ntrailer\n<< /Size 2 /Info 1 0 R >>\nstartxref\n0\n%%EOF\n';
    const total = MAX_PDF_SCAN_WINDOW_BYTES + 65_536;
    const bytes = new Uint8Array(total);
    bytes.set(enc('%PDF-1.4\n'), 0);
    const tailBytes = enc(tail);
    bytes.set(tailBytes, total - tailBytes.byteLength);
    await writeFile(path.join(dir, 'Dune.pdf'), bytes);
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: DUNE_PDF_DETAILS, fileStatus: 'ok' });
  });

  it('reads the metadata.opf beside a file on disk', async () => {
    await writeFile(path.join(dir, 'metadata.opf'), enc(sidecarOpf('Sidecar Dune', 'Someone')));
    await writeFile(path.join(dir, 'Dune.mobi'), enc('whatever'));
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const result = await reader(bookIn('Dune.mobi'));
    expect(result).toEqual({
      sidecar: sidecarDetails('Sidecar Dune', 'Someone'),
      file: null,
      fileStatus: 'ok',
    });
  });

  it('leaves metadata.opf unread when the folder holds another book on disk', async () => {
    await writeFile(path.join(dir, 'metadata.opf'), enc(sidecarOpf('Folder Sidecar', 'First')));
    await writeFile(path.join(dir, 'Dune.mobi'), enc('whatever'));
    await writeFile(path.join(dir, 'Other.mobi'), enc('whatever'));
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn(), oneBookInFolder(false));
    const result = await reader(bookIn('Dune.mobi'));
    // The folder holds two books: the shared metadata.opf is not read
    // (#643 review), and there is no stem sidecar — no details at all.
    expect(result).toEqual({ sidecar: null, file: null, fileStatus: 'ok' });
  });

  it('reads the metadata.opf of a folder holding one book in several formats', async () => {
    // #707 second review, point 1: Calibre keeps every format of a book in
    // one folder — the files differ only in their extension, and the
    // shared metadata.opf speaks for the book. The store's stem check
    // answers "one book" for such a folder (store.test.ts); here the
    // reader shows what that answer unlocks, over real files.
    await writeFile(path.join(dir, 'Dune.epub'), epubZip(8));
    await writeFile(path.join(dir, 'Dune.mobi'), enc('MOBI'));
    await writeFile(path.join(dir, 'metadata.opf'), enc(sidecarOpf('Dune', 'Frank Herbert')));
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const mobi = await reader(bookIn('Dune.mobi'));
    expect(mobi).toEqual({
      sidecar: sidecarDetails('Dune', 'Frank Herbert'),
      file: null,
      fileStatus: 'ok',
    });
    const epub = await reader(bookIn('Dune.epub'));
    expect(epub.sidecar).toEqual(sidecarDetails('Dune', 'Frank Herbert'));
    // The EPUB's own container still speaks beside the sidecar.
    expect(epub.file).toEqual(DUNE_EPUB_DETAILS);
  });

  it('reads the head trailer of a linearized PDF beyond one window on disk', async () => {
    // #707 second review, point 4: saved for fast web view, a linearized
    // PDF carries its /Info-naming trailer at the file's START. The file
    // is beyond one scan window, so the tail window holds a cross-
    // reference that names no /Info — the head window's gets the turn,
    // and the title is read instead of falling to the path's name.
    const head =
      '%PDF-1.4\n1 0 obj\n<< /Title (Dune) /Author (Frank Herbert) >>\nendobj\n' +
      'trailer\n<< /Size 2 /Info 1 0 R >>\n';
    const tail = 'xref\ntrailer\n<< /Size 2 >>\nstartxref\n0\n%%EOF\n';
    const total = MAX_PDF_SCAN_WINDOW_BYTES + 65_536;
    const bytes = new Uint8Array(total);
    const headBytes = enc(head);
    const tailBytes = enc(tail);
    bytes.set(headBytes, 0);
    // Padding that carries no keyword: the windows' scans find nothing in it.
    bytes.fill(0x20, headBytes.byteLength, total - tailBytes.byteLength);
    bytes.set(tailBytes, total - tailBytes.byteLength);
    await writeFile(path.join(dir, 'Dune.pdf'), bytes);
    const reader = readerFor(diskAccess(dir, ROOT), vi.fn());
    const result = await reader(bookIn('Dune.pdf'));
    expect(result).toEqual({ sidecar: null, file: DUNE_PDF_DETAILS, fileStatus: 'ok' });
  });
});