import type { ReactNode } from 'react';
import { Link, NavLink } from 'react-router-dom';
import type { UserDto } from '@mediarr/shared';
import logo from '../assets/logo/mediarr-logo-on-dark.svg';
import { AccountMenu } from './AccountMenu';
import { SettingsIcon } from './icons';

export interface NavItem {
  to: string;
  label: string;
  /** Current only on this exact address, not on the ones below it. */
  end?: boolean;
}

/**
 * The bar at the top of every page. From 84rem up everything is on one line,
 * which has room for nine entries. Below that the entries get a row of their
 * own and wrap when they have to, so none of them needs a menu to reach.
 */
export function TopNav({
  items,
  user,
  onSignOut,
  search,
}: {
  items: NavItem[];
  /** Null only until the session has loaded. */
  user: UserDto | null;
  onSignOut: () => void;
  /** The `NavSearch`, once there is something to search (#588). */
  search?: ReactNode;
}) {
  return (
    <header className="relative z-10 flex flex-wrap items-center gap-x-2 gap-y-1.5 px-gutter py-4.5 group-has-data-under-nav/shell:absolute group-has-data-under-nav/shell:inset-x-0 md:gap-x-7.5">
      <Link to="/" className="-ml-1.5 md:-my-2 shrink-0 rounded-md">
        <img
          src={logo}
          alt="Mediarr home"
          width={196}
          height={66}
          className="h-auto w-[clamp(8rem,40vw,12.25rem)]"
        />
      </Link>
      <nav
        aria-label="Main"
        className="order-last basis-full min-[84rem]:order-none min-[84rem]:basis-auto"
      >
        <ul className="-mx-[clamp(0.35rem,0.7vw,0.625rem)] flex flex-wrap">
          {items.map((item) => (
            <li key={item.to}>
              <NavLink
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `flex min-h-11 items-center rounded-md px-[clamp(0.35rem,0.7vw,0.625rem)] text-base hover:text-ink ${
                    isActive ? 'font-bold text-ink' : 'font-medium text-ink-soft'
                  }`
                }
              >
                {item.label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
      <div className="flex min-w-0 flex-[1_1_9rem] items-center justify-end gap-1.5 has-data-open:basis-72.5 max-md:has-data-open:basis-full">
        {search}
        <NavLink
          to="/settings"
          aria-label="Settings"
          className={({ isActive }) =>
            `grid size-11 shrink-0 place-items-center rounded-full text-ink hover:bg-control motion-safe:transition-colors ${
              isActive ? 'bg-raised' : ''
            }`
          }
        >
          <SettingsIcon />
        </NavLink>
        {user && <AccountMenu user={user} onSignOut={onSignOut} />}
      </div>
    </header>
  );
}
