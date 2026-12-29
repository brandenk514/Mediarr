// One person in Settings > Users (docs/design/settings-users.webp), and the
// only row of the Account section everyone else gets (#599).
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserDto } from '@mediarr/shared';
import { SuccessMessage } from '../../components/Message';
import { posterInitial } from '../../lib/media-helpers';

export function UserRow({
  user,
  isSelf,
  passwordChanged,
  children,
}: {
  user: UserDto;
  isSelf: boolean;
  /** Says so in the row, until the next action. */
  passwordChanged: boolean;
  /** The row's controls, at the right. */
  children: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const joined = t('settings.users.joined', {
    date: new Date(user.createdAt).toLocaleDateString(i18n.language, { dateStyle: 'long' }),
  });
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-t border-line py-3.5 last:border-b">
      <span
        aria-hidden="true"
        className="grid size-11 shrink-0 place-items-center rounded-full bg-control text-lg font-bold text-ink"
      >
        {posterInitial(user.username)}
      </span>
      <div className="min-w-0 flex-1 basis-40">
        <p className="text-base font-semibold text-ink wrap-anywhere">{user.username}</p>
        <p className="mt-0.5 text-sm text-ink-muted">
          {isSelf ? t('settings.users.youJoined', { joined }) : joined}
        </p>
        {passwordChanged && (
          <SuccessMessage className="mt-0.5 text-sm">
            {t('settings.users.password.changed')}
          </SuccessMessage>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2.5">{children}</div>
    </li>
  );
}
