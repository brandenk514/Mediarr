import {
  EPISODE_NAMING_DEFAULT_FORMAT,
  parseEpisodeNamingFormat,
  type EpisodeNamingDto,
  type EpisodeNamingPreviewDto,
} from '@mediarr/shared';
import { renderEpisodeFileName } from '@mediarr/module-tv';
import type { EpisodeNamingStore } from './store.js';

/**
 * Episode-naming service (issue #111): config + preview only — no disk
 * writes anywhere; actual file renaming is M10. Rendering itself is the
 * TV module's pure renderer; this layer validates the stored format and
 * assembles preview rows.
 */

/** Static error codes only — never derived from user input or upstream bodies. */
export class EpisodeNamingError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** Static parse reason for invalid formats. */
    readonly reason?: 'empty' | 'too_long' | 'unknown_placeholder',
    /** The offending `{...}` tokens when the reason is unknown_placeholder. */
    readonly unknownPlaceholders?: string[],
  ) {
    super(code);
    this.name = 'EpisodeNamingError';
  }
}

export interface EpisodeNamingServiceDeps {
  store: EpisodeNamingStore;
}

export interface EpisodeNamingService {
  /** The stored format, or the Sonarr-like default when nothing was PUT. */
  getFormat(): Promise<EpisodeNamingDto>;
  setFormat(format: string): Promise<EpisodeNamingDto>;
  /**
   * Renders one tracked episode. An explicit `format` previews an
   * in-progress edit live (issue #112) without storing anything; it is
   * validated exactly like a stored format. Omitted → the stored format.
   */
  preview(episodeId: string, format?: string): Promise<EpisodeNamingPreviewDto>;
}

export function createEpisodeNamingService(
  deps: EpisodeNamingServiceDeps,
): EpisodeNamingService {
  function assertValidFormat(format: string): string {
    const parsed = parseEpisodeNamingFormat(format);
    if (!parsed.ok) {
      throw new EpisodeNamingError(400, 'invalid_format', parsed.reason, parsed.unknown);
    }
    return parsed.format;
  }

  async function currentFormat(): Promise<string> {
    const stored = await deps.store.getFormat();
    return stored ?? EPISODE_NAMING_DEFAULT_FORMAT;
  }

  return {
    async getFormat() {
      return { format: await currentFormat() };
    },

    async setFormat(format) {
      const valid = assertValidFormat(format);
      await deps.store.setFormat(valid);
      return { format: valid };
    },

    async preview(episodeId, format) {
      const effectiveFormat =
        format !== undefined ? assertValidFormat(format) : await currentFormat();
      const row = await deps.store.getEpisodePreviewRow(episodeId);
      if (!row) {
        throw new EpisodeNamingError(404, 'episode_not_found');
      }
      const fileName = renderEpisodeFileName(effectiveFormat, {
        seriesTitle: row.seriesTitle,
        seasonNumber: row.seasonNumber,
        episodeNumber: row.episodeNumber,
        title: row.title,
      });
      return {
        episodeId,
        fileName,
        // An unassigned series previews as the bare filename — no directory.
        path: row.seriesPath === null ? null : `${row.seriesPath}/${fileName}`,
      };
    },
  };
}