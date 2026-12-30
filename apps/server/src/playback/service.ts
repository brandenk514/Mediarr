import type {
  PlaybackContainer,
  PlaybackNextEpisodeDto,
  PlaybackPreferences,
  PlaybackSessionDto,
  PlaybackStartRequest,
  PlaybackTitleType,
  RootFolderModule,
} from '@mediarr/shared';
import { API_PREFIX } from '@mediarr/shared';
import { createHash } from 'node:crypto';
import { basename, dirname } from 'node:path';
import type { SessionData } from '../auth/sessions.js';
import type { AudioTrack, FileDetails } from '../library-details/details.js';
import type { FileReader } from '../library-details/reader.js';
import { MediaFileError, type MediaFile, type MediaFileAccess } from '../media-files/access.js';
import { ToolMissingError } from '../media-files/run-tool.js';
import { findSubtitleFiles, type SubtitleFile } from '../media-files/subtitle-files.js';
import { ConversionError, type Conversion, type Conversions } from './conversions.js';
import { contentType, playbackContainer } from './formats.js';
import { canConvertPicture, comparePlans, planPlayback, type Plan } from './plan.js';
import type { PlaybackPreferencesStore } from './preferences.js';
import type { PlaybackSessions } from './sessions.js';
import type { PlaybackFile, PlaybackStore } from './store.js';
import {
  chooseAudio,
  chooseSubtitles,
  listSubtitles,
  readTracks,
  type SubtitleChoice,
  type Subtitles,
} from './tracks.js';

const KEEP_ALIVE_SECONDS = 60;
/** Below `/playback/sessions/:id/hls`; the playlist names its files relative to it. */
export const HLS_PLAYLIST = 'index.m3u8';
export const HLS_TYPE = 'application/vnd.apple.mpegurl';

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
  access: Pick<MediaFileAccess, 'resolve' | 'filesBeside'>;
  preferences: Pick<PlaybackPreferencesStore, 'get'>;
  sessions: Pick<PlaybackSessions, 'start' | 'end'>;
  conversions: Pick<Conversions, 'start'>;
  mayOpenModule: ModuleAccess;
}

export interface PlaybackService {
  /**
   * Throws PlaybackError, MediaFileError when the file cannot be reached, or
   * ConversionError when it would have to be converted, and that is not possible.
   */
  start(request: PlaybackStartRequest, session: SessionData): Promise<PlaybackSessionDto>;
  /** Throws PlaybackError. */
  nextEpisode(id: string, session: SessionData): Promise<PlaybackNextEpisodeDto>;
}

interface Candidate {
  /** Says which file it is, and which version of it, without its path. */
  fileId: string;
  storedPath: string;
  file: MediaFile;
  details: FileDetails;
  /** Null when no browser plays it. */
  container: PlaybackContainer | null;
  subtitleFiles: SubtitleFile[];
}

/** One way to play a file. */
interface Way extends Candidate {
  plan: Plan;
  audio: AudioTrack | undefined;
  /** All to choose from. */
  audioTracks: AudioTrack[];
  subtitles: Subtitles[];
  choice: SubtitleChoice;
}

/** What says nothing about the other files of the title. */
function isAboutOneFile(error: unknown): boolean {
  return (
    error instanceof ConversionError ||
    error instanceof MediaFileError ||
    error instanceof ToolMissingError
  );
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
    const details = readTracks(result.details);
    // Without the folder's list, the video plays all the same.
    const version = `${row.id} ${file.size} ${file.modifiedAt.getTime()}`;
    const names =
      details.video === null ? [] : await deps.access.filesBeside(storedPath).catch(() => []);
    return {
      ...{ storedPath, file, details, container: playbackContainer(details, row.path) },
      fileId: createHash('sha256').update(version).digest('hex').slice(0, 16),
      subtitleFiles: findSubtitleFiles(basename(storedPath), names),
    };
  }

  /** The best way to play a file, and one to fall back on. None when it does not play. */
  function waysToPlay(
    candidate: Candidate,
    request: PlaybackStartRequest,
    preferences: PlaybackPreferences,
  ): Way[] {
    const { details, container, storedPath, subtitleFiles } = candidate;
    const { audio, subtitles: asked, fileId = candidate.fileId, ...wishes } = request;
    // In another file, the same number may be another language. None is none in each.
    const isSameFile = fileId === candidate.fileId;
    const askedAudio = isSameFile ? audio : undefined;
    const askedSubtitles = isSameFile || asked === null ? asked : undefined;
    // A browser that plays only whole files plays only their main audio.
    const audioTracks = details.audio.filter(
      (track) => planPlayback(details, container, wishes, { audio: track }) !== null,
    );
    const canDraw = canConvertPicture(details, wishes);
    const subtitles = listSubtitles(details, subtitleFiles, dirname(storedPath), canDraw);
    function plan(audio: AudioTrack | undefined, withSubtitles = true): Way[] {
      const choice = withSubtitles
        ? chooseSubtitles(subtitles, askedSubtitles, preferences.subtitles, audio)
        : { chosen: null, forced: null };
      const picture = (choice.chosen ?? choice.forced)?.picture ?? null;
      const own = planPlayback(details, container, wishes, { audio, subtitles: picture });
      return own === null ? [] : [{ ...candidate, plan: own, audio, audioTracks, subtitles, choice }];
    }
    const wanted = chooseAudio({ ...details, audio: audioTracks }, askedAudio, preferences.audio);
    const [best] = plan(wanted);
    if (best === undefined) return [];
    // Unless the user picked them for this title, drawing subtitles is no reason
    // for not playing it, such as when the server is converting enough already.
    const draws = (best.choice.chosen ?? best.choice.forced)?.picture != null;
    return draws && askedSubtitles == null ? [best, ...plan(wanted, false)] : [best];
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

  /** The first that can start. Throws why the best one could not when none can. */
  async function startFirst(
    planned: readonly Way[],
    positionMs: number,
  ): Promise<Way & { conversion: Conversion | undefined }> {
    let reason: unknown = new PlaybackError(409, 'format_not_supported');
    for (const [index, candidate] of planned.entries()) {
      const { plan, storedPath, file, details } = candidate;
      if (plan.conversion === null) return { ...candidate, conversion: undefined };
      try {
        const conversion = await deps.conversions.start({
          ...{ path: storedPath, size: file.size, modifiedAt: file.modifiedAt },
          durationMs: details.durationMs,
          plan: plan.conversion,
          positionMs,
        });
        return { ...candidate, conversion };
      } catch (error) {
        // Another one may need no conversion, or less of it.
        if (!isAboutOneFile(error)) throw error;
        if (index === 0) reason = error;
      }
    }
    throw reason;
  }

  return {
    async nextEpisode(id, session) {
      if (!(await deps.mayOpenModule(session, MODULES.episode))) {
        throw new PlaybackError(404, 'not_found');
      }
      const next = await deps.store.nextEpisode(id);
      if (next === null) throw new PlaybackError(404, 'not_found');
      return next;
    },

    async start(request, session) {
      const { title, positionMs, replaces } = request;
      // First of all: a conversion that ends makes room for the next one.
      if (replaces != null) deps.sessions.end(replaces, session.userId);
      const moduleId = MODULES[title.type];
      if (!(await deps.mayOpenModule(session, moduleId))) throw new PlaybackError(404, 'not_found');
      const rows = await deps.store.files(title.type, title.id);
      if (rows === null) throw new PlaybackError(404, 'not_found');
      if (rows.length === 0) throw new PlaybackError(404, 'no_file');
      const present = rows.filter(({ gone }) => !gone);
      if (present.length === 0) throw new PlaybackError(404, 'file_gone');

      const preferences =
        title.type === 'track' ? {} : await deps.preferences.get(session.userId);
      const planned = (await candidates(present))
        .map((candidate) => waysToPlay(candidate, request, preferences))
        .filter((ways) => ways.length > 0)
        .sort(([a], [b]) => comparePlans(a!, b!))
        .flat();
      const started = await startFirst(planned, positionMs ?? 0);

      const { storedPath, file, details, container, plan, conversion } = started;
      const version = { path: storedPath, size: file.size, modifiedAt: file.modifiedAt };
      const type =
        conversion !== undefined || container === null ? HLS_TYPE : contentType(container, details);
      const { subtitles, choice } = started;
      const source = {
        ...{ userId: session.userId, moduleId, ...version, contentType: type, conversion },
        subtitles: new Map(
          subtitles.flatMap(({ dto, source: from }) => (from === null ? [] : [[dto.id, from]])),
        ),
      };
      const id = deps.sessions.start(source);
      return {
        id,
        fileId: started.fileId,
        streamUrl: `${API_PREFIX}/playback/sessions/${id}/${conversion === undefined ? 'stream' : `hls/${HLS_PLAYLIST}`}`,
        contentType: type,
        conversion:
          conversion === undefined
            ? null
            : {
                startMs: conversion.startMs,
                picture: (plan.conversion?.picture?.height ?? null) !== null,
                sound: plan.conversion?.sound?.convert ?? false,
              },
        quality: plan.quality,
        durationMs: details.durationMs,
        keepAliveSeconds: KEEP_ALIVE_SECONDS,
        container,
        video: details.video,
        audio: started.audioTracks,
        subtitles: subtitles.map(({ dto }) => dto),
        selection: {
          audio: started.audio?.index ?? null,
          subtitles: choice.chosen?.dto.id ?? null,
          forcedSubtitles: choice.forced?.dto.id ?? null,
        },
      };
    },
  };
}
