// Says what files are (#645, docs/design/settings-unmatched.webp): the best
// guesses, and a search by title or id. For one or many files.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  UNMATCHED_MATCH_LIMIT,
  type MatchFilesRequest,
  type MatchedModule,
  type TitleChoice,
} from '@mediarr/shared';
import { api } from '../lib/api';
import { kindText, type MediaKind } from '../lib/titles';
import { useShowToast } from '../lib/toast';
import {
  matchedText,
  matchErrorText,
  providerErrorText,
  providerName,
  refreshAfterMatch,
} from '../lib/unmatched-files';
import { ArtworkImage } from './ArtworkImage';
import { Button } from './Button';
import { TextField } from './fields';
import { ListRow, RowList } from './ListRow';
import { ErrorMessage } from './Message';
import { SearchForm } from './SearchForm';
import { LoadingState } from './states';

const KIND_OF: Record<MatchedModule, MediaKind> = {
  movies: 'movie',
  tv: 'series',
  music: 'album',
  books: 'book',
};

function questionText(t: TFunction, module: MatchedModule, count: number): string {
  switch (module) {
    case 'movies':
      return t('unmatched.question.movie', { count });
    case 'tv':
      return t('unmatched.question.series', { count });
    case 'music':
      return t('unmatched.question.album', { count });
    case 'books':
      return t('unmatched.question.book', { count });
  }
}

function searchHint(t: TFunction, module: MatchedModule): string {
  return module === 'movies' || module === 'tv'
    ? t('unmatched.searchVideo')
    : t('unmatched.searchWork', { provider: providerName(t, module) });
}

/** "1952 series, 2 seasons. All 8 episode numbers fit" */
function detailText(t: TFunction, module: MatchedModule, title: TitleChoice): string {
  // eslint-disable-next-line security/detect-object-injection -- one of the four modules
  const kind = kindText(t, KIND_OF[module], title.year);
  const isWork = module === 'music' || module === 'books';
  const facts = [title.creator, isWork ? title.year : kind].filter((fact) => fact !== null);
  if (facts.length === 0) facts.push(kind);
  if (title.seasons !== null && title.seasons > 0) {
    facts.push(t('unmatched.seasons', { count: title.seasons }));
  }
  const parts = [facts.join(', ')];
  if (title.episodesFit !== null) {
    const { fit, of: count } = title.episodesFit;
    parts.push(
      fit === count
        ? t('unmatched.allFit', { count })
        : t('unmatched.someFit', { fit, count }),
    );
  }
  if (title.titleId !== null) parts.push(t('unmatched.inLibrary'));
  return parts.join('. ');
}

const nameOf = (t: TFunction, { title, year }: TitleChoice) =>
  year === null ? title : t('manage.match.nameWithYear', { title, year });

/** A whole number of zero or more; null for anything else. */
const toNumber = (text: string) => (/^\d{1,4}$/.test(text.trim()) ? Number(text) : null);

export function TitleChooser({
  module,
  fileIds,
  mark,
  asksEpisode = false,
  currentTitleId,
  heading: Heading = 'h4',
  onMatched,
}: {
  module: MatchedModule;
  fileIds: readonly string[];
  /** The `data-mark` of the button that opened it, where the focus goes back to after Undo. */
  mark: string;
  /** For one file of a series whose name does not say which episode it is. */
  asksEpisode?: boolean;
  /** The title that the files have now. */
  currentTitleId?: string;
  /** Its headings: `h3` on a page whose files have no heading above them. */
  heading?: 'h3' | 'h4';
  onMatched: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const show = useShowToast();
  const [query, setQuery] = useState('');
  const [season, setSeason] = useState('');
  const [episode, setEpisode] = useState('');
  const isTooMany = fileIds.length > UNMATCHED_MATCH_LIMIT;

  const guesses = useQuery({
    queryKey: ['title-guesses', module, fileIds],
    queryFn: () => api.titleGuesses({ module, fileIds: [...fileIds] }),
    enabled: !isTooMany,
  });
  const search = useMutation({
    mutationFn: ({ text }: { text: string; files: string }) =>
      api.titleSearch({ module, query: text, fileIds: [...fileIds] }),
  });
  const match = useMutation({
    mutationFn: ({ title }: { title: TitleChoice; isByKeyboard: boolean }) =>
      api.matchFiles({ module, fileIds: [...fileIds], title: chosen(title), episode: place() }),
    onSuccess: async (answer, { isByKeyboard }) => {
      show({
        text: matchedText(t, answer),
        returnTo: isByKeyboard ? mark : undefined,
        undo: async () => {
          await api.undoMatch(answer.fileIds);
          await refreshAfterMatch(queryClient);
        },
      });
      onMatched();
      await refreshAfterMatch(queryClient);
    },
  });

  function place(): MatchFilesRequest['episode'] {
    const numbers = { season: toNumber(season), episode: toNumber(episode) };
    if (!asksEpisode || numbers.season === null || numbers.episode === null) return null;
    return { season: numbers.season, episode: numbers.episode };
  }
  // Half a number would be left out without a word.
  const isHalf = asksEpisode && (season !== '' || episode !== '') && place() === null;
  const isBlocked = match.isPending || isHalf;

  if (isTooMany) {
    return (
      <p role="status" className="rounded-lg bg-surface px-4.5 py-4 text-ink-soft">
        {t('unmatched.tooMany', { limit: UNMATCHED_MATCH_LIMIT, count: fileIds.length })}
      </p>
    );
  }

  const found = search.data;
  // With other files selected since, what a search found still holds, but not
  // how many of their episode numbers fit.
  const isForThese = found === undefined || search.variables?.files === fileIds.join();
  const titles = (found ?? guesses.data)?.titles;
  // Without the provider's answer, "no matches" would be a guess.
  const isNoAnswer = found?.providerError != null && found.titles.length === 0;
  const isLoading = search.isPending || (found === undefined && guesses.isPending);
  const failed = search.isError ? search.error : found === undefined ? guesses.error : null;

  return (
    <div className="space-y-4 rounded-lg bg-surface px-4.5 py-4">
      <div className="space-y-2">
        <Heading className="text-[15px] font-medium text-ink-soft">
          {questionText(t, module, fileIds.length)}
        </Heading>
        <SearchForm
          label={searchHint(t, module)}
          buttonLabel={t('unmatched.searchAt', { provider: providerName(t, module) })}
          query={query}
          onChange={(text) => {
            setQuery(text);
            // An empty field brings the guesses back.
            if (text === '') search.reset();
          }}
          onSearch={(text) => search.mutate({ text, files: fileIds.join() })}
          isBlocked={search.isPending || match.isPending}
        />
      </div>
      {asksEpisode && (
        <div className="space-y-1.5">
          <div className="grid max-w-72 grid-cols-2 gap-3">
            <TextField
              label={t('unmatched.season')}
              inputMode="numeric"
              value={season}
              onChange={(event) => setSeason(event.target.value)}
            />
            <TextField
              label={t('unmatched.episode')}
              inputMode="numeric"
              value={episode}
              onChange={(event) => setEpisode(event.target.value)}
            />
          </div>
          <p className={`text-sm ${isHalf ? 'text-accent-ink' : 'text-ink-muted'}`}>
            {isHalf ? t('unmatched.episodeIncomplete') : t('unmatched.episodeHint')}
          </p>
        </div>
      )}

      {match.isPending && <LoadingState>{t('unmatched.matching')}</LoadingState>}
      {match.isError && (
        <ErrorMessage className="text-base">{matchErrorText(t, module, match.error)}</ErrorMessage>
      )}
      {failed !== null && (
        <ErrorMessage className="text-base">{matchErrorText(t, module, failed)}</ErrorMessage>
      )}
      {found?.providerError != null && (
        <p role="status" className="text-accent-ink">
          {providerErrorText(t, module, found.providerError)}
        </p>
      )}
      {isLoading && (
        <LoadingState>
          {search.isPending
            ? t('unmatched.searching', { provider: providerName(t, module) })
            : t('unmatched.loadingGuesses')}
        </LoadingState>
      )}
      {!isLoading && !isNoAnswer && titles !== undefined && (
        <div className="space-y-2">
          <Heading className="text-[15px] font-semibold text-ink-soft">
            {found === undefined ? t('unmatched.guesses') : t('unmatched.found')}
          </Heading>
          {titles.length === 0 ? (
            <p role="status" className="text-ink-soft">
              {found === undefined ? t('unmatched.noGuesses') : t('manage.match.none')}
            </p>
          ) : (
            <RowList>
              {titles.map((title) => (
                <ListRow
                  key={`${title.titleId} ${title.providerId}`}
                  media={
                    <ArtworkImage
                      src={title.posterUrl}
                      name={title.title}
                      imageClassName={`w-10 rounded-[3px] object-cover ${module === 'music' ? 'h-10' : 'h-15'}`}
                      fallbackClassName={`grid w-10 place-items-center rounded-[3px] bg-control text-lg font-bold text-ink-soft ${module === 'music' ? 'h-10' : 'h-15'}`}
                    />
                  }
                  title={title.title}
                  detail={detailText(t, module, isForThese ? title : { ...title, episodesFit: null })}
                  status={
                    title.titleId !== null && title.titleId === currentTitleId
                      ? { text: t('unmatched.current') }
                      : undefined
                  }
                  actions={
                    title.titleId !== null && title.titleId === currentTitleId && !asksEpisode ? undefined : (
                      <Button
                        aria-label={t('manage.match.useNamed', { name: nameOf(t, title) })}
                        aria-disabled={isBlocked}
                        onClick={(event) => {
                          if (!isBlocked) match.mutate({ title, isByKeyboard: event.detail === 0 });
                        }}
                      >
                        {t('manage.match.use')}
                      </Button>
                    )
                  }
                />
              ))}
            </RowList>
          )}
        </div>
      )}
    </div>
  );
}

function chosen({ titleId, providerId, year }: TitleChoice): MatchFilesRequest['title'] {
  return titleId === null ? { providerId: providerId ?? '', year } : { titleId };
}
