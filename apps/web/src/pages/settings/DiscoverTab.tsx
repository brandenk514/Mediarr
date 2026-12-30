// Settings > Discover (#522, docs/design/settings-discover.webp): what
// Discover shows to everyone. Its rows (#525) and the rules for requests
// (#529 to #531) get sections of their own here.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DiscoverSettings } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { Switch } from '../../components/Switch';
import { api } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { DISCOVER_PREFERENCES_KEY } from '../../lib/discover-settings';
import { manageErrorText } from '../../lib/error-text';
import { usePageTitle } from '../../lib/page-title';
import {
  isIncomplete,
  languageChoice,
  LanguageField,
  RegionField,
  storedLanguages,
  type LanguageChoice,
} from './DiscoverFields';
import { SettingsRow, SettingsSection } from './SettingsSection';

const QUERY_KEY = ['discover-settings'];

export default function DiscoverTab() {
  const { t } = useTranslation();
  usePageTitle(t('settings.pageTitles.discover'));
  const isAdmin = useAuth().user?.role === 'admin';
  const settings = useQuery({
    queryKey: QUERY_KEY,
    queryFn: api.discoverSettings,
    enabled: isAdmin,
  });
  if (!isAdmin) {
    return <p className="text-sm text-ink-muted">{t('settings.tabs.adminOnly')}</p>;
  }
  return (
    <SettingsSection
      title={t('settings.discover.title')}
      description={t('settings.discover.description')}
    >
      {settings.data !== undefined ? (
        <SettingsForm saved={settings.data} />
      ) : settings.isError ? (
        <ErrorState onRetry={() => void settings.refetch()} isRetrying={settings.isFetching}>
          {t('settings.discover.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.discover.loading')}</LoadingState>
      )}
    </SettingsSection>
  );
}

/** What was changed and not saved yet. */
type Draft = Partial<Omit<DiscoverSettings, 'languages'> & { languages: LanguageChoice }>;

function SettingsForm({ saved }: { saved: DiscoverSettings }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>({});
  const [showsErrors, setShowsErrors] = useState(false);
  const save = useMutation({
    mutationFn: ({ settings }: { settings: DiscoverSettings; submitted: Draft }) =>
      api.setDiscoverSettings(settings),
    onSuccess: (settings, { submitted }) => {
      queryClient.setQueryData(QUERY_KEY, settings);
      queryClient.removeQueries({ queryKey: ['discover'] });
      void queryClient.invalidateQueries({ queryKey: DISCOVER_PREFERENCES_KEY });
      // What was changed since stays, for the next save.
      setDraft((current) => (current === submitted ? {} : current));
    },
  });

  const { languages, ...values } = {
    ...saved,
    languages: languageChoice(saved.languages),
    ...draft,
  };

  function change(changes: Draft) {
    setDraft((old) => ({ ...old, ...changes }));
    // While it runs, resetting would only hide it and let a second one overtake it.
    if (!save.isPending) save.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowsErrors(true);
    if (save.isPending || isIncomplete(languages)) return;
    save.mutate({
      settings: { ...values, languages: storedLanguages(languages) ?? [] },
      submitted: draft,
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <RegionField
          label={t('settings.discover.releaseRegion')}
          hint={t('settings.discover.releaseRegionHint')}
          value={values.releaseRegion}
          onChange={(region) => region !== null && change({ releaseRegion: region })}
        />
        <RegionField
          label={t('settings.discover.streamingRegion')}
          value={values.streamingRegion}
          onChange={(region) => region !== null && change({ streamingRegion: region })}
        />
        <LanguageField
          label={t('settings.discover.languages')}
          value={languages}
          showsError={showsErrors}
          onChange={(choice) => change({ languages: choice })}
        />
      </div>
      <div>
        <SettingsRow
          title={t('settings.discover.hideInLibrary')}
          meta={t('settings.discover.hideInLibraryHint')}
          actions={
            <Switch
              label={t('settings.discover.hideInLibrary')}
              hideLabel
              checked={values.hideInLibrary}
              onChange={(hideInLibrary) => change({ hideInLibrary })}
            />
          }
        />
        <SettingsRow
          title={t('settings.discover.hideRequested')}
          meta={t('settings.discover.hideRequestedHint')}
          actions={
            <Switch
              label={t('settings.discover.hideRequested')}
              hideLabel
              checked={values.hideRequested}
              onChange={(hideRequested) => change({ hideRequested })}
            />
          }
        />
      </div>
      {save.isError && (
        <ErrorMessage className="text-[15px]">{manageErrorText(t, save.error)}</ErrorMessage>
      )}
      {save.isSuccess && Object.keys(draft).length === 0 && (
        <SuccessMessage className="text-[15px]">{t('settings.discover.saved')}</SuccessMessage>
      )}
      <Button type="submit" variant="accent" aria-disabled={save.isPending}>
        {t('settings.discover.save')}
      </Button>
    </form>
  );
}
