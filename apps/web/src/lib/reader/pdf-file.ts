import { ApiError } from '../api';

const RETRY_MS = 1000;

/** A PDF on the server, which is read in parts because it can be very large. */
export interface PdfFile {
  length: number;
  /** From `begin` up to but not including `end`. */
  read(begin: number, end: number, signal: AbortSignal): Promise<ArrayBuffer>;
}

/** Trying again helps with a short drop of the connection, not with a refusal. */
const canRetry = (error: unknown) => !(error instanceof ApiError && error.status < 500);

/**
 * The file that an answer to `bytes=0-0` is about.
 *
 * @param request asks for a part, given as the value of a `Range` header.
 */
export async function pdfFile(
  first: Response,
  request: (range: string, signal: AbortSignal) => Promise<Response>,
): Promise<PdfFile> {
  if (first.status !== 206) {
    // Something in between, such as a proxy, does not do parts: this is all of it.
    const all = await first.arrayBuffer();
    return { length: all.byteLength, read: async (begin, end) => all.slice(begin, end) };
  }
  const length = Number(first.headers.get('Content-Range')?.split('/')[1]);
  if (!Number.isInteger(length)) throw new Error('The size of the file is not known');

  async function readOnce(begin: number, end: number, signal: AbortSignal): Promise<ArrayBuffer> {
    const answer = await request(`bytes=${begin}-${end - 1}`, signal);
    const part = await answer.arrayBuffer();
    if (part.byteLength !== end - begin) throw new Error('Not the part that was asked for');
    return part;
  }
  return {
    length,
    async read(begin, end, signal) {
      try {
        return await readOnce(begin, end, signal);
      } catch (error) {
        if (signal.aborted || !canRetry(error)) throw error;
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        signal.throwIfAborted();
        return readOnce(begin, end, signal);
      }
    },
  };
}
