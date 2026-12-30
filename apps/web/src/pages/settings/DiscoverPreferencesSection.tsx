// The regions and languages of Discover that users choose for themselves
// (#522), below their account. Left out while Discover is hidden (#166).
import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { DiscoverPreferences, DiscoverPreferencesDto } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api } from '../../lib/api';
import { useShownTypes } from '../../lib/discover';
import { DISCOVER_PREFERENCES_KEY, useDiscoverPreferences } from '../../lib/discover-settings';
import { manageErrorText } from '../../lib/error-text';
import {
  isIncomplete,
  languageChoice,
  LanguageField,
  RegionField,
  storedLanguages,
  type LanguageChoice,
} from './DiscoverFields';
import { SettingsSection } from './SettingsSection';

export function DiscoverPreferencesSection() {
  const shown = useShownTypes();
  return shown !== undefined && shown.length > 0 && <Preferences />;
}

function Preferences() {
  const { t } = useTranslation();
  const preferences = useDiscoverPreferences();
  return (
    <SettingsSection
      title={t('settings.discover.ownTitle')}
      description={t('settings.discover.ownDescription')}
    >
      {preferences.data !== undefined ? (
        <PreferencesForm saved={preferences.data} />
      ) : preferences.isError ? (
        <ErrorState onRetry={() => void preferences.refetch()} isRetrying={preferences.isFetching}>
          {t('settings.discover.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.discover.loading')}</LoadingState>
      )}
    </SettingsSection>
  );
}

/** What was changed and not saved yet. */
type Draft = Partial<Omit<DiscoverPreferences, 'languages'> & { languages: LanguageChoice }>;

function PreferencesForm({ saved: { own, defaults } }: { saved: DiscoverPreferencesDto }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>({});
  const [showsErrors, setShowsErrors] = useState(false);
  const save = useMutation({
    mutationFn: ({ preferences }: { preferences: DiscoverPreferences; submitted: Draft }) =>
      api.setDiscoverPreferences(preferences),
    onSuccess: (saved, { submitted }) => {
      queryClient.setQueryData(DISCOVER_PREFERENCES_KEY, saved);
      queryClient.removeQueries({ queryKey: ['discover'] });
      // What was changed since stays, for the next save.
      setDraft((current) => (current === submitted ? {} : current));
    },
  });

  const { languages, ...regions } = {
    ...own,
    languages: languageChoice(own.languages),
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
      preferences: { ...regions, languages: storedLanguages(languages) },
      submitted: draft,
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-3">
        <RegionField
          label={t('settings.discover.releaseRegion')}
          value={regions.releaseRegion}
          serverDefault={defaults.releaseRegion}
          onChange={(releaseRegion) => change({ releaseRegion })}
        />
        <RegionField
          label={t('settings.discover.streamingRegion')}
          value={regions.streamingRegion}
          serverDefault={defaults.streamingRegion}
          onChange={(streamingRegion) => change({ streamingRegion })}
        />
        <LanguageField
          label={t('settings.discover.languages')}
          value={languages}
          serverDefault={defaults.languages}
          showsError={showsErrors}
          onChange={(choice) => change({ languages: choice })}
        />
      </div>
      {save.isError && (
        <ErrorMessage className="text-[15px]">{manageErrorText(t, save.error)}</ErrorMessage>
      )}
      {save.isSuccess && Object.keys(draft).length === 0 && (
        <SuccessMessage className="text-[15px]">{t('settings.discover.ownSaved')}</SuccessMessage>
      )}
      <Button type="submit" aria-disabled={save.isPending}>
        {t('settings.discover.save')}
      </Button>
    </form>
  );
}
