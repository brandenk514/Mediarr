/**
 * The ZIP container of an EPUB (M25, issue #643), hand-rolled: the repo
 * adds no dependency for it, and the reader only ever walks to two
 * entries — META-INF/container.xml and the OPF it points at. Every
 * function here is pure over the bytes the server's reader has read, so
 * the limits are the contract: the reader caps what it reads (a tail
 * window for the end-of-central-directory record, the central directory,
 * and each entry's data), and this module checks what those bytes say —
 * signatures, counts and offsets against the file size.
 *
 * A zip bomb is bounded three ways: the entry count the directory claims,
 * the per-entry size caps, and deflation bounded by maxOutputLength — an
 * entry that inflates past its cap fails as a length error, it never runs
 * to memory. The walk is bounded by the entry count and the directory's
 * own byte length, so no timer is needed: every read is capped, and
 * capped reads are bounded work.
 *
 * Zip64 is refused: no EPUB a library holds needs it, and a bomb may use
 * the 64-bit markers to hide a size the 32-bit fields under-report. The
 * CRC is not checked: damaged deflate data fails to inflate, and both
 * damaged shapes #643 names (a truncated file, a bomb) fail here.
 */

import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  /** The end-of-central-directory record plus at most a 65535-byte comment. */
  maxTailBytes: number;
  /** The central directory itself, bytes. */
  maxCentralDirectoryBytes: number;
  /** Entries the directory may claim — a walk beyond this is a lie or a bomb. */
  maxEntries: number;
  /** One entry's compressed data, bytes. */
  maxEntryCompressedBytes: number;
  /** One entry's inflated data, bytes — an OPF is metadata: kilobytes. */
  maxEntryInflatedBytes: number;
  /**
   * META-INF/container.xml's inflated data, bytes (#643 review): the
   * container is a pointer — a few hundred bytes in every real EPUB —
   * and a much smaller limit than an entry's, so a bomb cannot hide
   * behind the one file every EPUB is expected to carry.
   */
  maxContainerBytes: number;
}

export const EPUB_ZIP_LIMITS: ZipLimits = {
  maxTailBytes: 65_557,
  maxCentralDirectoryBytes: 4 * 1024 * 1024,
  maxEntries: 20_000,
  maxEntryCompressedBytes: 8 * 1024 * 1024,
  maxEntryInflatedBytes: 4 * 1024 * 1024,
  maxContainerBytes: 64 * 1024,
};

export interface ZipEntry {
  /** The entry name as the directory spells it; matching is exact. */
  name: string;
  /** 0 = stored, 8 = deflated; any other method is unsupported, never guessed. */
  method: number;
  /** The directory's claim — the reader caps its read of the entry with it. */
  compressedSize: number;
  /** Where the entry's local header sits in the file. */
  localHeaderOffset: number;
}

const EOCD_SIGNATURE = 0x06054b50; // "PK\x05\x06", little-endian
const CENTRAL_SIGNATURE = 0x02014b50; // "PK\x01\x02"
const LOCAL_SIGNATURE = 0x04034b50; // "PK\x03\x04"

function readU16le(bytes: Uint8Array, offset: number): number {
  // eslint-disable-next-line security/detect-object-injection -- walk position within the capped window the caller read, never input
  return (bytes[offset] ?? 0) | ((bytes[offset + 1] ?? 0) << 8);
}

function readU32le(bytes: Uint8Array, offset: number): number {
  return (
    // eslint-disable-next-line security/detect-object-injection -- walk position within the capped window the caller read, never input
    ((bytes[offset] ?? 0) |
      ((bytes[offset + 1] ?? 0) << 8) |
      ((bytes[offset + 2] ?? 0) << 16) |
      ((bytes[offset + 3] ?? 0) << 24)) >>>
    0
  );
}

/**
 * The end-of-central-directory record, found by scanning the tail window
 * backwards. Resolves the directory's claimed size, offset and entry
 * count, or null: no record in the window, a record whose comment runs
 * past the window's end (a false signature inside a comment), a
 * multi-volume disk number, or the 64-bit markers (zip64 — refused). The
 * size caps are the limits this module owns; the reader enforces the same
 * ones when it reads, so a lying record fails either way.
 */
export function findEndOfCentralDirectory(tail: Uint8Array): {
  entryCount: number;
  centralDirectorySize: number;
  centralDirectoryOffset: number;
} | null {
  if (tail.length < 22) {
    return null;
  }
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (readU32le(tail, i) !== EOCD_SIGNATURE) {
      continue;
    }
    const commentLength = readU16le(tail, i + 20);
    // The record runs to the file's end: a signature inside a comment does
    // not pass this, and the scan goes on backwards.
    if (i + 22 + commentLength !== tail.length) {
      continue;
    }
    if (readU16le(tail, i + 4) !== 0 || readU16le(tail, i + 6) !== 0) {
      return null; // multi-volume — never an EPUB
    }
    const entriesThisDisk = readU16le(tail, i + 8);
    const totalEntries = readU16le(tail, i + 10);
    const centralDirectorySize = readU32le(tail, i + 12);
    const centralDirectoryOffset = readU32le(tail, i + 16);
    if (
      entriesThisDisk === 0xffff ||
      totalEntries === 0xffff ||
      centralDirectorySize === 0xffffffff ||
      centralDirectoryOffset === 0xffffffff
    ) {
      return null; // zip64 markers — refused
    }
    if (totalEntries > EPUB_ZIP_LIMITS.maxEntries || centralDirectorySize > EPUB_ZIP_LIMITS.maxCentralDirectoryBytes) {
      return null; // beyond the limits — a bomb, or damage
    }
    return { entryCount: totalEntries, centralDirectorySize, centralDirectoryOffset };
  }
  return null;
}

/**
 * The central directory's entries, walked in order. Null when the walk
 * does not land exactly on the claimed entry count, a header runs past
 * the bytes, a signature is missing, or a local header offset sits at or
 * past the file's end — a directory that does not add up is damaged, or
 * lying, and both are unreadable.
 */
export function parseCentralDirectory(
  cd: Uint8Array,
  claimed: { entryCount: number; fileSize: number },
): ZipEntry[] | null {
  if (claimed.entryCount === 0) {
    return null; // an EPUB without entries has no container to walk
  }
  const decoder = new TextDecoder();
  const entries: ZipEntry[] = [];
  let i = 0;
  while (i + 46 <= cd.length) {
    if (readU32le(cd, i) !== CENTRAL_SIGNATURE) {
      return null;
    }
    const method = readU16le(cd, i + 10);
    const compressedSize = readU32le(cd, i + 20);
    const nameLength = readU16le(cd, i + 28);
    const extraLength = readU16le(cd, i + 30);
    const commentLength = readU16le(cd, i + 32);
    const localHeaderOffset = readU32le(cd, i + 42);
    const next = i + 46 + nameLength + extraLength + commentLength;
    if (next > cd.length || localHeaderOffset >= claimed.fileSize) {
      return null;
    }
    entries.push({
      name: decoder.decode(cd.subarray(i + 46, i + 46 + nameLength)),
      method,
      compressedSize,
      localHeaderOffset,
    });
    i = next;
    if (entries.length > claimed.entryCount) {
      return null;
    }
  }
  return entries.length === claimed.entryCount ? entries : null;
}

/**
 * Where an entry's data starts inside its local header: 30 bytes plus the
 * name and extra fields the header itself declares. Null when the header
 * is not a local header. The data descriptor flag (bit 3) is no concern:
 * the directory's sizes are the truth, and the data starts at the same
 * place either way. The offset it returns is relative to the header's own
 * start — the reader adds the header's file position.
 */
export function parseLocalHeader(local: Uint8Array): { dataStart: number } | null {
  if (local.length < 30 || readU32le(local, 0) !== LOCAL_SIGNATURE) {
    return null;
  }
  return { dataStart: 30 + readU16le(local, 26) + readU16le(local, 28) };
}

/**
 * An entry's data, inflated. Stored (method 0) rides through; deflated
 * (method 8) is bounded by maxOutputLength — a bomb's gigabyte fails as a
 * length error, never as memory. Any other method, or data that does not
 * inflate, is null: unreadable, never guessed.
 */
export function inflateEntry(
  data: Uint8Array,
  method: number,
  maxOutputLength: number,
): Uint8Array | null {
  if (method === 0) {
    return data.byteLength <= maxOutputLength ? data : null;
  }
  if (method !== 8) {
    return null;
  }
  try {
    return inflateRawSync(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
      maxOutputLength,
    });
  } catch {
    // Damaged deflate data, or output past maxOutputLength (a bomb): the
    // file is unreadable, and the run goes on past it.
    return null;
  }
}