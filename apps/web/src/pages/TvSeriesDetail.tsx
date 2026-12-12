import { Link, useParams } from 'react-router-dom';

/**
 * Route shell for one series (issue #124): the grid links here now; the
 * detail page itself — seasons tree, episodes, manual identify — lands with
 * sub-issue c (#125).
 */
export default function TvSeriesDetail() {
  const { id } = useParams();
  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-bold tracking-tight">Series</h1>
        <p className="text-sm text-zinc-400">
          The detail view — seasons, episodes and manual identify — lands with
          the next slice of the TV UI.
        </p>
      </header>
      {id !== undefined && <p className="font-mono text-xs text-zinc-600">{id}</p>}
      <Link to="/tv" className="text-sm text-zinc-400 transition hover:text-zinc-200">
        ← Back to series
      </Link>
    </div>
  );
}