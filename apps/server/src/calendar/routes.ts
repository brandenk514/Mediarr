import type { RequestHandler } from 'express';
import type { Response } from 'express';
import {
  CALENDAR_MEDIA_TYPE,
  CALENDAR_RESPONSE_DTO,
  ERROR_RESPONSE,
  parseCalendarWindow,
  type CalendarItemDto,
  type CalendarMediaType,
} from '@mediarr/shared';

/**
 * GET /api/v1/calendar (#596): the cross-module calendar — episodes,
 * movies, albums and book editions with a release date in one window, in
 * one list. The window rules are the TV module's (#102), shared from
 * @mediarr/shared so both routes bound a window with one implementation;
 * a bad window answers 400 with the same static codes.
 */

export interface CalendarRouteDeps {
  buildItems(query: {
    start: Date;
    end: Date;
    mediaType: CalendarMediaType | null;
    now: Date;
  }): Promise<CalendarItemDto[]>;
}

export function createCalendarHandler(deps: CalendarRouteDeps): RequestHandler {
  return async (req, res: Response) => {
    const parsed = parseCalendarWindow(req.query as { start?: unknown; end?: unknown });
    if (!parsed.ok) {
      res.status(400).json(ERROR_RESPONSE.parse({ error: parsed.error }));
      return;
    }
    let mediaType: CalendarMediaType | null = null;
    if (req.query.mediaType !== undefined) {
      const type = CALENDAR_MEDIA_TYPE.safeParse(req.query.mediaType);
      if (!type.success) {
        res.status(400).json(ERROR_RESPONSE.parse({ error: 'invalid_media_type' }));
        return;
      }
      mediaType = type.data;
    }
    const items = await deps.buildItems({
      start: parsed.start,
      end: parsed.end,
      mediaType,
      now: new Date(),
    });
    res.json(CALENDAR_RESPONSE_DTO.parse({ start: parsed.startEcho, end: parsed.endEcho, items }));
  };
}