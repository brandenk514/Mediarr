import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  DEFAULT_READING_PREFERENCES,
  READING_TEXT_SIZE,
  type ReadingBookDto,
  type ReadingPreferences,
} from '@mediarr/shared';
import { AudioBar } from '../components/AudioBar';
import { Button, IconButton } from '../components/Button';
import {
  CheckIcon,
  ContentsIcon,
  NextPageIcon,
  PreviousPageIcon,
} from '../components/player-icons';
import { hasModifier } from '../components/SeekSlider';
import { api } from '../lib/api';
import { isWorthRetrying, readErrorText } from '../lib/error-text';
import { isTopDialog, useModalDialog } from '../lib/modal-dialog';
import { usePageTitle } from '../lib/page-title';
import { refreshProgress } from '../lib/progress';
import {
  editionToOpen,
  readSavedPlace,
  savedPlace,
  type BookPosition,
  type BookView,
  type TocEntry,
} from '../lib/reader/book-view';
import { openBook } from '../lib/reader/open-book';
import { createPlaceSaver } from '../lib/reader/place-saver';
import { fontChoices, layoutChoices, themeChoices } from '../lib/reader/setting-choices';
import { READER_THEMES } from '../lib/reader/themes';
import { UnreadableBookError } from '../lib/reader/unreadable-book-error';
import { useCloseWatch, type ReadTitle } from '../lib/watch';

const BAR_BUTTON = 'size-12! rounded-lg! text-inherit! hover:bg-[rgb(127_127_140/0.28)]!';
const ZOOM = { min: 1, max: 4, step: 0.25 };
/** How far a finger has to move for turning the page. */
const SWIPE_PX = 50;
/** On the outer quarters of the window, a tap turns the page. */
const TAP_EDGE = 0.25;

type Edition = ReadingBookDto['editions'][number];

interface Opened {
  view: BookView | null;
  toc: readonly TocEntry[];
  position: BookPosition | null;
  error: unknown;
}
const NOTHING: Opened = { view: null, toc: [], position: null, error: null };

/** Opens the edition in `container`, saves where the user is, and closes it again. */
function useBookView(
  container: RefObject<HTMLElement | null>,
  bookId: string,
  data: ReadingBookDto | undefined,
  edition: Edition | undefined,
  preferences: ReadingPreferences | null,
  attempt: number,
  brokenPageText: string,
  onKey: (event: KeyboardEvent) => void,
): Opened {
  const queryClient = useQueryClient();
  const [opened, setOpened] = useState<Opened>(NOTHING);
  const handleKey = useEffectEvent(onKey);
  const start = useEffectEvent(() => ({
    place: opened.position?.place ?? readSavedPlace(data!.place).place,
    fraction: opened.position?.fraction ?? data!.fraction,
  }));
  const currentPreferences = useEffectEvent(() => preferences!);
  const currentText = useEffectEvent(() => brokenPageText);
  const { id: editionId, format } = edition ?? {};
  useEffect(() => {
    const element = container.current;
    if (element === null || editionId === undefined || format === undefined) return;
    const stop = new AbortController();
    const saver = createPlaceSaver(bookId);
    let view: BookView | null = null;
    const change = (part: Partial<Opened>) => {
      if (!stop.signal.aborted) setOpened((before) => ({ ...before, ...part }));
    };
    const from = start();
    change({ view: null, toc: [], error: null });
    openBook(element, { id: editionId, format }, stop.signal, {
      start: from,
      preferences: currentPreferences(),
      brokenPageText: currentText(),
      events: {
        onToc: (toc) => change({ toc }),
        onMove(position, byUser) {
          change({ position });
          if (!byUser) return;
          const { place, fraction } = position;
          saver.moved({ place: savedPlace(place, editionId), fraction });
        },
        onError: (error) => change({ error }),
        onKey: (event) => handleKey(event),
      },
    }).then(
      (own) => {
        if (stop.signal.aborted) own.close();
        else {
          view = own;
          change({ view: own });
        }
      },
      (error: unknown) => change({ error }),
    );
    return () => {
      stop.abort();
      view?.close();
      element.replaceChildren();
      void saver.close().then((hasSaved) => {
        // Read becomes Continue reading once the server has the place.
        if (hasSaved) void refreshProgress(queryClient);
      });
    };
  }, [container, bookId, editionId, format, attempt, queryClient]);
  return opened;
}

/** The settings of the user, which count at once and are saved behind the scenes. */
function usePreferences(saved: ReadingPreferences | undefined) {
  const [changed, setChanged] = useState<ReadingPreferences | null>(null);
  const [isFailed, setIsFailed] = useState(false);
  const sending = useRef(Promise.resolve());
  const preferences = changed ?? saved ?? null;
  return {
    preferences,
    isFailed,
    change(part: Partial<ReadingPreferences>) {
      if (preferences === null) return;
      const next = { ...preferences, ...part };
      setChanged(next);
      // One after the other, so that the last one stays.
      sending.current = sending.current
        .then(() => api.setReadingPreferences(next))
        .then(
          () => setIsFailed(false),
          () => setIsFailed(true),
        );
    },
  };
}

function Choices<Value extends string>({
  title,
  options,
  value,
  onPick,
}: {
  title: string;
  options: [Value, string][];
  value: Value;
  onPick: (value: Value) => void;
}) {
  const name = useId();
  return (
    <fieldset className="min-w-0 flex-[1_1_170px]">
      <legend className="float-left w-full px-3 pt-1 pb-2 text-[15px] font-semibold text-ink-soft">
        {title}
      </legend>
      {options.map(([option, label]) => (
        <label
          key={option}
          className="flex min-h-11.5 w-full cursor-pointer items-center justify-between gap-3 rounded-md px-3 has-checked:bg-control has-checked:font-bold hover:bg-control has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={option === value}
            onChange={() => onPick(option)}
          />
          {label}
          {option === value && <CheckIcon />}
        </label>
      ))}
    </fieldset>
  );
}

function Stepper({
  label,
  less,
  more,
}: {
  label: string;
  less: { label: string; text: string; onPick: (() => void) | null };
  more: { label: string; text: string; onPick: (() => void) | null };
}) {
  return (
    <div className="flex items-center justify-between gap-2.5 px-3 pb-3.5">
      <span role="status" className="font-semibold tabular-nums">
        {label}
      </span>
      <span className="flex gap-2">
        {[less, more].map((step) => (
          <Button
            key={step.label}
            aria-disabled={step.onPick === null}
            className="min-w-13"
            onClick={() => step.onPick?.()}
          >
            <span className="sr-only">{step.label}</span> {step.text}
          </Button>
        ))}
      </span>
    </div>
  );
}

function Panel({ id, isWide, children }: { id: string; isWide?: boolean; children: ReactNode }) {
  return (
    <div
      id={id}
      className={`absolute top-19 right-[clamp(14px,2vw,28px)] z-3 max-h-[calc(100%-6.5rem)] overflow-y-auto rounded-[10px] bg-[#1c1c25] px-2.5 py-4 text-ink scheme-dark shadow-[0_18px_50px_rgba(0,0,0,.45)] ${
        isWide ? 'w-[min(400px,calc(100%-28px))]' : 'w-[min(360px,calc(100%-28px))]'
      }`}
    >
      {children}
    </div>
  );
}

function Contents({
  toc,
  current,
  onPick,
}: {
  toc: readonly TocEntry[];
  current: number;
  onPick: (index: number) => void;
}) {
  const { t } = useTranslation();
  const currentRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    currentRef.current?.scrollIntoView?.({ block: 'center' });
    currentRef.current?.focus({ preventScroll: true });
  }, []);
  return (
    <nav aria-label={t('read.contents')}>
      <h3 className="px-3 pt-1 pb-2 text-[15px] font-semibold text-ink-soft">
        {t('read.contents')}
      </h3>
      <ul>
        {toc.map(({ label, depth }, index) => (
          <li key={index}>
            <button
              type="button"
              ref={index === current ? currentRef : undefined}
              aria-current={index === current ? 'location' : undefined}
              onClick={() => onPick(index)}
              style={{ paddingLeft: `${0.75 + Math.min(depth, 4)}rem` }}
              className="flex min-h-11.5 w-full cursor-pointer items-center justify-between gap-3 rounded-md py-2 pr-3 text-left wrap-anywhere hover:bg-control aria-[current]:bg-control aria-[current]:font-bold"
            >
              {label}
              {index === current && <CheckIcon />}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Where the user is, in words. */
function placeText(
  t: TFunction,
  { page, pages, chapter, tocIndex }: BookPosition,
  toc: readonly TocEntry[],
  isPaged: boolean,
): string {
  if (chapter === null) return t('read.pageInBook', { page, pages });
  if (isPaged) return t('read.pageInChapter', { page, pages });
  return toc[tocIndex]?.label ?? t('read.chapterOf', chapter); // eslint-disable-line security/detect-object-injection -- the index of an entry
}

type Menu = 'contents' | 'settings';

/** The book reader over the whole window (#440). */
export default function Read({ title }: { title: ReadTitle }) {
  const { t } = useTranslation();
  const { id, editionId } = title;
  const dialogRef = useRef<HTMLDialogElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const contentsButtonRef = useRef<HTMLButtonElement>(null);
  const settingsButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const contentsId = useId();
  const settingsId = useId();
  const [menu, setMenu] = useState<Menu | null>(null);
  const [zoom, setZoom] = useState(1);
  const [attempt, setAttempt] = useState(0);
  const pressedAt = useRef<{ x: number; y: number; isTouch: boolean } | null>(null);

  const query = useQuery({
    queryKey: ['reading', 'open', id],
    queryFn: () => api.readingBook(id),
    // The place in it is only right at the moment of opening.
    gcTime: 0,
    staleTime: Infinity,
    refetchOnReconnect: false,
  });
  const book = query.data;
  const edition = book && editionToOpen(book.editions, editionId, book.place);
  const { preferences, isFailed, change } = usePreferences(book?.preferences);
  const { theme, layout } = preferences ?? DEFAULT_READING_PREFERENCES;
  const isPaged = layout === 'pages';
  const { view, toc, position, error: viewError } = useBookView(
    textRef,
    id,
    book,
    edition,
    preferences,
    attempt,
    t('read.failed.page'),
    onKeyDown,
  );
  usePageTitle(book?.title ?? t('read.text'));

  useEffect(() => {
    if (preferences !== null) view?.setPreferences(preferences);
  }, [view, preferences]);
  // Also after another try, which opens the book anew.
  useEffect(() => view?.setZoom?.(zoom), [view, zoom]);

  const close = useCloseWatch();
  function closeMenu(): void {
    (menu === 'contents' ? contentsButtonRef : settingsButtonRef).current?.focus();
    setMenu(null);
  }
  const modal = useModalDialog(dialogRef, {
    onClose: () => (menu === null ? close() : closeMenu()),
    focusOnOpen: () => textRef.current?.focus(),
  });

  /** From the page, and from links within the text. */
  function onKeyDown(event: KeyboardEvent): void {
    // The large music player can lie over the book.
    if (!isTopDialog(dialogRef.current)) return;
    if (event.defaultPrevented || hasModifier(event)) return;
    const { target } = event;
    const isInText = target instanceof Element ? !document.contains(target) : true;
    if (event.key === 'Escape' && isInText) {
      event.preventDefault();
      if (menu === null) close();
      else closeMenu();
      return;
    }
    if (view === null) return;
    if (target instanceof HTMLInputElement) return;
    // What is open over the text scrolls by itself.
    if (target instanceof Node && panelRef.current?.contains(target)) return;
    const [left, right] = view.isRightToLeft() ? ([1, -1] as const) : ([-1, 1] as const);
    switch (event.key) {
      case 'ArrowLeft':
        view.turn(left);
        break;
      case 'ArrowRight':
        view.turn(right);
        break;
      case 'PageUp':
        view.turn(-1);
        break;
      case 'PageDown':
        view.turn(1);
        break;
      case ' ':
        // Space presses the button that has the focus.
        if (target instanceof HTMLButtonElement) return;
        view.turn(event.shiftKey ? -1 : 1);
        break;
      case 'ArrowUp':
        view.scroll(-1);
        break;
      case 'ArrowDown':
        view.scroll(1);
        break;
      default:
        return;
    }
    event.preventDefault();
  }
  const handleKeyDown = useEffectEvent(onKeyDown);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  /** A click, a tap or a swipe in the text ended. */
  function onPointerUp(event: ReactPointerEvent<HTMLElement>): void {
    const from = pressedAt.current;
    pressedAt.current = null;
    if (from === null || view === null) return;
    const { clientX, clientY } = event;
    const [moveX, moveY] = [clientX - from.x, clientY - from.y];
    const isStill = Math.hypot(moveX, moveY) < 10;
    // Selecting text in a PDF is not a click.
    if (!from.isTouch && !isStill) return;
    if (menu !== null) {
      if (isStill) setMenu(null);
      return;
    }
    if (isStill && view.followLink(clientX, clientY)) return;
    if (!from.isTouch || !isPaged || zoom > 1) return;
    const towardsRight = view.isRightToLeft() ? -1 : 1;
    if (Math.abs(moveX) >= SWIPE_PX && Math.abs(moveX) > 1.5 * Math.abs(moveY)) {
      view.turn(moveX < 0 ? towardsRight : (-towardsRight as 1 | -1));
    } else if (isStill) {
      const { left, width } = event.currentTarget.getBoundingClientRect();
      const at = (clientX - left) / width;
      if (at < TAP_EDGE) view.turn(-towardsRight as 1 | -1);
      if (at > 1 - TAP_EDGE) view.turn(towardsRight);
    }
  }

  function toggle(next: Menu): void {
    if (menu === next) closeMenu();
    else setMenu(next);
  }

  const noFile = book !== undefined && edition === undefined;
  const error = query.error ?? viewError;
  const isFailedToOpen = error !== null || noFile;
  const { background, text, dim, track, scheme } = READER_THEMES[theme];
  const percent = Math.floor((position?.fraction ?? 0) * 100);
  const isPdf = edition?.format === 'pdf';
  const isTurned = view?.isRightToLeft() ?? false;
  const canTurn = { previous: position?.hasPrevious ?? false, next: position?.hasNext ?? false };
  const pageButton = (by: 1 | -1, icon: ReactNode) => (
    <IconButton
      label={by > 0 ? t('read.nextPage') : t('read.previousPage')}
      aria-disabled={by > 0 ? !canTurn.next : !canTurn.previous}
      onClick={() => view?.turn(by)}
      className={`${BAR_BUTTON} self-center max-sm:hidden`}
    >
      {icon}
    </IconButton>
  );

  return (
    <dialog
      ref={dialogRef}
      aria-label={book === undefined ? t('read.loading') : t('read.readNamed', { name: book.title })}
      {...modal}
      data-fills-window
      style={{ background, color: text, colorScheme: scheme }}
      className="fixed inset-0 size-full max-h-none max-w-none overflow-hidden pb-[var(--audio-bar,0px)] text-base **:focus-visible:outline-current"
    >
      <div className="relative flex h-full flex-col">
        <div className="flex items-center gap-2.5 px-[clamp(8px,2vw,28px)] py-3.5">
          <IconButton label={t('read.back')} onClick={close} className={BAR_BUTTON}>
            <PreviousPageIcon />
          </IconButton>
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-lg leading-snug font-bold">{book?.title}</h2>
            <p style={{ color: dim }} className="truncate text-[15px] leading-snug">
              {book?.author}
            </p>
          </div>
          {view !== null && toc.length > 0 && (
            <IconButton
              ref={contentsButtonRef}
              label={t('read.contents')}
              aria-expanded={menu === 'contents'}
              aria-controls={contentsId}
              onClick={() => toggle('contents')}
              className={BAR_BUTTON}
            >
              <ContentsIcon />
            </IconButton>
          )}
          {view !== null && (
            <IconButton
              ref={settingsButtonRef}
              label={t('read.settings')}
              aria-expanded={menu === 'settings'}
              aria-controls={settingsId}
              onClick={() => toggle('settings')}
              className={`${BAR_BUTTON} text-[21px] font-bold`}
            >
              <span aria-hidden="true">{t('read.settingsSign')}</span>
            </IconButton>
          )}
        </div>

        {menu === 'contents' && view !== null && (
          <div ref={panelRef}>
            <Panel id={contentsId}>
              <Contents
                toc={toc}
                current={position?.tocIndex ?? -1}
                onPick={(index) => {
                  setMenu(null);
                  textRef.current?.focus({ preventScroll: true });
                  view.goToEntry(index);
                }}
              />
            </Panel>
          </div>
        )}
        {menu === 'settings' && preferences !== null && (
          <div ref={panelRef}>
            <Panel id={settingsId} isWide>
              {isPdf ? (
                <Stepper
                  label={t('read.zoom', { percent: Math.round(zoom * 100) })}
                  less={{
                    label: t('read.zoomOut'),
                    text: t('read.zoomOutSign'),
                    onPick: zoom <= ZOOM.min ? null : () => setZoom(zoom - ZOOM.step),
                  }}
                  more={{
                    label: t('read.zoomIn'),
                    text: t('read.zoomInSign'),
                    onPick: zoom >= ZOOM.max ? null : () => setZoom(zoom + ZOOM.step),
                  }}
                />
              ) : (
                <Stepper
                  label={t('read.textSize', { size: preferences.size })}
                  less={{
                    label: t('read.smallerText'),
                    text: t('read.smallerSign'),
                    onPick:
                      preferences.size <= READING_TEXT_SIZE.min
                        ? null
                        : () => change({ size: preferences.size - READING_TEXT_SIZE.step }),
                  }}
                  more={{
                    label: t('read.largerText'),
                    text: t('read.largerSign'),
                    onPick:
                      preferences.size >= READING_TEXT_SIZE.max
                        ? null
                        : () => change({ size: preferences.size + READING_TEXT_SIZE.step }),
                  }}
                />
              )}
              <div className="flex flex-wrap gap-x-2 gap-y-3.5">
                <Choices
                  title={t('read.theme')}
                  value={preferences.theme}
                  options={themeChoices(t)}
                  onPick={(theme) => change({ theme })}
                />
                {!isPdf && (
                  <Choices
                    title={t('read.font')}
                    value={preferences.font}
                    options={fontChoices(t)}
                    onPick={(font) => change({ font })}
                  />
                )}
                <Choices
                  title={t('read.layout')}
                  value={preferences.layout}
                  options={layoutChoices(t)}
                  onPick={(layout) => change({ layout })}
                />
              </div>
              {isFailed && (
                <p role="alert" className="px-3 pt-3 text-[15px] text-problem">
                  {t('read.settingsNotSaved')}
                </p>
              )}
            </Panel>
          </div>
        )}

        <div className="relative flex min-h-0 flex-1 items-stretch justify-center gap-[clamp(0px,1.4vw,20px)] sm:px-[clamp(4px,2vw,28px)]">
          {isPaged && !isFailedToOpen && pageButton(isTurned ? 1 : -1, <PreviousPageIcon />)}
          <div
            ref={textRef}
            role="region"
            aria-label={t('read.text')}
            tabIndex={0}
            onPointerDown={({ clientX, clientY, pointerType }) => {
              pressedAt.current = { x: clientX, y: clientY, isTouch: pointerType !== 'mouse' };
            }}
            onPointerUp={onPointerUp}
            onPointerCancel={() => (pressedAt.current = null)}
            onPointerMove={({ pointerType, clientX, clientY, currentTarget }) => {
              if (pointerType !== 'mouse' || isPdf) return;
              currentTarget.style.cursor = view?.isLink(clientX, clientY) ? 'pointer' : '';
            }}
            className={`relative my-3 min-w-0 flex-1 focus-visible:outline-1! focus-visible:outline-offset-4! ${
              isPaged
                ? `max-w-[1120px] max-sm:mx-5 ${isPdf && zoom > 1 ? 'overflow-auto' : 'touch-pan-y touch-pinch-zoom overflow-hidden'}`
                : 'overflow-x-hidden overflow-y-auto max-sm:px-5'
            } ${isPdf && zoom > 1 ? 'overflow-x-auto!' : ''}`}
          />
          {isPaged && !isFailedToOpen && pageButton(isTurned ? -1 : 1, <NextPageIcon />)}

          {position === null && !isFailedToOpen && (
            <p role="status" className="absolute inset-0 grid place-items-center text-lg">
              {t('read.loading')}
            </p>
          )}
          {isFailedToOpen && (
            <div
              style={{ background }}
              className="absolute inset-0 grid place-content-center justify-items-center gap-5 p-6 text-center text-lg"
            >
              <p role="alert" className="max-w-[56ch]">
                {noFile ? t('read.failed.noFile') : readErrorText(t, error)}
              </p>
              <div className="flex flex-wrap justify-center gap-3">
                {!noFile && isWorthRetrying(error) && !(error instanceof UnreadableBookError) && (
                  <Button
                    onClick={() => {
                      textRef.current?.focus();
                      if (query.isError) void query.refetch();
                      else setAttempt(attempt + 1);
                    }}
                  >
                    {t('play.retry')}
                  </Button>
                )}
                <Button onClick={close}>{t('read.back')}</Button>
              </div>
            </div>
          )}
        </div>

        <footer
          style={{ color: dim }}
          className="flex min-h-12 items-center gap-4 px-[clamp(16px,5vw,84px)] pt-1.5 pb-4 text-[15px] tabular-nums"
        >
          {position !== null && view !== null && !isFailedToOpen && (
            <>
              {!isPaged && !isPdf && (
                <IconButton
                  label={t('read.previousChapter')}
                  aria-disabled={position.chapter?.number === 1}
                  onClick={() => view.turnChapter(-1)}
                  className={BAR_BUTTON}
                >
                  <PreviousPageIcon />
                </IconButton>
              )}
              <span className="max-w-[60%] truncate">{placeText(t, position, toc, isPaged)}</span>
              <span
                role="progressbar"
                aria-label={t('read.progress')}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent}
                style={{ background: track }}
                className="h-1 min-w-8 flex-1 overflow-hidden rounded-full"
              >
                <span
                  style={{ width: `${percent}%`, background: text }}
                  className="block h-full rounded-full"
                />
              </span>
              <span>{`${percent}%`}</span>
              {!isPaged && !isPdf && (
                <IconButton
                  label={t('read.nextChapter')}
                  aria-disabled={position.chapter?.number === position.chapter?.count}
                  onClick={() => view.turnChapter(1)}
                  className={BAR_BUTTON}
                >
                  <NextPageIcon />
                </IconButton>
              )}
            </>
          )}
        </footer>
      </div>
      <AudioBar />
    </dialog>
  );
}
