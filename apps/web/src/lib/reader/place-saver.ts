import { api } from '../api';
import { recordedNow } from '../server-clock';
import type { BookPlace } from './book-view';

/** Someone who leafs through a book saves where they end up, not every page. */
const WAIT_MS = 1_500;
/** After the server could not be reached. */
const RETRY_MS = 15_000;

export interface PlaceSaver {
  moved(place: BookPlace): void;
  /** Saves what is not saved yet. True when anything was saved since the start. */
  close(): Promise<boolean>;
}

/** Tells the server where the user is in a book (#607). */
export function createPlaceSaver(bookId: string): PlaceSaver {
  let waiting: (BookPlace & { recordedAt: string }) | null = null;
  let timer = 0;
  let hasSaved = false;
  let isClosed = false;
  let sending: Promise<void> = Promise.resolve();

  async function send(): Promise<void> {
    window.clearTimeout(timer);
    if (waiting === null) return;
    const own = waiting;
    waiting = null;
    try {
      const { place, fraction, recordedAt } = own;
      await api.reportProgress({ title: { type: 'book', id: bookId }, place, fraction, recordedAt });
      hasSaved = true;
    } catch {
      // Unless the user went on, this place is still the one to save.
      waiting ??= own;
      if (!isClosed) timer = window.setTimeout(save, RETRY_MS);
    }
  }
  function save(): void {
    sending = Promise.all([sending, send()]).then(() => undefined);
  }
  // On a phone, these can be the last things the page hears.
  const onHide = () => {
    if (document.visibilityState === 'hidden') save();
  };
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', save);

  return {
    moved({ place, fraction }) {
      waiting = { place, fraction, recordedAt: recordedNow() };
      window.clearTimeout(timer);
      timer = window.setTimeout(save, WAIT_MS);
    },
    async close() {
      isClosed = true;
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', save);
      save();
      await sending;
      return hasSaved;
    },
  };
}
