// Settings shell (issue #598, restyling #206's tabbed area): the sections at
// the side — a wrapping row of chips on phones — with the section's content at
// the right. The routes and their addresses are unchanged; the module tabs
// derive from the server module registry minus the hidden modules (#166), and
// the list is derived, so later slices (#269 System) add sections without
// touching this layout. Non-admins see General and their account only: the admin sections
// stay reachable by address, where their own gates answer.
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../lib/auth';
import { LibrarySourceNotice } from './settings/LibrarySourceNotice';
import { hasModuleSettings, settingsOrder } from './settings/module-config';

export default function Settings() {
  const { t } = useTranslation();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';
  // Shares the ['modules'] cache with the Home page's module cards.
  const modules = useQuery({ queryKey: ['modules'], queryFn: api.modules });
  // Hidden modules lose their tab (#166); until the visibility list loads
  // every tab shows.
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  // Which modules exist comes from the registry; which of them carry web
  // settings is the web's call — a registered module without a settings
  // entry gets no tab (such as audiobooks, which have no page yet).
  const moduleTabs = (modules.data ?? [])
    .filter((mod) => hasModuleSettings(mod.id) && !visibility.data?.hidden.includes(mod.id))
    .sort((a, b) => settingsOrder(a.id) - settingsOrder(b.id))
    .map((mod) => ({ path: mod.id, label: mod.name }));

  const sections = [
    { path: 'general', label: t('settings.sections.general'), adminOnly: false },
    { path: 'infrastructure', label: t('settings.sections.infrastructure'), adminOnly: true },
    { path: 'unmatched', label: t('settings.sections.unmatched'), adminOnly: true },
    { path: 'activity', label: t('settings.sections.activity'), adminOnly: true },
    { path: 'backups', label: t('settings.sections.backups'), adminOnly: true },
    {
      path: 'users',
      label: isAdmin ? t('settings.sections.users') : t('settings.sections.account'),
      adminOnly: false,
    },
    ...moduleTabs.map((tab) => ({ ...tab, adminOnly: true })),
  ].filter((section) => isAdmin || !section.adminOnly);

  return (
    <div className="space-y-8 pb-8 pt-6 md:space-y-10">
      <h1 className="text-4xl font-bold tracking-tight text-ink md:text-[42px]">
        {t('settings.title')}
      </h1>
      <div className="flex flex-col gap-6 md:flex-row md:gap-12">
        <nav
          aria-label={t('settings.sectionsAria')}
          className="shrink-0 md:w-52 lg:w-56"
        >
          <ul className="flex flex-wrap gap-1.5 md:flex-col md:gap-0.5">
            {sections.map((section) => (
              <li key={section.path}>
                <NavLink
                  to={section.path}
                  className={({ isActive }) =>
                    `block rounded-md px-3.5 py-2 text-[15px] font-semibold motion-safe:transition-colors ${
                      isActive
                        ? 'bg-control text-ink'
                        : 'text-ink-soft hover:bg-surface hover:text-ink'
                    }`
                  }
                >
                  {section.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <div className="min-w-0 flex-1 space-y-10">
          {isAdmin && <LibrarySourceNotice />}
          <Outlet />
        </div>
      </div>
    </div>
  );
}