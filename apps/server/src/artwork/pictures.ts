import { createHash } from 'node:crypto';
import { ARTWORK_WIDTHS, type ArtworkType } from '@mediarr/shared';
import { MediaFileError, type OpenMediaFile } from '../media-files/access.js';
import { runToolForBytes } from '../media-files/run-tool.js';
import { INPUT_FILE, INPUT_LIMITS } from '../media-files/tool-input.js';

/**
 * Makes the pictures that Mediarr serves (issue #644). What comes in is
 * untrusted: ffmpeg draws every picture anew as a JPEG, so nothing of the
 * original file ever reaches a browser.
 */

export const MAX_PICTURE_BYTES = 20 * 1024 * 1024;
/** Decoded, a picture takes up to four bytes a pixel, whatever its file size is. */
const MAX_PIXELS = 40_000_000;
const TIMEOUT_MS = 30_000;

/** The JPEGs of one picture by their width. */
export type Pictures = ReadonlyMap<number, Buffer>;

/** ffmpeg's name of the format, by content; null for everything else, SVG included. */
export function pictureFormat(head: Uint8Array): string | null {
  const text = Buffer.from(head.subarray(0, 16)).toString('latin1');
  if (text.startsWith('\xff\xd8\xff')) return 'jpeg_pipe';
  if (text.startsWith('\x89PNG\r\n\x1a\n')) return 'png_pipe';
  if (/^RIFF[^]{4}WEBP/.test(text)) return 'webp_pipe';
  if (/^GIF8[79]a/.test(text)) return 'gif';
  return null;
}

type Input = Pick<OpenMediaFile, 'handle' | 'read' | 'size'>;
/**
 * Opens the file for one task. ffmpeg starts reading where the last program
 * with the same descriptor stopped, so each run needs one of its own.
 */
export type OpenPicture = <T>(task: (file: Input) => Promise<T>) => Promise<T>;

/** From a file that is a picture; null when it is none that can be used. */
export async function fromPictureFile(
  open: OpenPicture,
  type: ArtworkType,
  signal: AbortSignal,
): Promise<Pictures | null> {
  const format = await open(async (file) => {
    if (file.size > MAX_PICTURE_BYTES) return null;
    const head = Buffer.alloc(16);
    return pictureFormat(head.subarray(0, await file.read(head, 0)));
  });
  if (format === null) return null;
  // The format is given, so that ffmpeg does not guess one that opens more files.
  const input = ['-protocol_whitelist', 'fd', '-format_whitelist', format, '-f', format];
  return draw(open, input, '0:v:0', type, signal);
}

/** The cover inside an audio file — music or an audiobook (#410); null when there is none. */
export async function fromMusicFile(
  open: OpenPicture,
  type: ArtworkType,
  signal: AbortSignal,
): Promise<Pictures | null> {
  return (
    (await draw(open, INPUT_LIMITS, '0:v:m:comment:Cover (front)', type, signal)) ??
    (await draw(open, INPUT_LIMITS, '0:v:0', type, signal))
  );
}

async function draw(
  open: OpenPicture,
  input: readonly string[],
  stream: string,
  type: ArtworkType,
  signal: AbortSignal,
): Promise<Pictures | null> {
  const pictures = new Map<number, Buffer>();
  // eslint-disable-next-line security/detect-object-injection -- a key of the table
  for (const width of ARTWORK_WIDTHS[type]) {
    const { end, output } = await open((file) =>
      runToolForBytes({
        command: 'ffmpeg',
        args: [
          ...['-nostdin', '-max_pixels', String(MAX_PIXELS)],
          ...input,
          ...INPUT_FILE,
          ...['-map', stream, '-frames:v', '1', '-map_metadata', '-1'],
          ...['-vf', `scale='min(${width},iw)':-2:flags=lanczos`],
          ...['-c:v', 'mjpeg', '-pix_fmt', 'yuvj420p', '-q:v', '3'],
          ...['-f', 'image2pipe', 'pipe:1'],
        ],
        inputFd: file.handle.fd,
        timeoutMs: TIMEOUT_MS,
        maxOutputBytes: MAX_PICTURE_BYTES,
        background: true,
        signal,
      }),
    );
    // The disk does not answer; that says nothing about the picture.
    if (end === 'stuck') throw new MediaFileError('folder_unresponsive');
    // Neither does an ffmpeg that was too slow or was killed.
    if (end === 'timed_out' || end === 'crashed') throw new MediaFileError('file_io_error');
    if (end !== 'exited' || pictureFormat(output) !== 'jpeg_pipe') return null;
    pictures.set(width, output);
  }
  return pictures;
}

export function versionOf(pictures: Pictures): string {
  const hash = createHash('sha256');
  for (const picture of pictures.values()) hash.update(picture);
  return hash.digest('hex').slice(0, 16);
}

/**
 * Reads a response body up to a size bound; null when it goes past one.
 * The job's provider downloads use it (#644) and the cover-by-address
 * fetch (#410, which reads the body of a `node:http` answer) — one bound
 * for every picture that arrives from outside. Leaving the loop cancels
 * the download, both for a web stream and for a Node one.
 */
export async function readUpTo(
  body: AsyncIterable<Uint8Array>,
  maxBytes: number,
): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop cancels the download.
  for await (const chunk of body) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
