import type { CalendarItemDto } from '@mediarr/shared';

/** An entry of the calendar API; what is not given is empty. */
export function calendarItem(
  item: Pick<CalendarItemDto, 'mediaType' | 'id' | 'date'> & Partial<CalendarItemDto>,
): CalendarItemDto {
  return {
    title: item.id,
    status: 'not_out_yet',
    seriesTitle: null,
    seriesId: null,
    seasonNumber: null,
    episodeNumber: null,
    stillUrl: null,
    seriesPosterUrl: null,
    seriesBackdropUrl: null,
    posterUrl: null,
    releaseDateType: null,
    artistName: null,
    bookId: null,
    authorName: null,
    ...item,
  };
}

export function calendarEpisode(
  series: string,
  episodeNumber: string,
  date: string,
  more: Partial<CalendarItemDto> = {},
): CalendarItemDto {
  return calendarItem({
    mediaType: 'tv',
    id: `${series}-${episodeNumber}`,
    seriesId: series,
    seriesTitle: series,
    title: `Part ${episodeNumber}`,
    seasonNumber: 1,
    episodeNumber,
    date,
    ...more,
  });
}
