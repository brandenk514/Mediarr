import { Readable } from 'node:stream';
import { ereaderProblem, isKindleAddress, type BookSendFailure } from '@mediarr/shared';
import { EmailError, oneLine } from '../email/mailer.js';
import type { EmailService } from '../email/service.js';
import type { Logger } from '../lib/logger.js';
import { MediaFileError, type MediaFileAccess, type OpenMediaFile } from '../media-files/access.js';
import { fileChunks } from '../playback/send-file.js';
import type { EreaderStore } from './store.js';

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
  store: Pick<EreaderStore, 'pending' | 'finish'>;
  email: Pick<EmailService, 'settings' | 'send'>;
  access: Pick<MediaFileAccess, 'open'>;
  logger: Pick<Logger, 'warn'>;
}

/**
 * Sends one book (issue #442): the job. Everything is looked up again, because
 * it may have waited. Rejects when it is worth another try.
 */
export function createBookSender({ store, email, access, logger }: BookSenderDeps) {
  /** The reason why it cannot go; null once it is sent. */
  async function send(sendId: string): Promise<BookSendFailure | null> {
    const pending = await store.pending(sendId);
    // Sent, when this job is run a second time after a restart.
    if (pending === null) return null;
    const { ereaderAddress, file } = pending;
    if (ereaderAddress === null) return 'ereader_gone';
    if (file === null) return 'file_gone';
    const settings = await email.settings();
    if (settings === null) return 'not_configured';

    let open: OpenMediaFile | null = null;
    try {
      open = await access.open(file.storedPath);
      const problem = ereaderProblem(
        { format: file.format, size: open.size },
        { isKindle: isKindleAddress(ereaderAddress) },
        settings.maxAttachmentMb,
      );
      if (problem !== null) return problem;
      await email.send({
        to: ereaderAddress,
        subject: file.title,
        text: `${oneLine(file.title)}, by ${oneLine(file.author)}. Sent from Mediarr.\n`,
        attachment: {
          filename: bookFilename(file.title, file.author, file.format),
          contentType: CONTENT_TYPE.get(file.format) ?? 'application/octet-stream',
          size: open.size,
          content: Readable.from(fileChunks(open, 0, open.size - 1, () => undefined), {
            objectMode: false,
          }),
        },
      });
      return null;
    } finally {
      // Waits for its turn, and for a drive that is offline, so not awaited.
      open?.close().catch(() => undefined);
    }
  }

  return async function run(sendId: string, isLastTry: boolean): Promise<void> {
    let failure: BookSendFailure | null;
    try {
      failure = await send(sendId);
    } catch (error) {
      if (error instanceof EmailError) {
        if (error.isTemporary && !isLastTry) throw error;
        failure = error.code;
      } else if (error instanceof MediaFileError) {
        failure = 'file_unreachable';
      } else {
        if (isLastTry) await store.finish(sendId, 'failed');
        throw error;
      }
    }
    if (failure !== null) logger.warn({ sendId, code: failure }, 'A book was not sent');
    await store.finish(sendId, failure);
  };
}
