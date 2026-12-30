// How much of the server converting videos may use (#609).
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { PLAYBACK_SETTINGS, type PlaybackSettings } from '@mediarr/shared';
import { Button } from '../../components/Button';
import { TextField } from '../../components/fields';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api } from '../../lib/api';
import { manageErrorText } from '../../lib/error-text';
import { SettingsSection } from './SettingsSection';

const QUERY_KEY = ['playback-settings'];

export function ConversionSettings() {
  const { t } = useTranslation();
  const settings = useQuery({ queryKey: QUERY_KEY, queryFn: api.playbackSettings });
  return (
    <SettingsSection
      title={t('settings.general.conversion.title')}
      description={t('settings.general.conversion.description')}
    >
      {settings.data !== undefined ? (
        <ConversionForm saved={settings.data} />
      ) : settings.isError ? (
        <ErrorState onRetry={() => void settings.refetch()} isRetrying={settings.isFetching}>
          {t('settings.general.conversion.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.general.conversion.loading')}</LoadingState>
      )}
    </SettingsSection>
  );
}

/** What was changed and not saved yet, as typed. */
type Draft = Partial<Record<keyof PlaybackSettings, string>>;

function ConversionForm({ saved }: { saved: PlaybackSettings }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Draft>({});
  const [showsErrors, setShowsErrors] = useState(false);
  const save = useMutation({
    mutationFn: ({ settings }: { settings: PlaybackSettings; submitted: Draft }) =>
      api.setPlaybackSettings(settings),
    onSuccess: (settings, { submitted }) => {
      queryClient.setQueryData(QUERY_KEY, settings);
      // What was changed since stays, for the next save.
      setDraft((current) => (current === submitted ? {} : current));
    },
  });

  const maxVideos = draft.maxVideos ?? String(saved.maxVideos);
  const maxDiskGb = draft.maxDiskGb ?? String(saved.maxDiskGb);
  // An empty field would count as 0, which neither of them takes.
  const settings = { maxVideos: Number(maxVideos), maxDiskGb: Number(maxDiskGb) };
  const { shape } = PLAYBACK_SETTINGS;
  const areVideosValid = shape.maxVideos.safeParse(settings.maxVideos).success;
  const isDiskValid = shape.maxDiskGb.safeParse(settings.maxDiskGb).success;

  function change(changes: Draft) {
    setDraft((old) => ({ ...old, ...changes }));
    // While it runs, resetting would only hide it and let a second one overtake it.
    if (!save.isPending) save.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowsErrors(true);
    if (save.isPending || !areVideosValid || !isDiskValid) return;
    save.mutate({ settings, submitted: draft });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="max-w-[75ch] space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <TextField
          inputMode="numeric"
          label={t('settings.general.conversion.maxVideos')}
          hint={t('settings.general.conversion.maxVideosHint')}
          error={
            showsErrors && !areVideosValid
              ? t('settings.general.conversion.maxVideosError')
              : undefined
          }
          value={maxVideos}
          onChange={(event) => change({ maxVideos: event.target.value })}
        />
        <TextField
          inputMode="numeric"
          label={t('settings.general.conversion.maxDisk')}
          hint={t('settings.general.conversion.maxDiskHint')}
          error={
            showsErrors && !isDiskValid ? t('settings.general.conversion.maxDiskError') : undefined
          }
          value={maxDiskGb}
          onChange={(event) => change({ maxDiskGb: event.target.value })}
        />
      </div>
      {save.isError && (
        <ErrorMessage className="text-[15px]">{manageErrorText(t, save.error)}</ErrorMessage>
      )}
      {save.isSuccess && Object.keys(draft).length === 0 && (
        <SuccessMessage className="text-[15px]">
          {t('settings.general.conversion.saved')}
        </SuccessMessage>
      )}
      <Button type="submit" aria-disabled={save.isPending}>
        {t('settings.general.conversion.save')}
      </Button>
    </form>
  );
}
