import type { TvGrabDto } from '@mediarr/shared';
import { grabStatusBadgeClass, grabStatusText } from '../lib/grab-helpers';
import { formatReleaseSize, seedersLabel } from '../lib/media-helpers';

/**
 * What was sent to download clients for one item (#29, #145, #161, #176).
 * Shows nothing until there is something to show.
 */
export function GrabHistory({
  grabs,
  wanted,
}: {
  grabs: Omit<TvGrabDto, 'seriesId'>[] | undefined;
  /** What the module's automatic search looks for: "episode". */
  wanted: string;
}) {
  if (grabs === undefined || grabs.length === 0) {
    return null;
  }
  return (
    <section className="space-y-4 rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
      <div>
        <h2 className="text-lg font-semibold">Grabs</h2>
        <p className="text-sm text-zinc-500">
          {`Releases pushed to download clients — manual grabs and the wanted-${wanted} sweep alike. `}
          The import pipeline stamps each one once it places the files.
        </p>
      </div>
      <ul className="divide-y divide-zinc-800">
        {grabs.map((grab) => (
          <li key={grab.id} className="flex items-center gap-3 py-2.5 text-sm">
            <div className="min-w-0 flex-1">
              <p className="truncate text-zinc-200">{grab.title}</p>
              <p className="text-xs text-zinc-500">
                {grab.clientName} · {formatReleaseSize(grab.size)} · {seedersLabel(grab.seeders)} ·{' '}
                {grab.createdAt.slice(0, 16).replace('T', ' ')}
              </p>
              {grab.status === 'failed' && grab.reason !== null && (
                <p className="text-xs text-red-400">Import failed: {grab.reason}</p>
              )}
            </div>
            <span
              className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${grabStatusBadgeClass(grab.status)}`}
            >
              {grabStatusText(grab.status)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
