// The files of a title in its Manage tab (#645, docs/design/movie-manage.webp).
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { TitleFile, TitleFilesQuery } from '@mediarr/shared';
import { api } from '../lib/api';
import { manageErrorText } from '../lib/error-text';
import { formatReleaseSize, qualityBadgeText } from '../lib/media-helpers';
import { useShowToast } from '../lib/toast';
import { chooseMark, focusRowSoon, refreshAfterMatch } from '../lib/unmatched-files';
import { bookQualityBadgeText } from '../pages/book-helpers';
import { musicQualityBadgeText } from '../pages/music-helpers';
import { Button } from './Button';
import { ListRow, RowList } from './ListRow';
import { ErrorState, LoadingState } from './states';
import { TitleChooser } from './TitleChooser';

const SHOWN_AT_FIRST = 4;
/** How long, and how often, the list is asked for again after "Scan this folder". */
const FOLLOW_MS = 30_000;
const FOLLOW_EVERY_MS = 3_000;

function qualityText({ quality }: TitleFile): string | null {
  if (quality === null) return null;
  if ('resolution' in quality) return qualityBadgeText(quality);
  return 'bitrateKbps' in quality ? musicQualityBadgeText(quality) : bookQualityBadgeText(quality);
}

function roleText(t: TFunction, role: TitleFile['role']): string | null {
  switch (role) {
    case 'default':
      return t('title.files.default');
    case 'other':
      return t('title.files.other');
    case 'no_episode':
      return t('title.files.noEpisode');
    case null:
      return null;
  }
}

/** "1080p web, 7.2 GB. Plays by default" */
function factsText(t: TFunction, file: TitleFile): string {
  const facts = [qualityText(file), formatReleaseSize(file.size)].filter((fact) => fact !== null);
  return [
    facts.join(', '),
    roleText(t, file.role),
    file.isMissing ? t('title.files.missing') : null,
  ]
    .filter((part) => part !== null)
    .join('. ');
}

/** For admins only: it shows where the files are, and moves them to other titles. */
export function TitleFiles({ module, titleId }: TitleFilesQuery) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const [isAll, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [isFollowing, setFollowing] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const files = useQuery({
    queryKey: ['title-files', module, titleId],
    queryFn: () => api.titleFiles({ module, titleId }),
    refetchInterval: isFollowing ? FOLLOW_EVERY_MS : false,
  });
  const scan = useMutation({
    mutationFn: () => api.scanTitleFolder({ module, titleId }),
    onSuccess: () => {
      setFollowing(true);
      show({ text: t('title.files.scanStarted') });
    },
    onError: (error) => show({ text: manageErrorText(t, error) }),
  });

  useEffect(() => {
    if (!isFollowing) return;
    const timer = setTimeout(() => {
      setFollowing(false);
      // The scan may have changed more of the title than its files.
      void refreshAfterMatch(queryClient);
    }, FOLLOW_MS);
    return () => clearTimeout(timer);
  }, [isFollowing, queryClient]);

  const rows = files.data?.files;
  const shown = isAll ? rows : rows?.slice(0, SHOWN_AT_FIRST);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="text-lg font-bold">{t('title.files.title')}</h3>
        {rows !== undefined && rows.length > 0 && (
          <Button
            aria-disabled={scan.isPending || isFollowing}
            onClick={() => {
              if (!scan.isPending && !isFollowing) scan.mutate();
            }}
          >
            {t('title.files.scan')}
          </Button>
        )}
      </div>
      {rows === undefined &&
        (files.isError ? (
          <ErrorState onRetry={() => void files.refetch()} isRetrying={files.isFetching}>
            {t('title.files.error')}
          </ErrorState>
        ) : (
          <LoadingState>{t('title.files.loading')}</LoadingState>
        ))}
      {rows?.length === 0 && <p className="text-ink-soft">{t('title.files.none')}</p>}
      {shown !== undefined && shown.length > 0 && (
        <div ref={listRef}>
          <RowList>
            {shown.map((file) => {
              const mark = chooseMark(file.id);
              const isOpen = open === file.id;
              return (
                <ListRow
                  key={file.id}
                  title={<span title={file.path}>{file.name}</span>}
                  detail={factsText(t, file)}
                  actions={
                    <Button
                      data-mark={mark}
                      aria-expanded={isOpen}
                      aria-label={t(isOpen ? 'unmatched.closeNamed' : 'title.files.wrongTitleNamed', {
                        name: file.name,
                      })}
                      onClick={() => setOpen(isOpen ? null : file.id)}
                    >
                      {isOpen ? t('unmatched.close') : t('title.files.wrongTitle')}
                    </Button>
                  }
                >
                  {isOpen && (
                    <TitleChooser
                      module={module}
                      fileIds={[file.id]}
                      mark={mark}
                      asksEpisode={file.role === 'no_episode'}
                      currentTitleId={titleId}
                      onMatched={() => setOpen(null)}
                    />
                  )}
                </ListRow>
              );
            })}
          </RowList>
        </div>
      )}
      {!isAll && rows !== undefined && rows.length > SHOWN_AT_FIRST && (
        <Button
          onClick={() => {
            setAll(true);
            // The button goes away.
            focusRowSoon(() => listRef.current?.firstElementChild, SHOWN_AT_FIRST);
          }}
        >
          {t('title.files.showAll', { count: rows.length })}
        </Button>
      )}
    </section>
  );
}
