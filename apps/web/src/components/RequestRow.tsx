import type { ReactNode } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { MediaRequestDto } from '@mediarr/shared';
import { useAuth } from '../lib/auth';
import { addDays, localDay } from '../lib/calendar';
import { dayText } from '../lib/dates';
import { useShownKinds } from '../lib/discover';
import { buttonsId, requestAddress, requestKind } from '../lib/requests';
import { kindText } from '../lib/titles';
import { ArtworkImage } from './ArtworkImage';
import { ListRow, ROW_LINK_CLASS } from './ListRow';
import { MediaTypeBadge } from './MediaTypeBadge';
import { ErrorMessage } from './Message';
import { PosterInWideTile, SMALL_INITIAL_CLASS } from './PosterTile';
import { TitleLink } from './TitleLink';

/** "Sam asked today at 3:10 PM.", by the user's own clock. */
function askedText(
  t: TFunction,
  language: string,
  { requestedAt, requestedBy: { username: name } }: MediaRequestDto,
  isOwn: boolean,
): string {
  const moment = new Date(requestedAt);
  const day = localDay(moment);
  const today = localDay(new Date());
  if (day === today) {
    const time = moment.toLocaleTimeString(language, { timeStyle: 'short' });
    return isOwn ? t('requests.asked.youToday', { time }) : t('requests.asked.today', { name, time });
  }
  if (day === addDays(today, -1)) {
    return isOwn ? t('requests.asked.youYesterday') : t('requests.asked.yesterday', { name });
  }
  const isThisYear = day.slice(0, 4) === today.slice(0, 4);
  const date = dayText(day, language, isThisYear ? {} : { year: 'numeric' });
  return isOwn ? t('requests.asked.youOn', { date }) : t('requests.asked.on', { name, date });
}

/** "1927 movie", or "Book by H. G. Wells". */
function whatText(t: TFunction, request: MediaRequestDto): string {
  const { creator: name, year } = request;
  const kind = requestKind(request);
  if (name !== null && kind === 'album') return t('kinds.albumBy', { name });
  if (name !== null && kind === 'book') return t('kinds.bookBy', { name });
  return kindText(t, kind, year);
}

/** One request on the Requests page, with what became of it and what can be done. */
export function RequestRow({
  request,
  status,
  dimmed = false,
  error,
  actions,
}: {
  request: MediaRequestDto;
  status?: { text: string; tone?: 'good' };
  /** There is nothing to watch, hear or read yet. */
  dimmed?: boolean;
  /** Why the last thing that was tried did not work. */
  error?: string;
  actions?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const isOwn = useAuth().user?.id === request.requestedBy.id;
  const shown = useShownKinds();
  const { title, posterUrl, profileName } = request;
  const kind = requestKind(request);
  const address = requestAddress(request, shown);
  return (
    <ListRow
      media={
        <span className="@container relative block aspect-video w-24 overflow-hidden rounded-sm bg-raised sm:w-35.5">
          <span className={`block size-full ${dimmed ? 'brightness-[.62] grayscale-75' : ''}`}>
            <ArtworkImage
              src={null}
              name={title}
              fallbackClassName={SMALL_INITIAL_CLASS}
              fallback={posterUrl && <PosterInWideTile poster={posterUrl} title={title} />}
            />
          </span>
          <MediaTypeBadge kind={kind} />
        </span>
      }
      title={
        address === null ? (
          title
        ) : (
          <TitleLink to={address} className={ROW_LINK_CLASS}>
            {title}
          </TitleLink>
        )
      }
      detail={
        <>
          <p>
            {t('requests.detail', {
              kind: whatText(t, request),
              asked: askedText(t, i18n.language, request, isOwn),
            })}
          </p>
          {profileName !== null && request.status === 'pending' && (
            <p>{t('requests.profile', { name: profileName })}</p>
          )}
          {status && (
            <p className={`font-semibold ${status.tone === 'good' ? 'text-good' : 'text-ink'}`}>
              {status.text}
            </p>
          )}
          {error !== undefined && (
            <ErrorMessage className="max-w-[80ch] text-[15px]">{error}</ErrorMessage>
          )}
        </>
      }
      actions={actions && <div id={buttonsId(request)} className="flex flex-wrap gap-2">{actions}</div>}
    />
  );
}
