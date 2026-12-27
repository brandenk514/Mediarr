import type { UseQueryResult } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { TvGrabDto } from '@mediarr/shared';
import { dateTimeText } from '../lib/dates';
import { grabFailureText, releaseFacts } from '../lib/grab-helpers';
import { ListRow, RowList } from './ListRow';
import { ErrorState } from './states';
import { TitleSection } from './TitleSection';

type Grab = Omit<TvGrabDto, 'seriesId'>;

/**
 * What was sent to download clients for one item (#29, #145, #161, #176).
 * Shows nothing until there is something to show.
 */
export function GrabHistory({ query }: { query: UseQueryResult<{ grabs: Grab[] }> }) {
  const { t, i18n } = useTranslation();
  const grabs = query.data?.grabs ?? [];
  // Trying again after a first load that failed resets the error, but not that it was fetched.
  const hasFailed = query.isError || (query.isPending && query.isFetched);
  if (grabs.length === 0 && !hasFailed) {
    return null;
  }

  const statuses = {
    sent: { text: t('grabs.status.sent') },
    imported: { text: t('grabs.status.imported'), tone: 'good' },
    failed: { text: t('grabs.status.failed'), tone: 'problem' },
  } as const;

  return (
    <TitleSection title={t('grabs.title')} note={t('grabs.note')}>
      {hasFailed && (
        <ErrorState onRetry={() => void query.refetch()} isRetrying={query.isFetching}>
          {t('grabs.error')}
        </ErrorState>
      )}
      {grabs.length > 0 && (
        <RowList>
          {grabs.map((grab) => (
            <ListRow
              key={grab.id}
              title={grab.title}
              detail={
                <>
                  <p>
                    {[
                      grab.clientName,
                      ...releaseFacts(t, grab),
                      dateTimeText(grab.createdAt, i18n.language),
                    ].join(' · ')}
                  </p>
                  {grab.status === 'failed' && grab.reason !== null && (
                    <p className="text-problem">{grabFailureText(t, grab.reason)}</p>
                  )}
                </>
              }
              status={statuses[grab.status]}
            />
          ))}
        </RowList>
      )}
    </TitleSection>
  );
}
