import type {
  PlaybackContainer,
  PlaybackSessionDto,
  PlaybackStartRequest,
  PlaybackTitleType,
  RootFolderModule,
} from '@mediarr/shared';
import { API_PREFIX } from '@mediarr/shared';
import type { SessionData } from '../auth/sessions.js';
import type { FileDetails } from '../library-details/details.js';
import type { FileReader } from '../library-details/reader.js';
import { MediaFileError, type MediaFile, type MediaFileAccess } from '../media-files/access.js';
import { canPlay, compareQuality, contentType, playbackContainer } from './formats.js';
import type { PlaybackSessions } from './sessions.js';
import type { PlaybackFile, PlaybackStore } from './store.js';

const KEEP_ALIVE_SECONDS = 60;

const MODULES: Record<PlaybackTitleType, RootFolderModule> = {
  episode: 'tv',
  movie: 'movies',
  track: 'music',
};

/** Static error codes only. */
export class PlaybackError extends Error {
  constructor(
    readonly status: number,
    readonly code:
      | 'not_found'
      | 'no_file'
      | 'file_gone'
      | 'file_unreadable'
      | 'format_not_supported',
  ) {
    super(code);
    this.name = 'PlaybackError';
  }
}

/** Whether a user may open a module; asked again while a stream runs. */
export type ModuleAccess = (session: SessionData, moduleId: RootFolderModule) => Promise<boolean>;

export interface PlaybackServiceDeps {
  store: PlaybackStore;
  reader: FileReader;
  access: Pick<MediaFileAccess, 'resolve'>;
  sessions: Pick<PlaybackSessions, 'start'>;
  mayOpenModule: ModuleAccess;
}

export interface PlaybackService {
  /** Throws PlaybackError, or MediaFileError when the file cannot be reached. */
  start(request: PlaybackStartRequest, session: SessionData): Promise<PlaybackSessionDto>;
}

interface Candidate {
  storedPath: string;
  file: MediaFile;
  details: FileDetails;
  /** Null when no browser plays it. */
  container: PlaybackContainer | null;
}

export function createPlaybackService(deps: PlaybackServiceDeps): PlaybackService {
  /** Null when the file is damaged. */
  async function inspect(row: PlaybackFile): Promise<Candidate | null> {
    const storedPath = `${row.rootPath}/${row.path}`;
    const file = await deps.access.resolve(storedPath);
    const isAsScanned =
      file.size === row.size && file.modifiedAt.getTime() === row.modifiedAt.getTime();
    // What is stored is about the version that the last scan saw.
    const result = isAsScanned
      ? await deps.reader.details(row.id)
      : await deps.reader.read(row, { background: false });
    if (result === null || 'error' in result) return null;
    const { details } = result;
    return { storedPath, file, details, container: playbackContainer(details, row.path) };
  }

  /** The files that can be opened. Throws when there is none. */
  async function candidates(rows: readonly PlaybackFile[]): Promise<Candidate[]> {
    const found: Candidate[] = [];
    let unreachable: MediaFileError | null = null;
    for (const row of rows) {
      try {
        const candidate = await inspect(row);
        if (candidate !== null) found.push(candidate);
      } catch (error) {
        // Another version may be on a disk that works.
        if (!(error instanceof MediaFileError)) throw error;
        unreachable ??= error;
      }
    }
    if (found.length > 0) return found;
    throw unreachable ?? new PlaybackError(409, 'file_unreadable');
  }

  return {
    async start({ title, formats }, session) {
      const moduleId = MODULES[title.type];
      if (!(await deps.mayOpenModule(session, moduleId))) throw new PlaybackError(404, 'not_found');
      const rows = await deps.store.files(title.type, title.id);
      if (rows === null) throw new PlaybackError(404, 'not_found');
      if (rows.length === 0) throw new PlaybackError(404, 'no_file');
      const present = rows.filter(({ gone }) => !gone);
      if (present.length === 0) throw new PlaybackError(404, 'file_gone');

      // The best one that plays as it is. Once #609 converts, the best one always.
      const ordered = (await candidates(present)).sort((a, b) =>
        compareQuality(a.details, b.details),
      );
      for (const { storedPath, file, details, container } of ordered) {
        if (container === null || !canPlay(details, container, formats)) continue;
        const type = contentType(container, details);
        const id = deps.sessions.start({
          userId: session.userId,
          moduleId,
          path: storedPath,
          size: file.size,
          modifiedAt: file.modifiedAt,
          contentType: type,
        });
        const { video, audio, subtitles } = details;
        return {
          id,
          streamUrl: `${API_PREFIX}/playback/sessions/${id}/stream`,
          contentType: type,
          durationMs: details.durationMs,
          keepAliveSeconds: KEEP_ALIVE_SECONDS,
          container,
          video,
          audio,
          subtitles,
        };
      }
      throw new PlaybackError(409, 'format_not_supported');
    },
  };
}
