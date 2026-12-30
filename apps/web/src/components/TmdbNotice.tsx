import { useTranslation } from 'react-i18next';

/** Names TMDB as the source, in the words its terms of use ask for. */
export function TmdbNotice({
  streaming = false,
}: {
  /** Next to anything about streaming services, whose data TMDB has from JustWatch. */
  streaming?: boolean;
}) {
  const { t } = useTranslation();
  return (
    <p className="max-w-[100ch] text-sm text-ink-muted">
      {streaming ? t('discover.tmdbStreaming') : t('discover.tmdb')}
    </p>
  );
}
