// How much of the server converting videos may use (#609), and its graphics card (#610).
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  CONVERSION_HARDWARE,
  PLAYBACK_SETTINGS,
  type ConversionHardware,
  type HardwareFailure,
  type PlaybackSettings,
} from '@mediarr/shared';
import { Button } from '../../components/Button';
import { SelectField, TextField } from '../../components/fields';
import { ErrorMessage, ResultMessage, SuccessMessage } from '../../components/Message';
import { ErrorState, LoadingState } from '../../components/states';
import { api, ApiError } from '../../lib/api';
import { errorCode, manageErrorText } from '../../lib/error-text';
import { SettingsSection } from './SettingsSection';

const QUERY_KEY = ['playback-settings'];
const HARDWARE = CONVERSION_HARDWARE.enum;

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
type Draft = Partial<Record<'maxVideos' | 'maxDiskGb', string>> & { hardware?: ConversionHardware };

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
  const hardware = draft.hardware ?? saved.hardware;
  const settings = { maxVideos: Number(maxVideos), maxDiskGb: Number(maxDiskGb), hardware };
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
      <HardwareField
        value={hardware}
        isUsed={saved.hardware !== HARDWARE.none}
        onChange={(value) => change({ hardware: value })}
      />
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

function hardwareFailureText(
  t: TFunction,
  hardware: ConversionHardware,
  reason: HardwareFailure,
): string {
  switch (reason) {
    case 'no_access':
      return hardware === HARDWARE.nvidia
        ? t('settings.general.conversion.hardware.failed.noAccess')
        : t('settings.general.conversion.hardware.failed.noAccessDri');
    case 'no_permission':
      return t('settings.general.conversion.hardware.failed.noPermission');
    case 'no_driver':
      return t('settings.general.conversion.hardware.failed.noDriver');
    case 'no_video_capability':
      return t('settings.general.conversion.hardware.failed.noVideo');
    case 'driver_too_old':
      return t('settings.general.conversion.hardware.failed.driverTooOld');
    case 'no_card':
      return t('settings.general.conversion.hardware.failed.noCard');
    case 'card_cannot_encode':
      return t('settings.general.conversion.hardware.failed.cannotEncode');
    case 'busy':
      return t('settings.general.conversion.hardware.failed.busy');
    case 'too_slow':
      return t('settings.general.conversion.hardware.failed.tooSlow');
    case 'failed':
      return t('settings.general.conversion.hardware.failed.other');
  }
}

function HardwareField({
  value,
  isUsed,
  onChange,
}: {
  value: ConversionHardware;
  /** Saved, so that the server tries it. */
  isUsed: boolean;
  onChange: (value: ConversionHardware) => void;
}) {
  const { t, i18n } = useTranslation();
  const test = useMutation({ mutationFn: api.testConversionHardware });
  const status = useQuery({
    queryKey: ['conversion-hardware'],
    queryFn: api.conversionHardware,
    enabled: isUsed,
  });
  const fallback = isUsed ? status.data?.lastFallback : null;
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });

  function resultText(): string | null {
    if (test.data === undefined) return null;
    if (!test.data.ok) return hardwareFailureText(t, value, test.data.reason);
    const { speed, cpuSpeed } = test.data;
    return cpuSpeed === null
      ? t('settings.general.conversion.hardware.works', { speed: number.format(speed) })
      : t('settings.general.conversion.hardware.worksCompared', {
          speed: number.format(speed),
          cpuSpeed: number.format(cpuSpeed),
        });
  }

  const isRunning = test.error instanceof ApiError && errorCode(test.error) === 'test_running';
  return (
    <div className="space-y-3">
      <div className="grid items-start gap-4 sm:grid-cols-2">
        <SelectField
          label={t('settings.general.conversion.hardware.label')}
          hint={
            value === HARDWARE.none
              ? t('settings.general.conversion.hardware.hint')
              : t('settings.general.conversion.hardware.untested')
          }
          value={value}
          onChange={(event) => {
            test.reset();
            onChange(event.target.value as ConversionHardware);
          }}
        >
          <option value={HARDWARE.none}>{t('settings.general.conversion.hardware.none')}</option>
          <option value={HARDWARE.nvidia}>
            {t('settings.general.conversion.hardware.nvidia')}
          </option>
          <option value={HARDWARE.quick_sync}>
            {t('settings.general.conversion.hardware.quickSync')}
          </option>
          <option value={HARDWARE.vaapi}>{t('settings.general.conversion.hardware.vaapi')}</option>
        </SelectField>
        {value !== HARDWARE.none && (
          <Button
            className="justify-self-start sm:mt-7"
            aria-disabled={test.isPending}
            onClick={() => {
              if (!test.isPending) test.mutate({ hardware: value });
            }}
          >
            {t('settings.general.conversion.hardware.test')}
          </Button>
        )}
      </div>
      {test.isPending && (
        <p role="status" className="text-[15px] text-ink-muted">
          {t('settings.general.conversion.hardware.testing')}
        </p>
      )}
      {test.data !== undefined && (
        <ResultMessage ok={test.data.ok} className="text-[15px]">
          {resultText()}
        </ResultMessage>
      )}
      {test.isError && (
        <ErrorMessage className="text-[15px]">
          {isRunning
            ? t('settings.general.conversion.hardware.testRunning')
            : manageErrorText(t, test.error)}
        </ErrorMessage>
      )}
      {fallback != null && (
        <p className="text-[15px] text-accent-ink">
          {t('settings.general.conversion.hardware.fallback', {
            count: fallback.count,
            date: new Date(fallback.at).toLocaleString(i18n.language, {
              dateStyle: 'medium',
              timeStyle: 'short',
            }),
            reason: hardwareFailureText(t, fallback.hardware, fallback.reason),
          })}
        </p>
      )}
    </div>
  );
}
