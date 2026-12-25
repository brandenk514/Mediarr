import { usePageTitle } from '../lib/page-title';

interface ModulePageProps {
  name: string;
  milestone: string;
}

export default function ModulePage({ name, milestone }: ModulePageProps) {
  usePageTitle(name);
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">{name}</h1>
      <div className="rounded-xl border border-dashed border-zinc-700 bg-zinc-900/40 p-10 text-center">
        <p className="text-lg font-medium text-zinc-300">The {name} module is on the roadmap</p>
        <p className="mt-2 text-sm text-zinc-500">
          This module arrives with milestone {milestone}. Track progress on GitHub.
        </p>
      </div>
    </div>
  );
}