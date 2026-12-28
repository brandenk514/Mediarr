import { MediaFileError, type MediaFileAccess } from '../media-files/access.js';
import type { Probe, ProbeResult } from './ffprobe.js';
import type { FileDetailsStore, FileToRead } from './store.js';

/** Reads what is inside the files of the library, once per version (issue #605). */
export interface FileReader {
  /**
   * Reads the file now and stores the result. Throws MediaFileError, and stores
   * nothing, when the file or its folder cannot be reached.
   */
  read(
    file: FileToRead,
    options: { background: boolean; signal?: AbortSignal },
  ): Promise<ProbeResult>;
  /**
   * For someone who wants to play the file: what is stored, or else what is read
   * now, without waiting for the background job. Null when there is no such file.
   */
  details(fileId: string): Promise<ProbeResult | null>;
}

export interface FileReaderDeps {
  store: Pick<FileDetailsStore, 'file' | 'save'>;
  access: MediaFileAccess;
  probe: Probe;
  now?: () => Date;
}

export function createFileReader({
  store,
  access,
  probe,
  now = () => new Date(),
}: FileReaderDeps): FileReader {
  async function read(
    file: FileToRead,
    options: { background: boolean; signal?: AbortSignal },
  ): Promise<ProbeResult> {
    const path = `${file.rootPath}/${file.path}`;
    let opened;
    try {
      opened = await access.open(path);
    } catch (error) {
      if (!(error instanceof MediaFileError) || error.code !== 'file_not_readable') throw error;
      const result = { error: 'no_permission' as const };
      await store.save(file.id, file, result, now());
      return result;
    }
    const { handle, ...facts } = opened;
    let result: ProbeResult | 'stuck';
    try {
      result = facts.size === 0 ? { error: 'empty_file' } : await probe(handle.fd, options);
    } finally {
      await handle.close();
    }
    if (result === 'stuck') throw new MediaFileError('folder_unresponsive');
    if ('error' in result) {
      // A disk that went away, or a file that is still being written, looks like
      // a damaged file.
      const current = await access.resolve(path);
      const isSame =
        current.size === facts.size && current.modifiedAt.getTime() === facts.modifiedAt.getTime();
      if (!isSame) return result;
    }
    await store.save(file.id, facts, result, now());
    return result;
  }

  return {
    read,
    async details(fileId) {
      const row = await store.file(fileId);
      if (row === null) return null;
      if (row.stored !== null && 'details' in row.stored) return row.stored;
      return read(row.file, { background: false });
    },
  };
}
