import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Request, Response } from 'express';
import { MediaFileError, type OpenMediaFile } from '../media-files/access.js';

/**
 * How much is read at once. A stream holds up to about four of these in memory
 * while its client is slow or paused. The streams of a folder take turns
 * reading, so it is not too small either.
 */
const CHUNK_BYTES = 1024 * 1024;

export type SendableFile = Pick<OpenMediaFile, 'size' | 'modifiedAt' | 'read'>;

/** Says which version of the file it is, and nothing about where it is. */
function etagOf({ size, modifiedAt }: SendableFile): string {
  return `"${size.toString(16)}-${modifiedAt.getTime().toString(16)}"`;
}

/** Such as `bytes=-500`, the last 500 bytes. */
const LAST_BYTES = /^bytes=\s*-(\d+)\s*$/i;

/** The part to send, `null` for all of it. */
function requestedRange(
  req: Request,
  size: number,
  etag: string,
): { start: number; end: number } | 'unsatisfiable' | null {
  const condition = req.get('if-range');
  // The part would belong to another version than the ones it already has.
  if (condition !== undefined && condition !== etag) return null;
  // Asking for more than there is means all of it; `req.range` finds nothing then.
  const last = LAST_BYTES.exec(req.get('range') ?? '');
  if (last !== null && size > 0 && Number(last[1]) >= size) return { start: 0, end: size - 1 };
  const ranges = req.range(size, { combine: true });
  if (ranges === -1) return 'unsatisfiable';
  // Not understood, or several parts at once: the whole file is a valid answer.
  if (ranges === undefined || ranges === -2 || ranges.type !== 'bytes') return null;
  const [range] = ranges;
  return ranges.length === 1 && range !== undefined ? range : null;
}

export async function* fileChunks(
  file: Pick<SendableFile, 'read'>,
  start: number,
  end: number,
  onRead: () => void,
): AsyncGenerator<Buffer> {
  let position = start;
  while (position <= end) {
    const buffer = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, end - position + 1));
    const length = await file.read(buffer, position);
    // It got shorter, so the length that was promised cannot be kept.
    if (length === 0) throw new MediaFileError('file_io_error');
    onRead();
    yield buffer.subarray(0, length);
    position += length;
  }
}

/**
 * Answers with the file, or the part that was asked for (issue #606). Reads only
 * as fast as the client takes it. Rejects when the client leaves, when `signal`
 * is aborted, or when the file cannot be read; the connection is closed then.
 */
export async function sendFile(
  req: Request,
  res: Response,
  {
    file,
    contentType,
    signal,
    onRead,
  }: { file: SendableFile; contentType: string; signal: AbortSignal; onRead: () => void },
): Promise<void> {
  const { size } = file;
  const etag = etagOf(file);
  res.set({
    'Accept-Ranges': 'bytes',
    ETag: etag,
    // Films do not belong in the browser's cache on disk, least of all after
    // signing out.
    'Cache-Control': 'private, no-store',
    // Any nginx on the way passes it on as it comes, instead of storing it.
    'X-Accel-Buffering': 'no',
  });
  if (req.fresh) {
    res.status(304).end();
    return;
  }
  const range = requestedRange(req, size, etag);
  if (range === 'unsatisfiable') {
    res.status(416).set('Content-Range', `bytes */${size}`).json({ error: 'invalid_range' });
    return;
  }
  const { start, end } = range ?? { start: 0, end: size - 1 };
  if (range !== null) res.status(206).set('Content-Range', `bytes ${start}-${end}/${size}`);
  res.set({ 'Content-Type': contentType, 'Content-Length': String(end - start + 1) });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }
  await pipeline(Readable.from(fileChunks(file, start, end, onRead)), res, { signal });
}
