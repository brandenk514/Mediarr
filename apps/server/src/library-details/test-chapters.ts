/**
 * The chapter fixtures of the tests (M24, #405): ffmpeg writes a Matroska
 * file without chapters — it copies them from an input but never creates
 * them — so the tests inject a Chapters element into an ffmpeg-made MKV
 * and remux the result to M4B. The structure follows libavformat's
 * matroskadec.c, which the probe of #605 reads:
 *
 *   Chapters > EditionEntry (flagged default) > ChapterAtom >
 *     ChapterTimeStart, ChapterTimeEnd, ChapterUID, ChapterDisplay > ChapString
 *
 * The demuxer keeps a chapter only when its start is known and its UID is
 * not zero, and chapter times count nanoseconds whatever the file's
 * TimecodeScale is — the timebase ffprobe then reports for them is
 * 1/1000000000. The segment's size is written at whatever width ffmpeg
 * chose, and it is kept at that width: shrinking it would shift every
 * offset behind it.
 *
 * Not part of the build: the tsconfig excludes `test-*.ts`.
 */
import { readFileSync, writeFileSync } from 'node:fs';

export interface FixtureChapter {
  title: string;
  startMs: number;
  endMs: number;
}

/** A variable-size integer's width and value: the marker bit is bit 7*w. */
function readVint(buf: Buffer, pos: number): { width: number; value: number } {
  // eslint-disable-next-line security/detect-object-injection -- a byte read inside the file buffer
  const first = buf[pos] ?? 0;
  let width = 8;
  for (let w = 1; w <= 8; w += 1) {
    if ((first & (1 << (8 - w))) !== 0) {
      width = w;
      break;
    }
  }
  // BigInt: a width-8 value overflows a double's exact integers above 2^53.
  let value = 0n;
  for (let i = 0; i < width; i += 1) value = value * 256n + BigInt(buf[pos + i] ?? 0);
  return { width, value: Number(value - 2n ** BigInt(7 * width)) };
}

function encodeVintWidth(value: number, width: number): Buffer {
  const bytes = Buffer.alloc(width);
  let val = BigInt(value);
  for (let i = width - 1; i >= 0; i -= 1) {
    // eslint-disable-next-line security/detect-object-injection -- a byte write inside the buffer this function allocates
    bytes[i] = Number(val & 0xffn);
    val >>= 8n;
  }
  bytes[0] = (bytes[0] ?? 0) | (1 << (8 - width));
  return bytes;
}

function idBytes(id: number): Buffer {
  const bytes: number[] = [];
  let val = id;
  while (val > 0) {
    bytes.unshift(val & 0xff);
    val = Math.floor(val / 256);
  }
  return Buffer.from(bytes);
}

function element(id: number, content: Buffer): Buffer {
  return Buffer.concat([idBytes(id), encodeVintWidth(content.length, vintWidth(content.length)), content]);
}

function vintWidth(value: number): number {
  for (let w = 1; w <= 8; w += 1) {
    if (value <= 2 ** (7 * w) - 1) return w;
  }
  throw new Error('VINT too large');
}

/** Unsigned integer content: minimal big-endian, at least one byte. */
function uint(value: number): Buffer {
  const bytes: number[] = [];
  let val = value;
  do {
    bytes.unshift(val % 256);
    val = Math.floor(val / 256);
  } while (val > 0);
  return Buffer.from(bytes);
}

function buildChapters(chapters: FixtureChapter[]): Buffer {
  const atoms = chapters.map((chapter, index) =>
    element(0xb6, Buffer.concat([
      element(0x91, uint(Math.round(chapter.startMs) * 1_000_000)),
      element(0x92, uint(Math.round(chapter.endMs) * 1_000_000)),
      // The demuxer drops a chapter whose UID is zero.
      element(0x73c4, uint(index + 1)),
      element(0x80, element(0x85, Buffer.from(chapter.title, 'utf8'))),
    ])),
  );
  // EditionEntry flagged default, so the demuxer picks it.
  return element(0x1043a770, element(0x45b9, Buffer.concat([element(0x45db, uint(1)), ...atoms])));
}

/**
 * Writes `source` with `chapters` injected as its first segment child, to
 * `destination`. Throws when the file is not an ffmpeg-made MKV with a
 * known segment size — the fixtures always are.
 */
export function injectChapters(source: string, destination: string, chapters: FixtureChapter[]): void {
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test fixture's own path
  const file = readFileSync(source);
  if (file.readUInt32BE(0) !== 0x1a45dfa3) throw new Error('not an EBML file');
  const headerSize = readVint(file, 4);
  const headerEnd = 4 + headerSize.width + headerSize.value;
  if (file.readUInt32BE(headerEnd) !== 0x18538067) throw new Error('no segment');
  const segSize = readVint(file, headerEnd + 4);
  if (segSize.value < 0) throw new Error('unknown segment size');
  const segDataStart = headerEnd + 4 + segSize.width;

  const chaptersElement = buildChapters(chapters);
  const newSegSize = encodeVintWidth(segSize.value + chaptersElement.length, segSize.width);
  const out = Buffer.concat([
    file.subarray(0, headerEnd + 4),
    newSegSize,
    chaptersElement,
    file.subarray(segDataStart),
  ]);
  // eslint-disable-next-line security/detect-non-literal-fs-filename -- a test fixture's own path
  writeFileSync(destination, out);
}