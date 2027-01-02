import type { FileDetails } from '../library-details/details.js';
import type { ProbeResult } from '../library-details/ffprobe.js';
import type { FileReader } from '../library-details/reader.js';
import { MAY_PASS, type FileDetailsStore, type FileToRead } from '../library-details/store.js';
import { MediaFileError, type MediaFileAccess } from '../media-files/access.js';

/**
 * What is inside the files of an audiobook (issue #418). To find a place in the
 * book, the lengths of all its files have to be known, and there can be hundreds.
 */
export interface AudiobookFiles {
  /**
   * In the same order; null for a file that cannot be read. Mostly this is what
   * the scan stored, and the rest is read now. `still_reading` when that takes
   * too long: it goes on, and the next call finds what was read until then.
   * Throws MediaFileError when the reason is not the file, because every place
   * behind it would be a wrong one.
   */
  read(files: readonly FileToRead[]): Promise<(FileDetails | null)[] | 'still_reading'>;
  /**
   * Whether the file is another version than `read` told about; then `read` knows
   * better from now on. Throws MediaFileError when it cannot be reached.
   */
  hasChanged(file: FileToRead): Promise<boolean>;
}

export interface AudiobookFilesDeps {
  details: Pick<FileDetailsStore, 'files'>;
  reader: Pick<FileReader, 'read'>;
  access: Pick<MediaFileAccess, 'resolve'>;
  waitMs?: number;
  now?: () => number;
}

/** For all books together: half of what the reader does at once, so that others get a turn. */
const READ_AT_ONCE = 2;
/** How long a player waits: well inside nginx's 60 s. */
const WAIT_MS = 20_000;
/** A file that failed again is left alone for so long. */
const TRY_AGAIN_AFTER_MS = 10 * 60_000;
const MAX_REMEMBERED = 5_000;

/** What is read here for a file whose stored details are of another version, or an error. */
interface Remembered {
  /** As the last scan has the file. */
  scanned: string;
  /** As it was when it was read. */
  seen: string;
  details: FileDetails | null;
  /** Once may be the disk, which was asleep or busy. */
  failedOnce: boolean;
  at: number;
}

const versionOf = ({ size, modifiedAt }: { size: number; modifiedAt: Date }) =>
  `${size} ${modifiedAt.getTime()}`;

const mayPass = (result: ProbeResult) => 'error' in result && MAY_PASS.includes(result.error);

/** Not about the file, but about the drive that it is on. */
function isAboutDrive(error: unknown): boolean {
  return (
    !(error instanceof MediaFileError) ||
    ['folder_busy', 'folder_unresponsive', 'file_io_error'].includes(error.code)
  );
}

export function createAudiobookFiles({
  details,
  reader,
  access,
  waitMs = WAIT_MS,
  now = Date.now,
}: AudiobookFilesDeps): AudiobookFiles {
  const remembered = new Map<string, Remembered>();
  const reading = new Map<string, Promise<FileDetails | null>>();
  const waiting: Array<() => void> = [];
  let running = 0;

  async function inTurn<T>(task: () => Promise<T>): Promise<T> {
    if (running < READ_AT_ONCE) running += 1;
    // Whoever ends hands over its place, so `running` stays as it is.
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await task();
    } finally {
      const next = waiting.shift();
      if (next === undefined) running -= 1;
      else next();
    }
  }

  function remember(id: string, entry: Remembered): void {
    remembered.delete(id);
    remembered.set(id, entry);
    const [oldest] = remembered.keys();
    if (remembered.size > MAX_REMEMBERED && oldest !== undefined) remembered.delete(oldest);
  }

  async function readNow(file: FileToRead, failedBefore: boolean): Promise<FileDetails | null> {
    let seen: string;
    let result: ProbeResult;
    try {
      seen = versionOf(await access.resolve(`${file.rootPath}/${file.path}`));
      result = await reader.read(file, { background: false });
    } catch (error) {
      if (isAboutDrive(error)) throw error;
      return null;
    }
    const found = 'details' in result ? result.details : null;
    const failedOnce = mayPass(result) && !failedBefore;
    remember(file.id, { scanned: versionOf(file), seen, details: found, failedOnce, at: now() });
    if (failedOnce) throw new MediaFileError('file_io_error');
    return found;
  }

  /** Once for everyone who asks at the same time. */
  function startReading(file: FileToRead, failedBefore: boolean): Promise<FileDetails | null> {
    const current = reading.get(file.id);
    if (current !== undefined) return current;
    const result = inTurn(() => readNow(file, failedBefore)).finally(() => reading.delete(file.id));
    reading.set(file.id, result);
    return result;
  }

  return {
    async read(files) {
      const known = await details.files(files.map(({ id }) => id));
      const all = Promise.all(
        files.map((file) => {
          const stored = known.get(file.id)?.stored ?? null;
          if (stored !== null && 'details' in stored) return stored.details;
          if (stored !== null && !mayPass(stored)) return null;
          const own = remembered.get(file.id);
          const last = own?.scanned === versionOf(file) ? own : undefined;
          const isRecent = last !== undefined && now() - last.at < TRY_AGAIN_AFTER_MS;
          if (last !== undefined && !last.failedOnce && (last.details !== null || isRecent)) {
            return last.details;
          }
          return startReading(file, stored !== null || last?.failedOnce === true);
        }),
      );
      let timer: NodeJS.Timeout | undefined;
      const timeIsUp = new Promise<'still_reading'>((resolve) => {
        timer = setTimeout(() => resolve('still_reading'), waitMs);
      });
      try {
        return await Promise.race([all, timeIsUp]);
      } finally {
        clearTimeout(timer);
      }
    },

    async hasChanged(file) {
      const seen = versionOf(await access.resolve(`${file.rootPath}/${file.path}`));
      if (seen === versionOf(file) || remembered.get(file.id)?.seen === seen) return false;
      await startReading(file, false);
      return true;
    },
  };
}
