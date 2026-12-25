import { useMutation, useQuery } from '@tanstack/react-query';
import { activeButtonClass, secondaryButtonClass } from '../lib/button-classes';

interface ControlProps<Value> {
  save: (value: Value) => Promise<unknown>;
  onSaved: () => void;
  /** Called with null when a change starts, and with the error if it fails. */
  onError: (error: unknown) => void;
}

/** The admin's monitored toggle. */
export function MonitoredButton({
  monitored,
  save,
  onSaved,
  onError,
}: ControlProps<boolean> & { monitored: boolean }) {
  const mutation = useMutation({ mutationFn: save, onSuccess: onSaved, onError });
  return (
    <button
      type="button"
      aria-pressed={monitored}
      disabled={mutation.isPending}
      onClick={() => {
        onError(null);
        mutation.mutate(!monitored);
      }}
      className={monitored ? activeButtonClass : secondaryButtonClass}
    >
      {monitored ? 'Monitored' : 'Unmonitored'}
    </button>
  );
}

/** The admin's quality-profile picker; null is the module's default profile. */
export function QualityProfileSelect({
  profileId,
  queryKey,
  load,
  save,
  onSaved,
  onError,
}: ControlProps<string | null> & {
  profileId: string | null;
  /** The key Settings uses for the same profiles, so both see one list. */
  queryKey: string;
  load: () => Promise<{ id: string; name: string }[]>;
}) {
  const profiles = useQuery({ queryKey: [queryKey], queryFn: load });
  const mutation = useMutation({ mutationFn: save, onSuccess: onSaved, onError });
  return (
    <select
      aria-label="Quality profile"
      value={profileId ?? ''}
      disabled={mutation.isPending || profiles.isPending}
      onChange={(event) => {
        onError(null);
        mutation.mutate(event.target.value === '' ? null : event.target.value);
      }}
      className="rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-sm text-zinc-300 outline-none focus:border-indigo-500"
    >
      <option value="">Default profile</option>
      {profiles.data?.map((profile) => (
        <option key={profile.id} value={profile.id}>
          {profile.name}
        </option>
      ))}
    </select>
  );
}
