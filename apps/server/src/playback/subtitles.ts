import type { PlaybackCuesDto } from '@mediarr/shared';
import type { MediaFileAccess, OpenMediaFile } from '../media-files/access.js';
import { runTool } from '../media-files/run-tool.js';
import { subtitleArgs, timeOfPicture } from './ffmpeg-args.js';
import { decodeSubtitles, parseSubtitles } from './subtitle-text.js';
import type { SubtitleSource } from './tracks.js';

/**
 * Reads the text of subtitles for a player (issue #611). Those inside a video
 * are spread all over it, so reading them all means reading all of a file of
 * many gigabytes. The player gets them a piece at a time instead, from where
 * the viewer is.
 */

export class SubtitleError extends Error {
  readonly code = 'subtitles_failed';
  constructor() {
    super('subtitles_failed');
    this.name = 'SubtitleError';
  }
}

/** At once from inside a video. The largest films need a gigabyte read for it. */
const PIECE_MS = 90_000;
/** Subtitles that began so much earlier may still be on the screen. */
const LEAD_MS = 10_000;
/** Text may be stored a little after the picture that it goes with. */
const LAG_MS = 2_000;
/** Below the 60 s of a proxy in front. */
const TIMEOUT_MS = 50_000;
/** A slow drive then gives a shorter piece, instead of none however often it is asked. */
const SLOW_AFTER_MS = 35_000;
const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
/** A film has about 100 KB. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Files often say that they are a little longer than they are. */
const MISSING_END_MS = 30_000;
const MISSING_END_SHARE = 0.05;

export interface SubtitleReader {
  /** Throws SubtitleError, MediaFileError or ToolMissingError. */
  cues(
    video: { path: string; size: number; modifiedAt: Date },
    source: SubtitleSource,
    fromMs: number,
    signal: AbortSignal,
  ): Promise<PlaybackCuesDto>;
}

async function readAll(file: OpenMediaFile, signal: AbortSignal): Promise<Buffer> {
  if (file.size > MAX_FILE_BYTES) throw new SubtitleError();
  const content = Buffer.alloc(file.size);
  let length = 0;
  while (length < content.length) {
    signal.throwIfAborted();
    const read = await file.read(content.subarray(length), length);
    if (read === 0) break;
    length += read;
  }
  return content.subarray(0, length);
}

export function createSubtitleReader({
  access,
  command = 'ffmpeg',
  pieceMs = PIECE_MS,
  slowAfterMs = SLOW_AFTER_MS,
}: {
  access: Pick<MediaFileAccess, 'open'>;
  command?: string;
  pieceMs?: number;
  slowAfterMs?: number;
}): SubtitleReader {
  async function withFile<T>(path: string, task: (file: OpenMediaFile) => Promise<T>): Promise<T> {
    const file = await access.open(path);
    try {
      return await task(file);
    } finally {
      // Waits for its turn, and for a drive that is offline, so not awaited.
      file.close().catch(() => undefined);
    }
  }

  return {
    async cues(video, source, fromMs, signal) {
      if (source.kind === 'file') {
        const content = await withFile(source.path, (file) => readAll(file, signal));
        const text = decodeSubtitles(content, source.language);
        return { cues: parseSubtitles(text, source.format), untilMs: null };
      }

      let untilMs = fromMs + pieceMs;
      const { index, isAss, videoIndex, durationMs } = source;
      const pictureTime = timeOfPicture();
      let reachedMs = 0;
      const slowAt = performance.now() + slowAfterMs;
      const { end, stdout } = await withFile(video.path, (file) => {
        if (
          file.size !== video.size ||
          file.modifiedAt.getTime() !== video.modifiedAt.getTime()
        ) {
          throw new SubtitleError();
        }
        return runTool({
          command,
          args: subtitleArgs(index, videoIndex, Math.max(0, fromMs - LEAD_MS)),
          inputFd: file.handle.fd,
          timeoutMs: TIMEOUT_MS,
          maxOutputBytes: MAX_OUTPUT_BYTES,
          background: false,
          signal,
          // Subtitles can be far apart, so only the picture says how far it is.
          isEnough(line) {
            reachedMs = Math.max(reachedMs, pictureTime(line) ?? 0);
            // Only once there is something new, or the next one asks for the same.
            const isSlow = performance.now() >= slowAt && reachedMs >= fromMs + LAG_MS + 1_000;
            if (isSlow) untilMs = Math.min(untilMs, Math.floor(reachedMs) - LAG_MS);
            return reachedMs >= untilMs + LAG_MS;
          },
        });
      });
      if (end !== 'exited') throw new SubtitleError();
      const isOver = reachedMs < untilMs + LAG_MS;
      const missingMs = (durationMs ?? 0) - Math.max(reachedMs, fromMs);
      // ffmpeg takes a drive that went away for the end of the file.
      if (isOver && missingMs > Math.max(MISSING_END_MS, (durationMs ?? 0) * MISSING_END_SHARE)) {
        throw new SubtitleError();
      }
      const cues = parseSubtitles(stdout, isAss ? 'ass' : 'converted').filter(
        ({ startMs, endMs }) => endMs > fromMs && (isOver || startMs < untilMs),
      );
      return { cues, untilMs: isOver ? null : untilMs };
    },
  };
}
