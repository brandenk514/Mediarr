import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';

const NAV_ITEMS = [
  { to: '/', label: 'Home', end: true },
  { to: '/tv', label: 'TV' },
  { to: '/movies', label: 'Movies' },
  { to: '/music', label: 'Music' },
  { to: '/books', label: 'Books' },
  { to: '/games', label: 'Games' },
  { to: '/settings', label: 'Settings' },
];

export default function Shell() {
  const { user, logout } = useAuth();

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 flex w-56 flex-col border-r border-zinc-800 bg-zinc-900/60 p-4">
        <div className="mb-8 px-2">
          <span className="text-xl font-bold tracking-tight text-indigo-400">Mediarr</span>
          <p className="text-xs text-zinc-500">media management suite</p>
        </div>
        <nav className="flex flex-1 flex-col gap-1">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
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
      <main className="ml-56 flex-1 p-8">
        <Outlet />
      </main>
    </div>
  );
}