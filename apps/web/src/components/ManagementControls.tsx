import type { ComponentProps, ReactNode } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { CompactSelect } from './fields';
import { Switch } from './Switch';

interface ControlProps<Value> {
  save: (value: Value) => Promise<unknown>;
  /** The control shows the new value until the promise it returns settles. */
  onSaved: () => unknown;
  /** Called with null when a change starts, and with the error if it fails. */
  onError: (error: unknown) => void;
}

/** The row of an admin's controls at the top of the Manage tab. */
export function ControlRow({ children }: { children: ReactNode }) {
  return <div className="flex flex-wrap items-end gap-x-7 gap-y-4">{children}</div>;
}

/** The admin's monitored toggle. */
export function MonitoredSwitch({
  monitored,
  save,
  onSaved,
  onError,
}: ControlProps<boolean> & { monitored: boolean }) {
  const { t } = useTranslation();
  const mutation = useMutation({ mutationFn: save, onSuccess: () => onSaved(), onError });
  return (
    <Switch
      label={t('manage.monitored')}
      checked={mutation.isPending ? mutation.variables : monitored}
      disabled={mutation.isPending}
      onChange={(checked) => {
        onError(null);
        mutation.mutate(checked);
      }}
    />
  );
}

/** The admin's quality-profile picker; null is the module's default profile. */
export function QualityProfileSelect({
  profileId,
  queryKey,
  showLabel = 'above',
  describedBy,
  load,
  save,
  onSaved,
  onError,
}: ControlProps<string | null> & {
  profileId: string | null;
  /** The key Settings uses for the same profiles, so both see one list. */
  queryKey: string;
  showLabel?: ComponentProps<typeof CompactSelect>['showLabel'];
  /** The id of a text that says what the profile covers. */
  describedBy?: string;
  load: () => Promise<{ id: string; name: string }[]>;
}) {
  const { t } = useTranslation();
  const profiles = useQuery({ queryKey: [queryKey], queryFn: load });
  const mutation = useMutation({ mutationFn: save, onSuccess: () => onSaved(), onError });
  return (
    <CompactSelect
      label={t('title.details.profile')}
      showLabel={showLabel}
      aria-describedby={describedBy}
      value={(mutation.isPending ? mutation.variables : profileId) ?? ''}
      disabled={mutation.isPending || profiles.isPending}
      onChange={(event) => {
        onError(null);
        mutation.mutate(event.target.value === '' ? null : event.target.value);
      }}
    >
      <option value="">{t('title.details.defaultProfile')}</option>
      {profiles.data?.map((profile) => (
        <option key={profile.id} value={profile.id}>
          {profile.name}
        </option>
      ))}
    </CompactSelect>
  );
}
