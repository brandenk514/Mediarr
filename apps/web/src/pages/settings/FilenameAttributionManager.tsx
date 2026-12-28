// TV filename→series attribution opt-in (issues #98/#120) — moved from the
// old monolithic Settings.tsx into the TV tab (issue #206), redesigned by
// #598 (docs/design/settings-tv.webp): one section with the setting as a
// switch.
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api';
import { Switch } from '../../components/Switch';
import { filenameAttributionErrorText } from './helpers';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { SettingsSection } from './SettingsSection';

/**
 * Filename→series attribution opt-in (issue #98, UI in #120): a single
 * boolean behind a switch. The server owns the semantics — the import
 * worker reads the setting per run, so saving here applies to the next
 * import with no restart.
 */
export function FilenameAttributionManager() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: ['filename-attribution'],
    queryFn: api.filenameAttribution,
  });
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const saveMutation = useMutation({
    mutationFn: (enabled: boolean) => api.setFilenameAttribution(enabled),
  });

  const enabled = query.data?.enabled ?? false;

  function handleToggle(checked: boolean) {
    setError(null);
    setSaved(false);
    saveMutation.mutate(checked, {
      onSuccess: () => {
        setSaved(true);
        queryClient.invalidateQueries({ queryKey: ['filename-attribution'] });
      },
      onError: (err) => setError(filenameAttributionErrorText(err)),
    });
  }

  return (
    <SettingsSection
      title={t('settings.tabs.tv.attributionTitle')}
      description={t('settings.tabs.tv.attributionDescription')}
    >
      {query.isError && (
        <ErrorMessage>
          {filenameAttributionErrorText(query.error)}
        </ErrorMessage>
      )}
      <div className="max-w-[75ch]">
        <Switch
          label={t('settings.tabs.tv.attributionSwitch')}
          checked={enabled}
          disabled={query.isLoading || saveMutation.isPending}
          onChange={handleToggle}
        />
      </div>
      {error && <ErrorMessage>{error}</ErrorMessage>}
      {saved && (
        <SuccessMessage>{t('settings.tabs.tv.attributionSaved')}</SuccessMessage>
      )}
    </SettingsSection>
  );
}