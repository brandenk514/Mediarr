import { useTranslation } from 'react-i18next';
import type { WorkType } from '../lib/discover';

/** Names the source of albums or books (#616), like `TmdbNotice`. */
export function WorksNotice({ type }: { type: WorkType }) {
  const { t } = useTranslation();
  return (
    <p className="max-w-[100ch] text-sm text-ink-muted">
      {type === 'album' ? t('works.fromMusicBrainz') : t('works.fromOpenLibrary')}
    </p>
  );
}
