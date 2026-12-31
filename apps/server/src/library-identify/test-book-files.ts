/* eslint-disable security/detect-non-literal-fs-filename -- paths inside a throwaway temp directory */
/**
 * The book tests' shared pieces (#643, extended by the #707 follow-up):
 * the temp-folder file access, the minimal zip builder, and the OPF texts.
 * book-reader.test.ts reads them through fake and real access; the
 * database-backed book tests in books.test.ts run the real reader over
 * real files, so the builders live here for both (#621's "run it for
 * real" rule — the files on disk are the files the review named).
 */
import { open } from 'node:fs/promises';
import { deflateRawSync } from 'node:zlib';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';

export function enc(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Assembles a minimal zip: local headers, data, the central directory, the EOCD. */
export function buildZip(files: Array<{ name: string; data: Uint8Array; method?: 0 | 8 }>): Uint8Array {
  const built: Array<{
    name: string;
    method: number;
    compressed: Uint8Array;
    localOffset: number;
  }> = [];
  const parts: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const method = file.method ?? 0;
    const compressed =
      method === 8 ? new Uint8Array(deflateRawSync(Buffer.from(file.data))) : file.data;
    const name = enc(file.name);
    const local = new Uint8Array(30 + name.byteLength);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(26, name.byteLength, true);
    local.set(name, 30);
    parts.push(local, compressed);
    built.push({ name: file.name, method, compressed, localOffset: offset });
    offset += local.byteLength + compressed.byteLength;
  }
  const centralOffset = offset;
  const centralParts: Uint8Array[] = [];
  for (const entry of built) {
    const name = enc(entry.name);
    const central = new Uint8Array(46 + name.byteLength);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(10, entry.method, true);
    cv.setUint32(20, entry.compressed.byteLength, true);
    cv.setUint32(28, name.byteLength, true);
    cv.setUint32(42, entry.localOffset, true);
    central.set(name, 46);
    centralParts.push(central);
    offset += central.byteLength;
  }
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, built.length, true);
  ev.setUint16(10, built.length, true);
  ev.setUint32(12, offset - centralOffset, true);
  ev.setUint32(16, centralOffset, true);
  const out = new Uint8Array(offset + 22);
  let at = 0;
  for (const part of [...parts, ...centralParts, eocd]) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}

export function containerXml(opfPath: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="${opfPath}" media-type="application/oebps-package+xml"/></rootfiles></container>`;
}

/** A Calibre-style sidecar OPF: a title and an author, nothing else. */
export function sidecarOpf(title: string, author: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/">
<metadata>
<dc:title>${title}</dc:title>
<dc:creator>${author}</dc:creator>
</metadata>
</package>`;
}

/**
 * An EPUB's package document carrying the given facts — the shape a real
 * EPUB carries them in: the title, the creator, and an optional ISBN the
 * identifier rides as (#621's "run it for real" rule: the database-backed
 * book tests write these files and read them back with the real reader).
 */
export function packageOpf(title: string, author: string, isbn13: string | null = null): string {
  const identifier =
    isbn13 === null ? '' : `\n<dc:identifier opf:scheme="ISBN">${isbn13}</dc:identifier>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<package version="3.0" xmlns="http://www.idpf.org/2007/opf" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:opf="http://www.idpf.org/2007/opf">
<metadata>
<dc:title>${title}</dc:title>
<dc:creator opf:role="aut">${author}</dc:creator>${identifier}
</metadata>
</package>`;
}

/** Assembles the minimal EPUB around a package document text. */
export function buildEpub(opfText: string): Uint8Array {
  return buildZip([
    { name: 'META-INF/container.xml', data: enc(containerXml('OEBPS/content.opf')) },
    { name: 'OEBPS/content.opf', data: enc(opfText) },
    { name: 'mimetype', data: enc('application/epub+zip') },
  ]);
}

/**
 * Opens the stored paths under a temp folder with real file handles —
 * the reader's position reads, sizes and caps run against a real
 * filesystem, over a real FileHandle (#604's OpenMediaFile shape). The
 * stored paths start at `storedRoot`; everything after it lands under
 * `root`. An absent file answers `file_not_found`, as the real access
 * maps ENOENT (#604) — an absent sidecar is an answer, not a crash.
 */
export function diskAccess(root: string, storedRoot: string): MediaFileAccess {
  return {
    resolve: async () => {
      throw new Error('the reader only opens');
    },
    filesBeside: async () => [],
    filesIn: async () => [],
    open: async (storedPath: string) => {
      const relative = storedPath.startsWith(`${storedRoot}/`)
        ? storedPath.slice(storedRoot.length + 1)
        : storedPath;
      let handle;
      try {
        handle = await open(`${root}/${relative}`);
      } catch {
        throw new MediaFileError('file_not_found');
      }
      const stat = await handle.stat();
      return {
        path: relative,
        rootFolderId: 'rf-1',
        size: stat.size,
        modifiedAt: stat.mtime,
        inode: String(stat.ino),
        device: String(stat.dev),
        handle,
        read: async (target: Buffer, position: number) => {
          const { bytesRead } = await handle.read(target, 0, target.length, position);
          return bytesRead;
        },
        close: () => handle.close(),
      } satisfies OpenMediaFile;
    },
  };
}