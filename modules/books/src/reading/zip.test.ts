import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import {
  EPUB_ZIP_LIMITS,
  findEndOfCentralDirectory,
  inflateEntry,
  parseCentralDirectory,
  parseLocalHeader,
} from './zip.js';

/**
 * The EPUB zip container reader (M25, issue #643): the limits are the
 * contract — every refusal here is damage, a lie or a bomb, and the
 * reader answers `unreadable` for all of them. The zip this test builds
 * is the shape the server's reader walks: local headers and data, the
 * central directory, the end-of-central-directory record.
 */

const encoder = new TextEncoder();

function enc(text: string): Uint8Array {
  return encoder.encode(text);
}

/** Assembles a minimal zip: local headers, data, the central directory, the EOCD. */
function buildZip(files: Array<{ name: string; data: Uint8Array; method?: 0 | 8 }>): Uint8Array {
  const built: Array<{ name: string; method: number; compressed: Uint8Array; localOffset: number }> = [];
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
    cv.setUint16(28, name.byteLength, true);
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

/** A hand-built end-of-central-directory record, for the refusals. */
function eocdRecord(fields: {
  commentLength?: number;
  diskNumber?: number;
  startDisk?: number;
  entriesThisDisk?: number;
  totalEntries?: number;
  cdSize?: number;
  cdOffset?: number;
}): Uint8Array {
  const record = new Uint8Array(22);
  const v = new DataView(record.buffer);
  v.setUint32(0, 0x06054b50, true);
  v.setUint16(4, fields.diskNumber ?? 0, true);
  v.setUint16(6, fields.startDisk ?? 0, true);
  v.setUint16(8, fields.entriesThisDisk ?? 1, true);
  v.setUint16(10, fields.totalEntries ?? 1, true);
  v.setUint32(12, fields.cdSize ?? 46, true);
  v.setUint32(16, fields.cdOffset ?? 0, true);
  v.setUint16(20, fields.commentLength ?? 0, true);
  return record;
}

function patchU16(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  new DataView(copy.buffer).setUint16(at, value, true);
  return copy;
}

function patchU32(bytes: Uint8Array, at: number, value: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  new DataView(copy.buffer).setUint32(at, value, true);
  return copy;
}

/** The central directory a well-formed zip carries, as the reader slices it. */
function directoryOf(zip: Uint8Array): {
  cd: Uint8Array;
  entryCount: number;
  fileSize: number;
} {
  const directory = findEndOfCentralDirectory(zip);
  if (directory === null) {
    throw new Error('the built zip has no end-of-central-directory record');
  }
  return {
    cd: zip.subarray(
      directory.centralDirectoryOffset,
      directory.centralDirectoryOffset + directory.centralDirectorySize,
    ),
    entryCount: directory.entryCount,
    fileSize: zip.byteLength,
  };
}

const TWO_FILES = (): Uint8Array =>
  buildZip([
    { name: 'mimetype', data: enc('application/epub+zip') },
    { name: 'OEBPS/content.opf', data: enc('<package version="3.0">Dune</package>'), method: 8 },
  ]);

describe('findEndOfCentralDirectory', () => {
  it('resolves the directory a well-formed tail claims', () => {
    const zip = TWO_FILES();
    const directory = findEndOfCentralDirectory(zip);
    expect(directory).not.toBeNull();
    if (directory === null) {
      return;
    }
    expect(directory.entryCount).toBe(2);
    const cd = zip.subarray(
      directory.centralDirectoryOffset,
      directory.centralDirectoryOffset + directory.centralDirectorySize,
    );
    const entries = parseCentralDirectory(cd, {
      entryCount: directory.entryCount,
      fileSize: zip.byteLength,
    });
    expect(entries?.map((entry) => entry.name)).toEqual(['mimetype', 'OEBPS/content.opf']);
  });

  it('walks past a signature inside a comment', () => {
    // A false record inside the comment, found first by the backwards scan:
    // its own comment length does not run to the window's end, and the scan
    // goes on to the real record (#643's damage shapes).
    const comment = new Uint8Array(30);
    comment.set(enc('PK\u0005\u0006'), 8);
    comment[28] = 0x41;
    comment[29] = 0x41;
    const tail = new Uint8Array(52);
    tail.set(eocdRecord({ commentLength: 30 }), 0);
    tail.set(comment, 22);
    expect(findEndOfCentralDirectory(tail)).toEqual({
      entryCount: 1,
      centralDirectorySize: 46,
      centralDirectoryOffset: 0,
    });
  });

  it('refuses a record whose comment runs past the window', () => {
    const tail = new Uint8Array(32);
    tail.set(eocdRecord({ commentLength: 0 }), 0);
    tail.set(enc('garbage!!'), 22);
    expect(findEndOfCentralDirectory(tail)).toBeNull();
  });

  it('refuses a multi-volume record', () => {
    expect(findEndOfCentralDirectory(eocdRecord({ diskNumber: 1 }))).toBeNull();
    expect(findEndOfCentralDirectory(eocdRecord({ startDisk: 2 }))).toBeNull();
  });

  it('refuses the zip64 markers', () => {
    expect(findEndOfCentralDirectory(eocdRecord({ entriesThisDisk: 0xffff }))).toBeNull();
    expect(findEndOfCentralDirectory(eocdRecord({ totalEntries: 0xffff }))).toBeNull();
    expect(findEndOfCentralDirectory(eocdRecord({ cdSize: 0xffffffff }))).toBeNull();
    expect(findEndOfCentralDirectory(eocdRecord({ cdOffset: 0xffffffff }))).toBeNull();
  });

  it('refuses counts and sizes beyond the limits', () => {
    expect(
      findEndOfCentralDirectory(eocdRecord({ totalEntries: EPUB_ZIP_LIMITS.maxEntries + 1 })),
    ).toBeNull();
    expect(
      findEndOfCentralDirectory(eocdRecord({ cdSize: EPUB_ZIP_LIMITS.maxCentralDirectoryBytes + 1 })),
    ).toBeNull();
  });

  it('answers null for a tail without the record', () => {
    expect(findEndOfCentralDirectory(new Uint8Array(21))).toBeNull();
    expect(findEndOfCentralDirectory(enc('no end record anywhere in this tail'))).toBeNull();
  });
});

describe('parseCentralDirectory', () => {
  it('walks the directory in order', () => {
    const zip = TWO_FILES();
    const { cd, entryCount, fileSize } = directoryOf(zip);
    const entries = parseCentralDirectory(cd, { entryCount, fileSize });
    expect(entries).toHaveLength(2);
    const first = entries?.[0];
    const second = entries?.[1];
    expect(first).toMatchObject({
      name: 'mimetype',
      method: 0,
      compressedSize: enc('application/epub+zip').byteLength,
      localHeaderOffset: 0,
    });
    expect(second?.method).toBe(8);
    expect((second?.compressedSize ?? 0) > 0).toBe(true);
    // The offsets point at real local headers — the reader's next step.
    if (second !== undefined) {
      const nameLength = enc(second.name).byteLength;
      expect(
        parseLocalHeader(zip.subarray(second.localHeaderOffset, second.localHeaderOffset + 30 + nameLength)),
      ).toEqual({ dataStart: 30 + nameLength });
    }
  });

  it('refuses a directory that claims no entries', () => {
    const zip = TWO_FILES();
    const { cd } = directoryOf(zip);
    expect(parseCentralDirectory(cd, { entryCount: 0, fileSize: zip.byteLength })).toBeNull();
  });

  it('refuses a missing signature', () => {
    const zip = TWO_FILES();
    const { cd, entryCount, fileSize } = directoryOf(zip);
    expect(parseCentralDirectory(patchU32(cd, 0, 0), { entryCount, fileSize })).toBeNull();
  });

  it('refuses a count the walk does not land on', () => {
    const zip = TWO_FILES();
    const { cd, entryCount, fileSize } = directoryOf(zip);
    expect(parseCentralDirectory(cd, { entryCount: entryCount + 1, fileSize })).toBeNull();
    expect(parseCentralDirectory(cd, { entryCount: 1, fileSize })).toBeNull();
  });

  it('refuses a local offset at or past the file end', () => {
    const zip = TWO_FILES();
    const { cd, entryCount, fileSize } = directoryOf(zip);
    expect(parseCentralDirectory(patchU32(cd, 42, fileSize), { entryCount, fileSize })).toBeNull();
  });

  it('refuses a name that runs past the directory', () => {
    const zip = TWO_FILES();
    const { cd, entryCount, fileSize } = directoryOf(zip);
    expect(parseCentralDirectory(patchU16(cd, 28, 0xffff), { entryCount, fileSize })).toBeNull();
  });
});

describe('parseLocalHeader', () => {
  it('returns where the data of an entry starts', () => {
    const zip = buildZip([{ name: 'OEBPS/content.opf', data: enc('x') }]);
    const nameLength = enc('OEBPS/content.opf').byteLength;
    expect(parseLocalHeader(zip.subarray(0, 30 + nameLength))).toEqual({
      dataStart: 30 + nameLength,
    });
  });

  it('adds the extra field the header itself declares', () => {
    const header = new Uint8Array(30 + 4 + 7);
    const v = new DataView(header.buffer);
    v.setUint32(0, 0x04034b50, true);
    v.setUint16(26, 4, true);
    v.setUint16(28, 7, true);
    expect(parseLocalHeader(header)).toEqual({ dataStart: 41 });
  });

  it('refuses a foreign or short header', () => {
    const zip = buildZip([{ name: 'a', data: enc('x') }]);
    expect(parseLocalHeader(patchU32(zip.subarray(0, 30), 0, 0))).toBeNull();
    expect(parseLocalHeader(new Uint8Array(29))).toBeNull();
  });
});

describe('inflateEntry', () => {
  it('rides stored data through, within the limit', () => {
    const data = enc('Dune');
    expect(inflateEntry(data, 0, 100)).toBe(data);
    expect(inflateEntry(data, 0, 3)).toBeNull();
  });

  it('inflates deflated data', () => {
    const text = 'Dune '.repeat(200);
    const compressed = new Uint8Array(deflateRawSync(Buffer.from(text)));
    const inflated = inflateEntry(compressed, 8, 10_000);
    expect(inflated !== null ? new TextDecoder().decode(inflated) : null).toBe(text);
  });

  it('fails a bomb as a length error', () => {
    // A kilobyte of deflate data over 100 kB of output: the cap stops it,
    // it never runs to memory (#643's named case).
    const compressed = new Uint8Array(deflateRawSync(Buffer.alloc(100_000)));
    expect(compressed.byteLength < 1_000).toBe(true);
    expect(inflateEntry(compressed, 8, 1_000)).toBeNull();
  });

  it('refuses an unknown method', () => {
    expect(inflateEntry(enc('x'), 1, 100)).toBeNull();
    expect(inflateEntry(enc('x'), 12, 100)).toBeNull();
  });

  it('fails damaged deflate data', () => {
    // Not a zlib stream at all: unreadable, never guessed.
    expect(inflateEntry(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]), 8, 1_000)).toBeNull();
  });
});