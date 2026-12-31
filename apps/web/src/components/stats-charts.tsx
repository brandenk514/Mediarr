import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ProgressTrack } from './ProgressBar';

/**
 * The cards and charts of the Statistics page (#264). The web app has no
 * chart library and the repo keeps `npm audit` at zero findings, so every
 * chart here is hand-rolled SVG or CSS. The drawings are decoration: each
 * chart repeats its numbers as text for screen readers, and the bars
 * carrying no data draw nothing, the way the design shows bare days.
 */

/** One statistics card: a heading, a note and the chart or list inside. */
export function StatsPanel({
  title,
  note,
  children,
}: {
  title: string;
  /** What the card counts, below the heading. */
  note?: ReactNode;
  children: ReactNode;
}) {
  return (
    // min-w-0: in the page's grid the panel would otherwise grow with a wide
    // chart, and push the page off a phone's screen, instead of letting it scroll.
    <section className="min-w-0 rounded-lg border border-line bg-surface p-5 sm:p-6">
      <h2 className="text-lg font-bold">{title}</h2>
      {note !== undefined && <p className="mt-1.5 max-w-[75ch] text-sm text-ink-soft">{note}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

/** A module's completion card: the percent, the bar, and what is missing. */
export function CompletionCard({
  name,
  percent,
  sentence,
  footer,
}: {
  /** The module's name. */
  name: string;
  /** #510's percent, rounded down; null when there is nothing to count. */
  percent: number | null;
  /** "You have 27 of 32 monitored episodes". */
  sentence: string;
  /** The way to what is missing, or the words that nothing is. */
  footer?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <section className="rounded-lg border border-line bg-surface p-5">
      <p className="text-sm text-ink-soft">{name}</p>
      <p className="mt-2 text-4xl font-bold tracking-[-0.02em]">
        {percent === null ? t('stats.noFigure') : `${percent}%`}
      </p>
      <div className="mt-3">
        <ProgressTrack percent={percent ?? 0} />
      </div>
      <p className="mt-3 text-sm text-ink-soft">{sentence}</p>
      {footer !== undefined && <div className="mt-3 text-sm">{footer}</div>}
    </section>
  );
}

export interface GrowthPoint {
  /** The recorded UTC day, a "YYYY-MM-DD" date. */
  day: string;
  /** The day in words, for the axis ends and the screen-reader list. */
  label: string;
  /** The titles in the library that day. */
  titles: number;
}

/**
 * The library-growth area chart: one point per recorded day, the latest
 * recorded figure at the line's end. Days without a row are simply absent,
 * the way the history endpoint sends them. A single recorded day has nothing
 * to rise or fall from, so it draws a level line under one axis label.
 */
export function GrowthChart({
  points,
  startLabel,
  endLabel,
}: {
  points: GrowthPoint[];
  /** The first recorded day in words. */
  startLabel: string;
  /** The last recorded day: "Today" when it is, else the day in words. */
  endLabel: string;
}) {
  const { t } = useTranslation();
  const firstPoint = points[0];
  const lastPoint = points[points.length - 1];
  if (firstPoint === undefined || lastPoint === undefined) {
    return null;
  }
  const first = Date.parse(firstPoint.day);
  const last = Date.parse(lastPoint.day);
  const span = Math.max(last - first, 1);
  const max = Math.max(...points.map((point) => point.titles), 1);
  const x = (day: string) => ((Date.parse(day) - first) / span) * 100;
  const y = (titles: number) => 100 - (titles / max) * 100;
  const isSingleDay = points.length === 1;
  const line = isSingleDay
    ? `0,${y(lastPoint.titles)} 100,${y(lastPoint.titles)}`
    : points.map((point) => `${x(point.day)},${y(point.titles)}`).join(' ');
  const area = `${line} 100,100 0,100`;
  const endY = y(lastPoint.titles);
  return (
    <figure className="m-0">
      <div className="relative">
        <svg
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          aria-hidden="true"
          className="h-40 w-full sm:h-48"
        >
          <polygon points={area} className="fill-accent/20" />
          <polyline
            points={line}
            className="fill-none stroke-accent"
            strokeWidth={2}
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          className="absolute right-0 -translate-y-1/2 pr-1.5 text-lg font-bold"
          style={{ top: `${endY}%` }}
        >
          {lastPoint.titles}
        </span>
      </div>
      <figcaption className="mt-2 flex justify-between text-xs text-ink-soft">
        {!isSingleDay && <span>{startLabel}</span>}
        <span className="ml-auto">{endLabel}</span>
      </figcaption>
      <ul className="sr-only">
        {points.map((point) => (
          <li key={point.day}>
            {t('stats.srPoint', { label: point.label, value: String(point.titles) })}
          </li>
        ))}
      </ul>
    </figure>
  );
}

export interface ColumnBar {
  /** The axis label under the bar: "Jul", "1980s", a day number. */
  label: string;
  /**
   * The bar's figure; 0 draws no bar and no figure, like a bare day. Null
   * means the figure is not known, which a dash tells apart from a 0.
   */
  value: number | null;
  /** The figure above the bar. */
  display: string;
  /** The figure for screen readers, where it needs more, such as its unit. */
  spoken?: string;
}

/**
 * A column chart: one bar per label, the figure above each bar. Every column
 * keeps the width its label and figure need, so many columns on a narrow
 * screen scroll sideways, starting at the newest, instead of running into
 * each other.
 */
export function ColumnChart({ bars }: { bars: ColumnBar[] }) {
  const { t } = useTranslation();
  const max = Math.max(...bars.map((bar) => bar.value ?? 0), 1);
  const scrollerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = scrollerRef.current;
    if (scroller) scroller.scrollLeft = scroller.scrollWidth;
  }, [bars.length]);
  return (
    <figure className="m-0">
      {/* Can take the focus, so that the arrow keys scroll it in every browser. */}
      <div
        ref={scrollerRef}
        tabIndex={0}
        role="group"
        aria-label={t('stats.chart')}
        className="relative overflow-x-auto"
      >
        <ul aria-hidden="true" className="flex items-end gap-1.5">
          {bars.map((bar) => (
            <li
              key={bar.label}
              className="flex min-w-9 flex-1 flex-col items-center justify-end gap-1.5"
            >
              {bar.value === null ? (
                <span className="text-xs text-ink-soft sm:text-sm">{t('stats.noFigure')}</span>
              ) : (
                bar.value > 0 && (
                  <span className="whitespace-nowrap text-xs font-semibold sm:text-sm">
                    {bar.display}
                  </span>
                )
              )}
              <span
                aria-hidden="true"
                className="w-4 rounded-[3px] bg-accent sm:w-6"
                style={{ height: bar.value ? `${Math.max(3, (bar.value / max) * 130)}px` : 0 }}
              />
              <span className="whitespace-nowrap text-[11px] text-ink-soft sm:text-xs">{bar.label}</span>
            </li>
          ))}
        </ul>
        <ul className="sr-only">
          {bars
            .filter((bar) => bar.value !== 0)
            .map((bar) => (
              <li key={bar.label}>
                {t('stats.srPoint', {
                  label: bar.label,
                  value: bar.value === null ? t('stats.notRecorded') : (bar.spoken ?? bar.display),
                })}
              </li>
            ))}
        </ul>
      </div>
    </figure>
  );
}

/** The quality distribution: one row per label, the bar and the count. */
export function QualityChart({ rows }: { rows: { label: string; count: number }[] }) {
  const { t } = useTranslation();
  const max = Math.max(...rows.map((row) => row.count), 1);
  return (
    <figure className="m-0">
      <ul aria-hidden="true" className="space-y-2.5">
        {rows.map((row) => (
          <li key={row.label} className="flex items-center gap-3">
            {/* The server's ungraded group arrives lowercase (#510). */}
            <span className="w-24 shrink-0 truncate text-sm text-ink-soft capitalize sm:w-28">
              {row.label}
            </span>
            <span className="flex min-w-0 flex-1 items-center gap-2">
              <span
                aria-hidden="true"
                className="h-3.5 shrink-0 rounded-[3px] bg-accent"
                style={{ width: `${(row.count / max) * 82}%` }}
              />
              <span className="text-sm font-semibold">{row.count}</span>
            </span>
          </li>
        ))}
      </ul>
      <ul className="sr-only">
        {rows.map((row) => (
          <li key={row.label}>
            {t('stats.srPoint', { label: row.label, value: String(row.count) })}
          </li>
        ))}
      </ul>
    </figure>
  );
}

/** The grabs-and-imports card: one label and figure per row. */
export function PipelineList({ rows }: { rows: { label: string; value: number }[] }) {
  return (
    <ul className="divide-y divide-line">
      {rows.map((row) => (
        <li key={row.label} className="flex items-center justify-between gap-3 py-3">
          <span className="text-sm text-ink-soft sm:text-base">{row.label}</span>
          <span className="text-base font-bold sm:text-lg">{row.value}</span>
        </li>
      ))}
    </ul>
  );
}
