import { Children, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { IconButton } from './Button';
import { BackIcon, ForwardIcon } from './icons';
import type { TileShape } from './PosterTile';

export const TILE_WIDTH: Record<TileShape, string> = {
  wide: 'w-[clamp(220px,20.6vw,360px)]',
  square: 'w-[clamp(150px,13.6vw,240px)]',
  book: 'w-[clamp(140px,12.4vw,220px)]',
  round: 'w-[clamp(150px,13.6vw,240px)]',
};

/**
 * A titled row of tiles that scrolls sideways: by swiping, with the buttons,
 * or by moving the keyboard focus, which brings the focused tile into view.
 * Runs to both edges of the page, so its parent must not add padding.
 */
export function TileRow({
  title,
  more,
  shape,
  children,
}: {
  title: string;
  /** A link next to the title, such as "See all". */
  more?: ReactNode;
  /** Sets the width of the tiles. Without it each child brings its own, from `TILE_WIDTH`. */
  shape?: TileShape;
  children: ReactNode;
}) {
  const titleId = useId();
  const listRef = useRef<HTMLUListElement>(null);
  const [room, setRoom] = useState({ back: false, forward: false });

  function measure() {
    const list = listRef.current;
    if (!list) return;
    const back = list.scrollLeft > 1;
    const forward = list.scrollLeft + list.clientWidth < list.scrollWidth - 1;
    setRoom((old) => (old.back === back && old.forward === forward ? old : { back, forward }));
  }

  // After every render, because tiles may have been added or removed.
  useEffect(measure);
  useEffect(() => {
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, []);

  function scroll(direction: 1 | -1) {
    const list = listRef.current;
    if (!(direction === 1 ? room.forward : room.back)) return;
    // How it moves is up to the list's `scroll-smooth`, which follows the
    // visitor's reduced-motion setting.
    list?.scrollBy({ left: direction * list.clientWidth * 0.8 });
  }

  return (
    <section aria-labelledby={titleId}>
      <div className="flex min-h-11 items-center justify-between gap-4 px-gutter">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4">
          <h2 id={titleId} className="text-[clamp(1.125rem,5vw,1.375rem)] leading-tight font-bold tracking-[-0.015em]">
            {title}
          </h2>
          {more}
        </div>
        {(room.back || room.forward) && (
          // aria-disabled, not disabled: reaching an end must not drop the
          // keyboard focus from the button that led there.
          <div className="flex gap-0.5">
            <IconButton
              label={`Scroll back in ${title}`}
              aria-disabled={!room.back}
              onClick={() => scroll(-1)}
            >
              <BackIcon />
            </IconButton>
            <IconButton
              label={`Scroll forward in ${title}`}
              aria-disabled={!room.forward}
              onClick={() => scroll(1)}
            >
              <ForwardIcon />
            </IconButton>
          </div>
        )}
      </div>
      <ul
        ref={listRef}
        onScroll={measure}
        className="relative flex snap-x snap-proximity scroll-px-gutter items-start gap-2.5 overflow-x-auto px-gutter py-3 [scrollbar-width:none] motion-safe:scroll-smooth [&::-webkit-scrollbar]:hidden"
      >
        {Children.map(children, (tile) => (
          <li className={`shrink-0 snap-start ${shape ? TILE_WIDTH[shape] : ''}`}>{tile}</li>
        ))}
      </ul>
    </section>
  );
}
