import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { CalendarItemDto } from '@mediarr/shared';
import { separateEpisodes, videoType, type Release } from '../lib/calendar';
import { kindText } from '../lib/titles';
import { ArtworkImage } from './ArtworkImage';
import { isStarted } from '../lib/play-time';
import { useTileProgress } from '../lib/progress';
import { watchedTitle } from '../lib/watch';
import { useGetButton } from './GetButton';
import { ListRow, ROW_LINK_CLASS, RowList } from './ListRow';
import { MediaTypeBadge } from './MediaTypeBadge';
import { PlayLink } from './PlayLink';
import { PosterInWideTile, SMALL_INITIAL_CLASS } from './PosterTile';
import { TitleLink } from './TitleLink';

/** A release's artwork, filling its `relative` box, with the icon of its media type. */
export function ReleaseArtwork({ release }: { release: Release }) {
  const { title, artwork, poster, kind, status } = release;
  return (
    <span className="@container absolute inset-0 overflow-hidden rounded-sm bg-raised">
      <span
        className={`block size-full ${status === 'missing' ? 'brightness-[.62] grayscale-75' : ''}`}
      >
        <ArtworkImage
          src={artwork}
          name={title}
          fallbackClassName={SMALL_INITIAL_CLASS}
          fallback={
            poster === null ? undefined : <PosterInWideTile poster={poster} title={title} />
          }
        />
      </span>
      <MediaTypeBadge kind={kind} />
    </span>
  );
}

function dateTypeText(t: TFunction, type: CalendarItemDto['releaseDateType']): string {
  switch (type) {
    case 'theatrical':
      return t('calendar.inCinemas');
    case 'physical':
      return t('calendar.onDisc');
    default:
      return t('calendar.digital');
  }
}

/** What comes out, in a few words: "S1 E8", the artist or the author. */
export function releaseNote(t: TFunction, language: string, { kind, items }: Release): string {
  const [first, second] = items;
  if (first === undefined) return '';
  if (kind === 'movie') {
    return new Intl.ListFormat(language, { type: 'unit' }).format(
      items.map(({ releaseDateType }) => dateTypeText(t, releaseDateType)),
    );
  }
  if (kind !== 'series') return first.artistName ?? first.authorName ?? '';
  const season = first.seasonNumber;
  const episode = first.episodeNumber;
  if (second === undefined) {
    return season === 0
      ? t('calendar.special', { episode })
      : t('calendar.episode', { season, episode });
  }
  return items.length === 2 && season !== 0 && second.seasonNumber === season
    ? t('calendar.twoEpisodes', { season, first: episode, second: second.episodeNumber })
    : t('series.episodes.count', { count: items.length });
}

function statusText(t: TFunction, status: Release['status']): string {
  switch (status) {
    case 'in_library':
      return t('calendar.inLibrary');
    case 'missing':
      return t('library.missing');
    case 'not_out_yet':
      return t('calendar.notOutYet');
    case 'untracked':
      return t('calendar.notInLibrary');
  }
}

/** Play or Read, for a movie, an episode or a book in the library (#614, #440). */
function ReleasePlay({ release, name }: { release: Release; name: string }) {
  const { kind, getId, items } = release;
  const progress = useTileProgress(kind === 'book' ? kind : videoType(kind), getId);
  const { seriesId, seasonNumber } = items[0] ?? {};
  const watched =
    kind === 'series'
      ? watchedTitle(kind, seriesId ?? '', { id: getId, seasonNumber: seasonNumber ?? 1 })
      : watchedTitle(kind, getId, null);
  if (!progress?.canPlay || watched === null) return null;
  return <PlayLink title={watched} name={name} isStarted={isStarted(progress)} />;
}

function ReleaseRow({ release, highlighted }: { release: Release; highlighted: boolean }) {
  const { t, i18n } = useTranslation();
  const { title, kind, status, items } = release;
  const note = releaseNote(t, i18n.language, release);
  // Without a title of its own, an episode comes with that of its series.
  const episodeTitle = items[0]?.title;
  const what =
    kind === 'series' && episodeTitle !== undefined && episodeTitle !== title
      ? t('calendar.namedEpisode', { episode: note, title: episodeTitle })
      : note;
  const name =
    kind === 'series' ? t('calendar.namedEpisode', { episode: title, title: note }) : title;
  const { button, note: getNote } = useGetButton(
    { module: release.module, id: release.getId, name },
    'accent',
  );
  const isMissing = status === 'missing';
  return (
    <ListRow
      highlighted={highlighted}
      media={
        <span className="relative block aspect-video w-24 sm:w-31">
          <ReleaseArtwork release={release} />
        </span>
      }
      title={
        <TitleLink to={release.to} className={ROW_LINK_CLASS}>
          {title}
        </TitleLink>
      }
      detail={
        <>
          {what} <span className="sr-only">{kindText(t, kind, null)}</span>
          <p
            className={`font-semibold ${
              isMissing ? 'text-problem' : status === 'in_library' ? 'text-good' : 'text-ink'
            }`}
          >
            {statusText(t, status)}
          </p>
          {isMissing && getNote}
        </>
      }
      actions={
        isMissing
          ? button
          : status === 'in_library' && <ReleasePlay release={release} name={name} />
      }
    />
  );
}

/** Everything that comes out on one day, each with its state and what can be done about it. */
export function ReleaseRows({
  releases,
  highlighted,
}: {
  releases: Release[];
  /** The key of the release that was picked in the calendar. */
  highlighted?: string;
}) {
  const picked = releases.find(({ key }) => key === highlighted);
  return (
    <RowList>
      {separateEpisodes(releases).map((release) => (
        <ReleaseRow
          key={release.key}
          release={release}
          highlighted={picked?.items.includes(release.items[0]!) ?? false}
        />
      ))}
    </RowList>
  );
}
