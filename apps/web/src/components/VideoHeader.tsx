import type { ReactNode } from 'react';
import { needsIdentifyLabel, posterInitial } from '../lib/media-helpers';
import { DetailHeader } from './DetailPage';

/** The header the series and movie pages share: a poster, and TMDB's details. */
export function VideoHeader({
  item,
  badge,
  meta,
  files,
  children,
}: {
  item: {
    title: string;
    posterUrl: string | null;
    monitored: boolean;
    tmdbId: number | null;
    qualityProfileName: string | null;
    path: string | null;
    overview: string | null;
  };
  /** The quality on disk, when it is known. */
  badge: string | null;
  /** Facts for the line under the title; the missing ones are left out. */
  meta: (string | null)[];
  /** What is on disk: "Has file", "3/10 files". */
  files: string;
  children: ReactNode;
}) {
  const identify = needsIdentifyLabel(item.tmdbId);
  const facts = meta.filter((part) => part !== null);
  return (
    <DetailHeader
      title={item.title}
      monitored={item.monitored}
      artwork={
        item.posterUrl === null ? (
          <div
            className="flex aspect-[2/3] items-center justify-center bg-zinc-800/60 text-5xl font-bold text-zinc-600"
            aria-hidden="true"
          >
            {posterInitial(item.title)}
          </div>
        ) : (
          <img
            src={item.posterUrl}
            alt={item.title}
            className="aspect-[2/3] w-full object-cover"
          />
        )
      }
      badges={
        <>
          {badge !== null && (
            <span className="rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
              {badge}
            </span>
          )}
          {identify !== null && (
            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-xs text-amber-400">
              {identify}
            </span>
          )}
        </>
      }
    >
      {facts.length > 0 && <p className="text-sm text-zinc-400">{facts.join(' · ')}</p>}
      <p className="text-sm text-zinc-500">
        {files} · {item.qualityProfileName ?? 'Default profile'}
      </p>
      {item.path !== null && (
        <p className="font-mono text-xs text-zinc-600 wrap-anywhere">{item.path}</p>
      )}
      {item.overview !== null && (
        <p className="text-sm leading-relaxed text-zinc-300">{item.overview}</p>
      )}
      {children}
    </DetailHeader>
  );
}
