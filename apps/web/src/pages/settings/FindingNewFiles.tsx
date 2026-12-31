// When Mediarr looks for new files by itself (#647, shown since #645): one
// schedule and one switch for all media folders.
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  LIBRARY_SCAN_FREQUENCY,
  LIBRARY_SCAN_TIME_PATTERN,
  type LibraryScanFrequency,
  type LibraryScanSettings,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { Switch } from '../../components/Switch';
import { api } from '../../lib/api';
import { weekdayText } from '../../lib/dates';
import { manageErrorText } from '../../lib/error-text';
import { SettingsSection } from './SettingsSection';

const QUERY_KEY = ['library-scan-settings'];
const OFF = 'off';

export function FindingNewFiles() {
  const { t } = useTranslation();
  const settings = useQuery({
    queryKey: QUERY_KEY,
    queryFn: api.libraryScanSettings,
  });
  return (
    <SettingsSection title={t('settings.infrastructure.newFiles.title')}>
      {settings.data !== undefined ? (
        <SettingsForm saved={settings.data} />
      ) : settings.isError ? (
        <ErrorState onRetry={() => void settings.refetch()} isRetrying={settings.isFetching}>
          {t('settings.infrastructure.newFiles.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.infrastructure.newFiles.loading')}</LoadingState>
      )}
    </SettingsSection>
  );
}

/** What was changed and not saved yet. */
type Draft = Partial<LibraryScanSettings['schedule']> & { watches?: boolean };

function SettingsForm({ saved }: { saved: LibraryScanSettings }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // It knows the server's clock.
  const status = useQuery({ queryKey: ['backup-status'], queryFn: api.backupStatus });
  const [draft, setDraft] = useState<Draft>({});
  const [showsErrors, setShowsErrors] = useState(false);
  const save = useMutation({
    mutationFn: ({ settings }: { settings: LibraryScanSettings; submitted: Draft }) =>
      api.setLibraryScanSettings(settings),
    onSuccess: (settings, { submitted }) => {
      queryClient.setQueryData(QUERY_KEY, settings);
      // What was changed since stays, for the next save.
      setDraft((current) => (current === submitted ? {} : current));
    },
  });

  const { watches = saved.watch.enabled, ...changes } = draft;
  const schedule = { ...saved.schedule, ...changes };
  const { enabled, frequency, time, dayOfWeek } = schedule;
  const hasTime = enabled && frequency !== 'every12hours';
  const isTimeValid = LIBRARY_SCAN_TIME_PATTERN.test(time);
  const timeZone = status.data?.timeZone;

  function change(some: Draft) {
    setDraft((old) => ({ ...old, ...some }));
    // While it runs, resetting would only hide it and let a second one overtake it.
    if (!save.isPending) save.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    setShowsErrors(true);
    if (hasTime && !isTimeValid) return;
    save.mutate({
      settings: {
        // The field is hidden, so a mistake in it must not count.
        schedule: { ...schedule, time: isTimeValid ? time : saved.schedule.time },
        watch: { enabled: watches },
      },
      submitted: draft,
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t('settings.infrastructure.newFiles.when')}
          value={enabled ? frequency : OFF}
          onChange={({ target: { value } }) =>
            change(
              value === OFF
                ? { enabled: false }
                : { enabled: true, frequency: value as LibraryScanFrequency },
            )
          }
        >
          <option value={LIBRARY_SCAN_FREQUENCY.enum.daily}>
            {t('settings.infrastructure.newFiles.daily')}
          </option>
          <option value={LIBRARY_SCAN_FREQUENCY.enum.every12hours}>
            {t('settings.infrastructure.newFiles.every12Hours')}
          </option>
          <option value={LIBRARY_SCAN_FREQUENCY.enum.weekly}>
            {t('settings.infrastructure.newFiles.weekly')}
          </option>
          <option value={OFF}>{t('settings.infrastructure.newFiles.never')}</option>
        </SelectField>
        {enabled && frequency === 'weekly' && (
          <SelectField
            label={t('settings.infrastructure.newFiles.day')}
            value={dayOfWeek}
            onChange={(event) => change({ dayOfWeek: Number(event.target.value) })}
          >
            {[0, 1, 2, 3, 4, 5, 6].map((day) => (
              <option key={day} value={day}>
                {weekdayText(day, i18n.language)}
              </option>
            ))}
          </SelectField>
        )}
        {hasTime && (
          <TextField
            type="time"
            label={t('settings.infrastructure.newFiles.time')}
            hint={
              timeZone === undefined
                ? undefined
                : t('settings.infrastructure.newFiles.timeHint', { timeZone })
            }
            error={
              showsErrors && !isTimeValid
                ? t('settings.infrastructure.newFiles.timeError')
                : undefined
            }
            value={time}
            onChange={(event) => change({ time: event.target.value })}
          />
        )}
      </div>
      <div className="flex items-center justify-between gap-6 border-y border-line py-3">
        <div className="min-w-0">
          <p className="font-semibold">{t('settings.infrastructure.newFiles.watch')}</p>
          <p className="text-[15px] text-ink-muted">
            {t('settings.infrastructure.newFiles.watchNote')}
          </p>
        </div>
        <Switch
          label={t('settings.infrastructure.newFiles.watch')}
          hideLabel
          checked={watches}
          onChange={(next) => change({ watches: next })}
        />
      </div>
      {save.isError && (
        <ErrorMessage className="text-[15px]">{manageErrorText(t, save.error)}</ErrorMessage>
      )}
      {save.isSuccess && Object.keys(draft).length === 0 && (
        <SuccessMessage className="text-[15px]">
          {t('settings.infrastructure.newFiles.saved')}
        </SuccessMessage>
      )}
      <Button type="submit" aria-disabled={save.isPending}>
        {t('settings.infrastructure.newFiles.save')}
      </Button>
    </form>
  );
}
