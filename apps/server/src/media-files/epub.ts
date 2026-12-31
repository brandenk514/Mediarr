import {
  EPUB_ZIP_LIMITS,
  findEndOfCentralDirectory,
  inflateEntry,
  parseCentralDirectory,
  parseContainerXml,
  parseLocalHeader,
} from '@mediarr/module-books';
import type { OpenMediaFile } from './access.js';

/**
 * Walks the zip of an EPUB, for what identification (#643) and the covers
 * (#644) read from it. Every read is capped before it happens, and so is what
 * an entry inflates to: see EPUB_ZIP_LIMITS.
 */
export interface Epub {
  /** Where the package document is in the zip; its links are relative to it. */
  opfPath: string;
  opfText: string;
  /** The content of another entry; null when there is none, or it is damaged or too large. */
  read(name: string, maxBytes: number): Promise<Uint8Array | null>;
}

/** Null at every step that does not add up: the file is damaged, or no EPUB. */
export async function openEpub(
  file: Pick<OpenMediaFile, 'size' | 'read'>,
  onTooLarge: (size: number) => void = () => undefined,
): Promise<Epub | null> {
  const { size } = file;
  const tailSize = Math.min(size, EPUB_ZIP_LIMITS.maxTailBytes);
  const tail = await readAt(file, tailSize, size - tailSize);
  const directory = tail && findEndOfCentralDirectory(tail);
  // A directory that points past the end of the file is damage or a lie.
  if (!directory || directory.centralDirectoryOffset + directory.centralDirectorySize > size) {
    return null;
  }
  const central = await readAt(
    file,
    directory.centralDirectorySize,
    directory.centralDirectoryOffset,
  );
  const entries =
    central && parseCentralDirectory(central, { entryCount: directory.entryCount, fileSize: size });
  if (!entries) return null;

  /** The compressed size is the directory's claim: past the limit, nothing is read. */
  async function read(name: string, maxCompressed: number, maxInflated: number) {
    const entry = entries!.find((candidate) => candidate.name === name);
    if (entry === undefined || entry.localHeaderOffset + 30 > size) return null;
    const local = await readAt(file, 30, entry.localHeaderOffset);
    const header = local && parseLocalHeader(local);
    if (!header) return null;
    if (entry.compressedSize > maxCompressed) {
      onTooLarge(entry.compressedSize);
      return null;
    }
    const data = await readAt(
      file,
      entry.compressedSize,
      entry.localHeaderOffset + header.dataStart,
    );
    return data && inflateEntry(data, entry.method, maxInflated);
  }

  const { maxEntryCompressedBytes, maxEntryInflatedBytes, maxContainerBytes } = EPUB_ZIP_LIMITS;
  const readText = async (name: string, maxInflated: number) => {
    const data = await read(name, maxEntryCompressedBytes, maxInflated);
    return data && new TextDecoder().decode(data);
  };
  // The container only points at the package: its own, much smaller limit (#643 review).
  const container = await readText('META-INF/container.xml', maxContainerBytes);
  const opfPath = container === null ? null : parseContainerXml(container);
  const opfText = opfPath === null ? null : await readText(opfPath, maxEntryInflatedBytes);
  if (opfPath === null || opfText === null) return null;
  return { opfPath, opfText, read: (name, maxBytes) => read(name, maxBytes, maxBytes) };
}

/**
 * The bytes at a position, or null when they run past the end of the file:
 * a short read is damage and never passed off as whole.
 */
export async function readAt(
  file: Pick<OpenMediaFile, 'size' | 'read'>,
  length: number,
  position: number,
): Promise<Uint8Array | null> {
  if (length === 0) return Buffer.alloc(0);
  if (position < 0 || position + length > file.size) return null;
  const buffer = Buffer.alloc(length);
  return (await file.read(buffer, position)) === length ? buffer : null;
}
