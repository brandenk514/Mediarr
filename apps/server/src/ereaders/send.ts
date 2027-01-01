import { Readable } from 'node:stream';
import { ereaderProblem, isKindleAddress, type BookSendFailure } from '@mediarr/shared';
import { EmailError, oneLine } from '../email/mailer.js';
import type { EmailService } from '../email/service.js';
import type { Logger } from '../lib/logger.js';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';
import { fileChunks } from '../playback/send-file.js';
import type { EreaderStore, PendingSend } from './store.js';

const CONTENT_TYPE: ReadonlyMap<string, string> = new Map([
  ['epub', 'application/epub+zip'],
  ['pdf', 'application/pdf'],
  ['mobi', 'application/x-mobipocket-ebook'],
  ['azw3', 'application/vnd.amazon.mobi8-ebook'],
]);

/** The e-reader shows it until it has read the title in the file. */
export function bookFilename(title: string, author: string, format: string): string {
  const name = oneLine(`${title} - ${author}`.replace(/[\\/:*?"<>|]+/g, ' '), 120);
  return `${name}.${format}`;
}

export interface BookSenderDeps {
  store: Pick<EreaderStore, 'pending' | 'handOver' | 'takeBack' | 'finish'>;
  email: Pick<EmailService, 'settings' | 'send'>;
  access: Pick<MediaFileAccess, 'open'>;
  logger: Pick<Logger, 'warn'>;
  /** Aborted when the server stops: a send ends at once then. */
  signal?: AbortSignal;
}

/** The server stops, and the book did not go out: the job has to run again later. */
export class SendStopped extends Error {
  override readonly name = 'SendStopped';
}

/** Passes on what `source` yields, and waits for `beforeEnd` before the last of it. */
async function* holdingTheLast(
  source: AsyncIterable<Buffer>,
  beforeEnd: () => Promise<void>,
): AsyncGenerator<Buffer> {
  let last: Buffer | undefined;
  for await (const chunk of source) {
    if (last !== undefined) yield last;
    last = chunk;
  }
  await beforeEnd();
  if (last !== undefined) yield last;
}

/**
 * Sends one book (issue #442): the job. Everything is looked up again, because
 * it may have waited. Rejects when it is worth another try.
 *
 * No book may go out twice. So it is stored that the mail server may have it
 * before it gets the end of it, and a job that finds that does not send again.
 */
export function createBookSender({ store, email, access, logger, signal }: BookSenderDeps) {
  /** Sent, but that could not be stored yet. */
  const delivered = new Set<string>();

  /** The reason why it cannot go; null once it is sent. */
  async function send(sendId: string, pending: PendingSend): Promise<BookSendFailure | null> {
    const { ereaderAddress, file, isHandedOver } = pending;
    // Mediarr was killed, or lost its database, before the answer was stored.
    if (isHandedOver) return 'unconfirmed';
    if (ereaderAddress === null) return 'ereader_gone';
    if (file === null) return 'file_gone';
    const settings = await email.settings();
    if (settings === null) return 'not_configured';

    let open: OpenMediaFile | null = null;
    let notStored: unknown = null;
    // The file is read ahead, so its end can be reached while the sending fails.
    const handing = { isOver: false, last: Promise.resolve() };
    const handOver = async () => {
      if (handing.isOver) throw new SendStopped();
      const storing = store.handOver(sendId);
      handing.last = storing.catch((error: unknown) => {
        notStored = error;
      });
      await storing;
    };
    try {
      open = await access.open(file.storedPath);
      const problem = ereaderProblem(
        { format: file.format, size: open.size },
        { isKindle: isKindleAddress(ereaderAddress) },
        settings.maxAttachmentMb,
      );
      if (problem !== null) return problem;
      const chunks = fileChunks(open, 0, open.size - 1, () => undefined);
      await email.send(
        {
          to: ereaderAddress,
          subject: file.title,
          text: `${oneLine(file.title)}, by ${oneLine(file.author)}. Sent from Mediarr.\n`,
          attachment: {
            filename: bookFilename(file.title, file.author, file.format),
            contentType: CONTENT_TYPE.get(file.format) ?? 'application/octet-stream',
            size: open.size,
            content: Readable.from(holdingTheLast(chunks, handOver), { objectMode: false }),
          },
        },
        signal,
      );
      return null;
    } catch (error) {
      // If that could not be stored, the mail server did not get the end, and is
      // not to blame. What fails from here on did not end the sending.
      const cause = notStored ?? error;
      // Nothing may say that it was handed over after it was taken back.
      handing.isOver = true;
      await handing.last;
      throw cause;
    } finally {
      // Waits for its turn, and for a drive that is offline, so not awaited.
      open?.close().catch(() => undefined);
    }
  }

  return async function run(sendId: string, isLastTry: boolean): Promise<void> {
    if (delivered.has(sendId)) {
      await store.finish(sendId, null);
      delivered.delete(sendId);
      return;
    }
    let failure: BookSendFailure | null;
    try {
      const pending = await store.pending(sendId);
      // It is over, and this job runs a second time.
      if (pending === null) return;
      failure = await send(sendId, pending);
    } catch (error) {
      if (error instanceof EmailError) {
        if (error.isTemporary && (signal?.aborted || !isLastTry)) {
          await store.takeBack(sendId);
          throw signal?.aborted ? new SendStopped() : error;
        }
        failure = error.code;
      } else if (error instanceof MediaFileError) {
        failure = 'file_unreachable';
      } else {
        if (isLastTry) await store.finish(sendId, 'failed');
        throw error;
      }
    }
    if (failure !== null) logger.warn({ sendId, code: failure }, 'A book was not sent');
    if (failure === null) delivered.add(sendId);
    await store.finish(sendId, failure);
    delivered.delete(sendId);
  };
}
