import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';
import { api } from '../lib/api';

type NavItem = { to: string; label: string; end?: boolean; moduleId?: string };

// No games entry until M15 lands the real module — the stub was removed
// with #213, not hidden behind the visibility setting (#166).
const NAV_ITEMS: NavItem[] = [
  { to: '/', label: 'Home', end: true },
  { to: '/tv', label: 'TV', moduleId: 'tv' },
  { to: '/movies', label: 'Movies', moduleId: 'movies' },
  { to: '/music', label: 'Music', moduleId: 'music' },
  { to: '/books', label: 'Books', moduleId: 'books' },
  { to: '/settings', label: 'Settings' },
];

export default function Shell() {
  const { user, logout } = useAuth();
  // Hidden modules drop out of the nav (#166); until the visibility list
  // loads every entry shows, so the sidebar never flashes empty.
  const visibility = useQuery({ queryKey: ['module-visibility'], queryFn: api.moduleVisibility });
  const hidden = visibility.data?.hidden ?? [];
  const navItems = NAV_ITEMS.filter(
    (item) => item.moduleId === undefined || !hidden.includes(item.moduleId),
  );

  // Below `md` the sidebar is a menu behind a button (#394). From `md` up it
  // is always there and `menuOpen` has no effect.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const navRef = useRef<HTMLElement>(null);

  function closeMenu() {
    setMenuOpen(false);
    menuButtonRef.current?.focus();
  }

  useEffect(() => {
    if (!menuOpen) return;
    navRef.current?.querySelector('a')?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
      menuButtonRef.current?.focus();
    };
    // Rotating or widening past `md` would leave the page inert behind a
    // menu that no longer looks open.
    const wide = window.matchMedia?.('(min-width: 48rem)');
    const onWide = () => setMenuOpen(false);
    window.addEventListener('keydown', onKeyDown);
    wide?.addEventListener('change', onWide);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      wide?.removeEventListener('change', onWide);
    };
  }, [menuOpen]);

  return (
    <div className="min-h-screen md:flex">
      <header className="sticky top-0 z-40 flex h-14 items-center gap-3 border-b border-zinc-800 bg-zinc-900 px-4 md:hidden">
        <button
          ref={menuButtonRef}
          type="button"
          aria-expanded={menuOpen}
          aria-controls="main-menu"
          onClick={() => (menuOpen ? closeMenu() : setMenuOpen(true))}
          className="rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800"
        >
          Menu
        </button>
        <span className="text-lg font-bold tracking-tight text-indigo-400">Mediarr</span>
      </header>
      {menuOpen && (
        <div className="fixed inset-0 z-30 bg-black/70 md:hidden" onClick={closeMenu} />
      )}
      <aside
        id="main-menu"
        className={`fixed bottom-0 left-0 top-14 z-40 w-56 flex-col overflow-y-auto border-r border-zinc-800 bg-zinc-900 p-4 md:top-0 md:flex md:bg-zinc-900/60 ${
          menuOpen ? 'flex' : 'hidden'
        }`}
      >
        <div className="mb-8 hidden px-2 md:block">
          <span className="text-xl font-bold tracking-tight text-indigo-400">Mediarr</span>
          <p className="text-xs text-zinc-500">media management suite</p>
        </div>
        <nav ref={navRef} className="flex flex-1 flex-col gap-1">
          {navItems.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => {
                if (menuOpen) closeMenu();
              }}
              className={({ isActive }) =>
                `rounded-lg px-3 py-2 text-sm font-medium transition ${
                  isActive
                    ? 'bg-indigo-600/20 text-indigo-300'
                    : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100'
                }`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-4 border-t border-zinc-800 pt-4">
          <p className="px-2 text-sm font-medium text-zinc-200">{user?.username}</p>
          <p className="px-2 text-xs text-zinc-500">{user?.role}</p>
          <button
            onClick={() => void logout()}
            className="mt-2 w-full rounded-lg border border-zinc-700 px-3 py-1.5 text-sm text-zinc-300 transition hover:bg-zinc-800"
          >
            Sign out
          </button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 p-4 md:ml-56 md:p-8" inert={menuOpen}>
        <Outlet />
      </main>
    </div>
  );
}