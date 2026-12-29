// When Mediarr makes backups by itself, and how many of those it keeps (#571).
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  BACKUP_FREQUENCY,
  BACKUP_TIME_PATTERN,
  type BackupFrequency,
  type BackupSchedule as Schedule,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api } from '../../lib/api';
import { weekdayText } from '../../lib/dates';
import { manageErrorText } from '../../lib/error-text';
import { SettingsSection } from './SettingsSection';

export function BackupSchedule() {
  const { t } = useTranslation();
  const schedule = useQuery({ queryKey: ['backup-schedule'], queryFn: api.backupSchedule });

  return (
    <SettingsSection
      title={t('settings.backups.schedule.title')}
      description={t('settings.backups.schedule.description')}
    >
      {schedule.data !== undefined ? (
        <ScheduleForm saved={schedule.data} />
      ) : schedule.isError ? (
        <ErrorState onRetry={() => void schedule.refetch()} isRetrying={schedule.isFetching}>
          {t('settings.backups.schedule.error')}
        </ErrorState>
      ) : (
        <LoadingState>{t('settings.backups.schedule.loading')}</LoadingState>
      )}
    </SettingsSection>
  );
}

const OFF = 'off';

/** What was changed and not saved yet; `keep` as typed. */
type Draft = Partial<Omit<Schedule, 'keep'> & { keep: string }>;

function ScheduleForm({ saved }: { saved: Schedule }) {
  const { t, i18n } = useTranslation();
  const queryClient = useQueryClient();
  // Shares the list's status, which knows the server's clock.
  const status = useQuery({ queryKey: ['backup-status'], queryFn: api.backupStatus });
  const [draft, setDraft] = useState<Draft>({});
  const [showsErrors, setShowsErrors] = useState(false);
  const save = useMutation({
    mutationFn: ({ schedule }: { schedule: Schedule; submitted: Draft }) =>
      api.setBackupSchedule(schedule),
    onSuccess: (schedule, { submitted }) => {
      queryClient.setQueriesData({ queryKey: ['backup-schedule'] }, schedule);
      // What was changed since stays, for the next save.
      setDraft((current) => (current === submitted ? {} : current));
    },
  });

  const { enabled, frequency, time, dayOfWeek, keep } = {
    ...saved,
    keep: String(saved.keep),
    ...draft,
  };
  const keepNumber = Number(keep);
  const isKeepValid = Number.isSafeInteger(keepNumber) && keepNumber >= 1;
  const isTimeValid = BACKUP_TIME_PATTERN.test(time);
  const timeZone = status.data?.timeZone;

  function change(changes: Draft) {
    setDraft((old) => ({ ...old, ...changes }));
    // While it runs, resetting would only hide it and let a second one overtake it.
    if (!save.isPending) save.reset();
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    if (!enabled) {
      // The fields are hidden, so a mistake in one of them must not count.
      save.mutate({ schedule: { ...saved, enabled }, submitted: draft });
      return;
    }
    setShowsErrors(true);
    if (!isKeepValid || !isTimeValid) return;
    save.mutate({
      schedule: { enabled, frequency, time, dayOfWeek, keep: keepNumber },
      submitted: draft,
    });
  }

  return (
    <form noValidate onSubmit={handleSubmit} className="max-w-[75ch] space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <SelectField
          label={t('settings.backups.schedule.when')}
          value={enabled ? frequency : OFF}
          onChange={({ target: { value } }) =>
            change(
              value === OFF
                ? { enabled: false }
                : { enabled: true, frequency: value as BackupFrequency },
            )
          }
        >
          <option value={OFF}>{t('settings.backups.schedule.off')}</option>
          <option value={BACKUP_FREQUENCY.enum.daily}>
            {t('settings.backups.schedule.daily')}
          </option>
          <option value={BACKUP_FREQUENCY.enum.weekly}>
            {t('settings.backups.schedule.weekly')}
          </option>
        </SelectField>
        {enabled && frequency === 'weekly' && (
          <SelectField
            label={t('settings.backups.schedule.day')}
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
        {enabled && (
          <>
            <TextField
              type="time"
              label={t('settings.backups.schedule.time')}
              hint={
                timeZone === undefined
                  ? undefined
                  : t('settings.backups.schedule.timeHint', { timeZone })
              }
              error={
                showsErrors && !isTimeValid ? t('settings.backups.schedule.timeError') : undefined
              }
              value={time}
              onChange={(event) => change({ time: event.target.value })}
            />
            <TextField
              inputMode="numeric"
              label={t('settings.backups.schedule.keep')}
              hint={t('settings.backups.schedule.keepHint')}
              error={
                showsErrors && !isKeepValid ? t('settings.backups.schedule.keepError') : undefined
              }
              value={keep}
              onChange={(event) => change({ keep: event.target.value })}
            />
          </>
        )}
      </div>
      {save.isError && (
        <ErrorMessage className="text-[15px]">{manageErrorText(t, save.error)}</ErrorMessage>
      )}
      {save.isSuccess && Object.keys(draft).length === 0 && (
        <SuccessMessage className="text-[15px]">
          {t('settings.backups.schedule.saved')}
        </SuccessMessage>
      )}
      <Button type="submit" aria-disabled={save.isPending}>
        {t('settings.backups.schedule.save')}
      </Button>
    </form>
  );
}
