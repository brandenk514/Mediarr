import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuery } from '@tanstack/react-query';
import { Outlet } from 'react-router-dom';
import { AudioBar } from '../components/AudioBar';
import { NavSearch } from '../components/NavSearch';
import { ToastOutlet } from '../components/Toast';
import { TopNav, type NavItem } from '../components/TopNav';
import { buttonClass } from '../components/Button';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';
import { useLibrarySearch } from '../lib/library-search';
import { CALENDAR_TYPES } from '../lib/calendar';
import { DISCOVER_PATH, useShownTypes } from '../lib/discover';
import { SEARCH_MAX_LENGTH } from '../lib/list-params';
import { useShowToast } from '../lib/toast';

const CALENDAR_PATH = '/calendar';

const NAV_ITEMS: (NavItem & { moduleId?: string })[] = [
  { to: '/', label: 'Home', end: true },
  { to: DISCOVER_PATH, label: 'Discover' },
  { to: '/tv', label: 'TV', moduleId: 'tv' },
  { to: '/movies', label: 'Movies', moduleId: 'movies' },
  { to: '/music', label: 'Music', moduleId: 'music' },
  { to: '/books', label: 'Books', moduleId: 'books' },
  { to: CALENDAR_PATH, label: 'Calendar' },
  // The Statistics page (#264): library statistics of their own, not hidden
  // behind a module, so it stays in the nav whatever #166 hides.
  { to: '/stats', label: 'Statistics' },
];

/**
 * The frame around every page. A page that starts with artwork puts
 * `data-under-nav` on it: the navigation then lies over the page's top edge
 * instead of above it.
 */
export default function Shell() {
  const { t } = useTranslation();
  const { user, logout } = useAuth();
  const showToast = useShowToast();
  // Hidden modules drop out of the nav (#166); until the visibility list
  // loads every entry shows, so the bar never flashes empty.
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  const hidden = visibility.data?.hidden ?? [];
  // Without movies and series, Discover has nothing to show either.
  const hasDiscover = useShownTypes()?.length !== 0;
  const hasCalendar = CALENDAR_TYPES.some(({ module }) => !hidden.includes(module));
  const items = NAV_ITEMS.filter(
    (item) =>
      (item.to !== DISCOVER_PATH || hasDiscover) &&
      (item.to !== CALENDAR_PATH || hasCalendar) &&
      (item.moduleId === undefined || !hidden.includes(item.moduleId)),
  );
  const mainRef = useRef<HTMLElement>(null);
  const search = useLibrarySearch();

  return (
    <div className="group/shell relative min-h-screen">
      <a
        href="#content"
        onClick={(event) => {
          // Only the focus moves; "#content" stays out of the address and history.
          event.preventDefault();
          mainRef.current?.focus();
        }}
        className={`${buttonClass('accent')} fixed top-2 left-2 z-20 not-focus:sr-only`}
      >
        Skip to content
      </a>
      <TopNav
        items={items}
        user={user}
        onSignOut={() => {
          logout().catch(() => showToast({ text: t('account.signOutFailed') }));
        }}
        search={
          <NavSearch
            value={search.text}
            onChange={search.change}
            onSubmit={() => {
              search.submit();
              // On to the results, which also puts a phone's keyboard away.
              mainRef.current?.focus();
            }}
            maxLength={SEARCH_MAX_LENGTH}
          />
        }
      />
      <main
        ref={mainRef}
        id="content"
        tabIndex={-1}
        className="px-gutter pt-4 pb-[calc(2rem+var(--audio-bar,0px))] outline-none group-has-data-under-nav/shell:pt-0"
      >
        <Outlet />
      </main>
      <AudioBar />
      <ToastOutlet isPage />
    </div>
  );
}
