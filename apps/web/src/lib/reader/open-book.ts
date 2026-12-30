import type { ReadingFormat } from '@mediarr/shared';
import { api } from '../api';
import type { BookView, OpenBookOptions } from './book-view';
import { pdfFile } from './pdf-file';

/** Which version of the file it is; the colons are for what a place is made of. */
const versionOf = (answer: Response): string =>
  (answer.headers.get('ETag') ?? '').replace(/^W\/|["\s:]/g, '');

/** Opens an edition with the reader for its format, each loaded only when it is needed. */
export async function openBook(
  container: HTMLElement,
  { id, format }: { id: string; format: ReadingFormat },
  signal: AbortSignal,
  options: Omit<OpenBookOptions, 'version'>,
): Promise<BookView> {
  if (format === 'epub') {
    const [answer, { openEpubView }] = await Promise.all([
      api.bookFile(id, { signal }),
      import('./epub-view'),
    ]);
    const bytes = new Uint8Array(await answer.arrayBuffer());
    signal.throwIfAborted();
    return openEpubView(container, bytes, { ...options, version: versionOf(answer) });
  }
  // This says why the file cannot be read, how large it is and which version.
  const [answer, { openPdfView }] = await Promise.all([
    api.bookFile(id, { range: 'bytes=0-0', signal }),
    import('./pdf-view'),
  ]);
  const file = await pdfFile(answer, (range, own) => api.bookFile(id, { range, signal: own }));
  signal.throwIfAborted();
  return openPdfView(container, file, { ...options, version: versionOf(answer) });
}
