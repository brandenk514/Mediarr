// Users tab (issue #206): admin-only user management.
import { useAuth } from '../../lib/auth';
import { UsersManager } from './UsersManager';
import { usePageTitle } from '../../lib/page-title';

export default function UsersTab() {
  usePageTitle('Users · Settings');
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  return (
    <div className="space-y-8">
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <h2 className="mb-2 text-lg font-semibold">Users</h2>
        {isAdmin ? (
          <UsersManager />
        ) : (
          <p className="text-sm text-zinc-400">Only admins can manage users.</p>
        )}
      </section>
    </div>
  );
}