import {
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { Button, IconButton } from '../components/Button';
import { BackIcon, PlayIcon } from '../components/icons';
import {
  CheckIcon,
  EpisodesIcon,
  FillIcon,
  FullScreenIcon,
  NextIcon,
  PauseIcon,
  PlayingIcon,
  QualityIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SoundIcon,
  SpeedIcon,
} from '../components/player-icons';
import { api, ApiError } from '../lib/api';
import { storedVolume, storeVolume, type Volume } from '../lib/device-volume';
import { isWorthRetrying, playbackErrorText } from '../lib/error-text';
import { useModalDialog } from '../lib/modal-dialog';
import { usePageTitle } from '../lib/page-title';
import { refreshProgress } from '../lib/progress';
import { clockText } from '../lib/play-time';
import { UnplayableError } from '../lib/unplayable-error';
import { createVideoPlayer, type VideoPlayer, type VideoState } from '../lib/video-player';
import { useCloseWatch, useSwitchEpisode, type WatchedTitle } from '../lib/watch';
import { WatchEpisodes } from './WatchEpisodes';

const SKIP_MS = 10_000;
const PAGE_MS = 60_000;
const VOLUME_STEP = 0.05;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
/** The controls hide after so long without a movement, touch or key. */
const HIDE_AFTER_MS = 3_000;
/** Dragging the seek bar passes many places; only one where it rests is loaded. */
const SEEK_AFTER_MS = 200;
/** How long before the end the next episode is offered; of a short one, the last tenth. */
const NEXT_BEFORE_MS = 30_000;
/** How soon to ask again what comes next when the server did not answer. */
const NEXT_RETRY_MS = 15_000;
/** After so many episodes without any input, the player asks before the next one. */
const EPISODES_WITHOUT_INPUT = 3;

/** Around controls that have the arrow keys and space to themselves. */
const KEEPS_KEYS = '[data-keeps-keys]';

const BAR_BUTTON = 'size-12! rounded-lg! hover:bg-white/25!';

interface TitleText {
  title: string;
  /** Season, number and name of an episode. */
  detail: string | null;
  artwork: string | null;
}

/** Both queries are those of the title's pop-up, which mostly has them already. */
function useTitleText(title: WatchedTitle): TitleText | undefined {
  const { t } = useTranslation();
  const isEpisode = title.type === 'episode';
  const seriesId = isEpisode ? title.seriesId : '';
  const seasonNumber = isEpisode ? title.seasonNumber : 0;
  const movie = useQuery({
    queryKey: ['movies', 'library', title.id],
    queryFn: () => api.movieLibraryDetail(title.id),
    enabled: !isEpisode,
  }).data;
  const series = useQuery({
    queryKey: ['tv', 'series', seriesId],
    queryFn: () => api.tvSeriesSummary(seriesId),
    enabled: isEpisode,
  }).data;
  const season = useQuery({
    queryKey: ['tv', 'series', seriesId, 'season', seasonNumber],
    queryFn: () => api.tvSeriesSeason(seriesId, seasonNumber),
    enabled: isEpisode,
  }).data;

  if (!isEpisode) {
    return movie && { title: movie.title, detail: null, artwork: movie.backdropUrlLarge };
  }
  if (series === undefined) return undefined;
  const episode = season?.episodes.find(({ episodeId }) => episodeId === title.id);
  return {
    title: series.title,
    artwork: episode?.stillUrl ?? series.backdropUrlLarge,
    detail: episode ? episodeText(t, episode) : null,
  };
}

function episodeText(
  t: TFunction,
  episode: { seasonNumber: number; episodeNumber: string; title: string | null },
): string {
  const { seasonNumber: season, episodeNumber, title } = episode;
  const number = t('play.episode', { season, episode: episodeNumber });
  return title === null ? number : t('play.episodeNamed', { number, title });
}

function usePlayer(
  videoRef: RefObject<HTMLVideoElement | null>,
  { type, id }: WatchedTitle,
): { player: RefObject<VideoPlayer | null>; state: VideoState | null } {
  const queryClient = useQueryClient();
  const player = useRef<VideoPlayer>(null);
  const before = useRef<Promise<void>>(undefined);
  const [current, setCurrent] = useState<{ id: string; state: VideoState } | null>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (video === null) return;
    const own = createVideoPlayer(
      video,
      { type, id },
      (state) => setCurrent({ id, state }),
      before.current,
    );
    player.current = own;
    return () => {
      player.current = null;
      // Play becomes Resume once the server has the position.
      void own.close().then(() => refreshProgress(queryClient));
      before.current = own.released();
    };
  }, [videoRef, type, id, queryClient]);
  // Right after a change of episode, it is still that of the one before.
  return { player, state: current?.id === id ? current.state : null };
}

/** On an iPhone, only the buttons on its side change the volume. */
function canSetVolume(video: HTMLVideoElement): boolean {
  const before = video.volume;
  video.volume = before > 0.5 ? 0.25 : 0.75;
  const isChanged = video.volume !== before;
  video.volume = before;
  return isChanged;
}

function useVolume(videoRef: RefObject<HTMLVideoElement | null>) {
  const [volume, setVolume] = useState<Volume>(storedVolume);
  const [canChange, setCanChange] = useState(true);
  useEffect(() => {
    if (videoRef.current) setCanChange(canSetVolume(videoRef.current));
  }, [videoRef]);
  useEffect(() => {
    if (!videoRef.current) return;
    videoRef.current.volume = volume.level;
    videoRef.current.muted = volume.isMuted;
  }, [videoRef, volume]);
  function change(next: Volume): void {
    setVolume(next);
    storeVolume(next);
  }
  function setLevel(level: number): void {
    const rounded = Math.round(Math.min(Math.max(level, 0), 1) * 100) / 100;
    change({ level: rounded, isMuted: rounded === 0 });
  }
  return {
    ...volume,
    canChange,
    setLevel,
    step(by: number) {
      // Muted is as quiet as it gets.
      if (by > 0 || !volume.isMuted) setLevel(volume.level + by);
    },
    toggleMute() {
      // Unmuting at zero would change nothing that anyone can hear.
      change({ level: volume.level === 0 ? 0.5 : volume.level, isMuted: !volume.isMuted });
    },
  };
}

/** An iPhone has full screen for the video alone, with its own controls. */
type PhoneVideo = HTMLVideoElement & { webkitEnterFullscreen?: () => void };

/** Undefined, not null, where the page can't do it at all. */
const hasFullScreen = () => Boolean(document.fullscreenElement);

function useFullScreen(
  frameRef: RefObject<HTMLElement | null>,
  videoRef: RefObject<HTMLVideoElement | null>,
) {
  const [isFull, setIsFull] = useState(false);
  useEffect(() => {
    const listener = () => setIsFull(hasFullScreen());
    document.addEventListener('fullscreenchange', listener);
    return () => document.removeEventListener('fullscreenchange', listener);
  }, []);
  return {
    isFull,
    isPossible:
      document.fullscreenEnabled || 'webkitEnterFullscreen' in HTMLVideoElement.prototype,
    toggle() {
      // The browser may refuse, and the player then stays as it is.
      if (hasFullScreen()) {
        document.exitFullscreen().catch(() => undefined);
      } else if (document.fullscreenEnabled) {
        frameRef.current?.requestFullscreen().catch(() => undefined);
      } else {
        (videoRef.current as PhoneVideo | null)?.webkitEnterFullscreen?.();
      }
    },
  };
}

/** Shows the controls while something happens, and always when `isHeld`. */
function useControls(isHeld: boolean) {
  const [isAwake, setIsAwake] = useState(true);
  const timer = useRef<number>(undefined);
  function wake(): void {
    setIsAwake(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setIsAwake(false), HIDE_AFTER_MS);
  }
  const start = useEffectEvent(wake);
  useEffect(() => {
    // Also when it starts to play: the time counts from then.
    start();
    return () => window.clearTimeout(timer.current);
  }, [isHeld]);
  return {
    isShown: isHeld || isAwake,
    wake,
    hide() {
      window.clearTimeout(timer.current);
      setIsAwake(false);
    },
  };
}

/** The keys and buttons that a keyboard, headphones or a lock screen have for media. */
function useMediaKeys(
  player: RefObject<VideoPlayer | null>,
  state: VideoState | null,
  text: TitleText | undefined,
  speed: number,
  {
    close,
    next,
    onInput,
  }: {
    close: () => void;
    /** Null when there is no next episode. */
    next: (() => void) | null;
    /** Before any of them does its work. */
    onInput: () => void;
  },
): void {
  const stop = useEffectEvent(close);
  const goOn = useEffectEvent(() => next?.());
  const used = useEffectEvent(onInput);
  const hasNext = next !== null;
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const { mediaSession } = navigator;
    const skip = (ms: number) => player.current?.skip(ms);
    const handlers: [MediaSessionAction, MediaSessionActionHandler][] = [
      ['play', () => player.current?.play()],
      ['pause', () => player.current?.pause()],
      ['stop', () => stop()],
      ['seekbackward', ({ seekOffset }) => skip(-(seekOffset ? seekOffset * 1000 : SKIP_MS))],
      ['seekforward', ({ seekOffset }) => skip(seekOffset ? seekOffset * 1000 : SKIP_MS)],
      ['seekto', ({ seekTime }) => player.current?.seek((seekTime ?? 0) * 1000)],
    ];
    function set(action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // This browser doesn't have that one.
      }
    }
    if (hasNext) handlers.push(['nexttrack', () => goOn()]);
    for (const [action, handler] of handlers) {
      set(action, (details) => {
        used();
        handler(details);
      });
    }
    return () => {
      for (const [action] of handlers) set(action, null);
    };
  }, [player, hasNext]);
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    const { mediaSession } = navigator;
    return () => {
      mediaSession.metadata = null;
      mediaSession.playbackState = 'none';
    };
  }, []);

  const { title, detail, artwork } = text ?? {};
  useEffect(() => {
    if (!('mediaSession' in navigator) || title === undefined) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: detail ?? title,
      artist: detail ? title : '',
      artwork: artwork ? [{ src: artwork }] : [],
    });
  }, [title, detail, artwork]);

  const isPlaying = state?.isPlaying ?? false;
  const durationMs = state?.durationMs ?? null;
  // Every few seconds is enough: in between, the lock screen counts by itself.
  const position = Math.floor((state?.positionMs ?? 0) / 5_000) * 5;
  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    navigator.mediaSession.playbackState = isPlaying ? 'playing' : 'paused';
    if (durationMs === null) return;
    const duration = durationMs / 1000;
    navigator.mediaSession.setPositionState?.({
      duration,
      playbackRate: speed,
      position: Math.min(position, duration),
    });
  }, [isPlaying, durationMs, position, speed]);
}

function SeekBar({
  state,
  onSeek,
  onDragChange,
}: {
  state: VideoState | null;
  onSeek: (ms: number) => void;
  /** Whether the handle moves. Pass the same function each time. */
  onDragChange: (isDragged: boolean) => void;
}) {
  const { t } = useTranslation();
  /** Where the handle is while it moves; the video follows when it rests. */
  const [draggedMs, setDraggedMs] = useState<number | null>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const isDragged = draggedMs !== null;
  useEffect(() => {
    onDragChange(isDragged);
    return () => onDragChange(false);
  }, [isDragged, onDragChange]);

  const durationMs = state?.durationMs ?? 0;
  const positionMs = Math.min(draggedMs ?? state?.positionMs ?? 0, durationMs);
  const position = clockText(positionMs);

  function moveTo(ms: number): void {
    const target = Math.min(Math.max(ms, 0), durationMs);
    setDraggedMs(target);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      onSeek(target);
      setDraggedMs(null);
    }, SEEK_AFTER_MS);
  }

  return (
    <div className="flex items-center gap-3.5 font-semibold tabular-nums">
      <span aria-hidden="true">{position}</span>
      <input
        type="range"
        aria-label={t('play.position')}
        aria-valuetext={t('play.positionOf', { position, duration: clockText(durationMs) })}
        min={0}
        max={Math.floor(durationMs / 1000)}
        value={Math.floor(positionMs / 1000)}
        disabled={durationMs === 0}
        onChange={(event) => moveTo(Number(event.target.value) * 1000)}
        onKeyDown={(event) => {
          // One second at a time, as the browser would, goes nowhere.
          const steps = new Map([
            ['ArrowLeft', -SKIP_MS],
            ['ArrowDown', -SKIP_MS],
            ['PageDown', -PAGE_MS],
            ['ArrowRight', SKIP_MS],
            ['ArrowUp', SKIP_MS],
            ['PageUp', PAGE_MS],
          ]);
          const step = steps.get(event.key);
          if (step === undefined || hasModifier(event)) return;
          event.preventDefault();
          moveTo(positionMs + step);
        }}
        className="h-8 min-w-0 flex-1 cursor-pointer accent-accent"
      />
      <span aria-hidden="true">-{clockText(durationMs - positionMs)}</span>
    </div>
  );
}

function hasModifier(event: { ctrlKey: boolean; altKey: boolean; metaKey: boolean }): boolean {
  return event.ctrlKey || event.altKey || event.metaKey;
}

/** A short list above its button. */
function ChoiceMenu<Value extends string | number | null>({
  id,
  title,
  options,
  value,
  onPick,
}: {
  id: string;
  title: string;
  options: { value: Value; label: string }[];
  value: Value;
  onPick: (value: Value) => void;
}) {
  const name = useId();
  return (
    <fieldset
      id={id}
      className="absolute right-0 bottom-full z-1 mb-3 max-h-[calc(100dvh-13rem)] w-56 overflow-y-auto rounded-[10px] bg-surface px-2.5 py-4 shadow-[0_18px_50px_rgba(0,0,0,.7)]"
    >
      <legend className="float-left w-full px-3 pb-2 text-[15px] font-semibold text-ink-soft">
        {title}
      </legend>
      {options.map((option) => (
        <label
          key={option.value}
          className="flex min-h-11 w-full cursor-pointer items-center justify-between rounded-md px-3 has-checked:bg-control has-checked:font-semibold hover:bg-control has-focus-visible:outline-3 has-focus-visible:-outline-offset-3 has-focus-visible:outline-ink"
        >
          <input
            type="radio"
            name={name}
            className="sr-only"
            checked={option.value === value}
            autoFocus={option.value === value}
            onChange={() => onPick(option.value)}
          />
          {option.label}
          {option.value === value && <CheckIcon />}
        </label>
      ))}
    </fieldset>
  );
}

function qualityText(t: TFunction, height: number | null): string {
  if (height === null) return t('play.qualityOriginal');
  return height === 2160 ? t('play.quality4k') : t('play.qualityOf', { height });
}

/** In the middle of the picture: loading, waiting, or what went wrong. */
function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="pointer-events-none absolute inset-0 grid place-items-center p-6">
      <div className="pointer-events-auto max-w-[56ch] space-y-5 rounded-[10px] bg-canvas/85 p-6 text-center text-lg">
        {children}
      </div>
    </div>
  );
}

function Spinner({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center gap-4 text-lg"
    >
      <span
        aria-hidden="true"
        className="size-14 animate-spin rounded-full border-4 border-white/30 border-t-accent motion-reduce:animate-none"
      />
      <span className="rounded-md bg-canvas/70 px-3 py-1">{children}</span>
    </div>
  );
}

/** Near the end of an episode: what comes next (#612). */
function NextUp({
  name,
  skipped,
  onPlay,
  onCancel,
}: {
  name: string;
  skipped: number;
  onPlay: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <section
      aria-label={t('play.next')}
      className="absolute right-[clamp(14px,3vw,40px)] bottom-37 w-[min(360px,calc(100%-28px))] space-y-3 rounded-[10px] bg-surface p-4.5 max-sm:bottom-48"
    >
      <div className="wrap-anywhere">
        <p className="text-ink-soft">{t('play.next')}</p>
        <p className="text-[17px] font-bold">{name}</p>
        {skipped > 0 && (
          <p className="text-[15px] text-ink-soft">{t('play.skipped', { count: skipped })}</p>
        )}
        <p className="text-[15px] text-ink-soft">{t('play.nextStarts')}</p>
      </div>
      <div className="flex gap-2.5">
        <Button variant="play" className="flex-1" onClick={onPlay}>
          <PlayIcon />
          {t('play.playNext')}
        </Button>
        <Button onClick={onCancel}>{t('play.cancelNext')}</Button>
      </div>
    </section>
  );
}

type Menu = 'episodes' | 'speed' | 'quality';

const isNotFound = (error: unknown) => error instanceof ApiError && error.status === 404;

/** The video player over the whole window (#608). */
export default function Watch({ title }: { title: WatchedTitle }) {
  const { t, i18n } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const speedButtonRef = useRef<HTMLButtonElement>(null);
  const qualityButtonRef = useRef<HTMLButtonElement>(null);
  const episodesButtonRef = useRef<HTMLButtonElement>(null);
  const isMouse = useRef(true);
  const mouseAt = useRef('');
  const speedMenuId = useId();
  const qualityMenuId = useId();
  const episodesMenuId = useId();

  const text = useTitleText(title);
  const name = text === undefined ? t('play.video') : [text.title, text.detail].filter(Boolean).join(', ');
  usePageTitle(name);

  const { player, state } = usePlayer(videoRef, title);
  const volume = useVolume(videoRef);
  const fullScreen = useFullScreen(frameRef, videoRef);
  const [speed, setSpeed] = useState(1);
  const [isFilled, setIsFilled] = useState(false);
  const [openMenu, setOpenMenu] = useState<Menu | null>(null);
  const [isDragged, setIsDragged] = useState(false);

  const phase = state?.phase ?? 'loading';
  const isPlaying = state?.isPlaying ?? true;
  const quality = state?.quality ?? null;
  const { isShown, wake, hide } = useControls(
    phase !== 'ready' || !isPlaying || openMenu !== null,
  );

  const isEpisode = title.type === 'episode';
  const nextQuery = useQuery({
    queryKey: ['playback', 'next', title.id],
    queryFn: () => api.nextEpisode(title.id),
    enabled: isEpisode,
    // The video gets over a lost connection, and so must what comes after it,
    // also in a tab that nobody looks at.
    refetchInterval: ({ state: { error } }) =>
      error === null || isNotFound(error) ? false : NEXT_RETRY_MS,
    refetchIntervalInBackground: true,
  });
  const next = nextQuery.data?.episode ?? null;
  const isNextUnknown = nextQuery.data === undefined && !isNotFound(nextQuery.error);
  /** The episode whose next one was turned down. */
  const [cancelledId, setCancelledId] = useState<string | null>(null);
  const [isAsking, setIsAsking] = useState(false);
  const hasInput = useRef(false);
  /** Episodes in a row, before this one, that nobody touched. */
  const untouched = useRef(0);
  /** The last one that led to another, which can only happen once. */
  const leftId = useRef<string | null>(null);
  const switchEpisode = useSwitchEpisode();

  function onInput(): void {
    hasInput.current = true;
    wake();
  }
  function goTo(episode: { id: string; seasonNumber: number }, untouchedBefore = 0): void {
    if (title.type !== 'episode') return;
    leftId.current = title.id;
    untouched.current = untouchedBefore;
    hasInput.current = false;
    setOpenMenu(null);
    switchEpisode({ id: episode.id, seriesId: title.seriesId, seasonNumber: episode.seasonNumber });
  }
  /** From the list. At its end, the one that plays starts again instead of going on. */
  function playAgain(): void {
    if (state?.hasEnded) {
      player.current?.seek(0);
      player.current?.play();
    }
    closeMenu();
  }
  /** Asked for by the user. The button that was used may go away. */
  function playEpisode(episode: { id: string; seasonNumber: number }): void {
    frameRef.current?.focus({ preventScroll: true });
    goTo(episode);
  }

  const goesOn = next !== null && cancelledId !== title.id && openMenu === null;
  // Whoever moves the handle at the end wants to go back, or will let go of it.
  const isOver = goesOn && !isDragged && state?.hasEnded === true;
  const onOver = useEffectEvent(() => {
    if (next === null || leftId.current === title.id) return;
    const count = hasInput.current ? 0 : untouched.current + 1;
    if (count >= EPISODES_WITHOUT_INPUT) setIsAsking(true);
    else goTo(next, count);
  });
  useEffect(() => {
    if (!isOver) return;
    onOver();
    return () => setIsAsking(false);
  }, [isOver, title.id]);

  const { positionMs = null, durationMs = null } = state ?? {};
  const isNextUp =
    goesOn &&
    !isAsking &&
    phase === 'ready' &&
    positionMs !== null &&
    durationMs !== null &&
    durationMs - positionMs <= Math.min(NEXT_BEFORE_MS, durationMs / 10);
  const nextName = next === null ? '' : episodeText(t, next);

  // The rest of a damaged file may play.
  const canSeekOn = state?.error instanceof UnplayableError && state.durationMs !== null;

  const closeWatch = useCloseWatch();
  function closeMenu(): void {
    setOpenMenu(null);
    if (openMenu === 'episodes') episodesButtonRef.current?.focus();
    else (openMenu === 'speed' ? speedButtonRef : qualityButtonRef).current?.focus();
  }
  function toggleMenu(menu: Menu): void {
    if (openMenu === menu) closeMenu();
    else setOpenMenu(menu);
  }
  function onEscape(): void {
    // Some browsers leave full screen and still pass on the key.
    if (hasFullScreen()) fullScreen.toggle();
    else if (openMenu !== null) closeMenu();
    else closeWatch();
  }
  const modal = useModalDialog(dialogRef, {
    onClose: onEscape,
    // On none of the controls: the keys below work right away.
    focusOnOpen: () => frameRef.current?.focus(),
  });
  useMediaKeys(player, state, text, speed, {
    close: closeWatch,
    next: next && (() => goTo(next)),
    onInput,
  });

  useEffect(() => {
    if (!videoRef.current) return;
    // Loading again falls back to the default.
    videoRef.current.defaultPlaybackRate = speed;
    videoRef.current.playbackRate = speed;
  }, [speed]);

  function skip(ms: number): void {
    player.current?.skip(ms);
  }

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    onInput();
    if (event.defaultPrevented || hasModifier(event)) return;
    const { target } = event;
    if (target instanceof Element && target.closest(KEEPS_KEYS)) return;
    // A slider or a choice of speed has the arrow keys to itself.
    const isInput = target instanceof HTMLInputElement;
    const isButton = target instanceof HTMLButtonElement;
    switch (event.key) {
      case ' ':
        // Space presses the button that has the focus.
        if (isButton || (isInput && target.type === 'radio')) return;
        if (!event.repeat) player.current?.toggle();
        break;
      case 'ArrowLeft':
        if (isInput) return;
        skip(-SKIP_MS);
        break;
      case 'ArrowRight':
        if (isInput) return;
        skip(SKIP_MS);
        break;
      case 'ArrowUp':
        if (isInput) return;
        volume.step(VOLUME_STEP);
        break;
      case 'ArrowDown':
        if (isInput) return;
        volume.step(-VOLUME_STEP);
        break;
      default:
        return;
    }
    event.preventDefault();
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const muteLabel = volume.isMuted ? t('play.unmute') : t('play.mute');

  return (
    <dialog
      ref={dialogRef}
      aria-label={name}
      {...modal}
      data-fills-window
      className="fixed inset-0 size-full max-h-none max-w-none overflow-hidden bg-black text-base text-ink"
    >
      <div
        ref={frameRef}
        tabIndex={-1}
        className={`relative size-full overflow-hidden bg-black outline-none ${
          isShown ? '' : 'cursor-none'
        }`}
        onPointerMove={(event) => {
          // Browsers also report a mouse at rest when something changes below it.
          const at = `${event.screenX} ${event.screenY}`;
          if (mouseAt.current !== '' && mouseAt.current !== at) hasInput.current = true;
          mouseAt.current = at;
          if (event.pointerType === 'mouse' || event.target !== videoRef.current) wake();
        }}
        onPointerDown={(event) => {
          hasInput.current = true;
          isMouse.current = event.pointerType === 'mouse';
          // A tap on the picture shows or hides the controls when it ends.
          if (event.target !== videoRef.current) wake();
        }}
        // A finger on a slider doesn't always count as a movement.
        onChange={onInput}
        onClick={(event) => {
          // After a click on a button, space plays and pauses again. Keys that
          // press a button count no clicks, and leave the focus on it.
          const isOnButton = event.target instanceof Element && event.target.closest('button');
          if (event.detail > 0 && isOnButton && !isOnButton.hasAttribute('aria-expanded')) {
            frameRef.current?.focus({ preventScroll: true });
          }
        }}
      >
        {/* Subtitles come with #611. */}
        <video
          ref={videoRef}
          playsInline
          className={`absolute inset-0 size-full ${isFilled ? 'object-cover' : 'object-contain'}`}
          onClick={() => {
            if (openMenu !== null) setOpenMenu(null);
            // A finger first has to bring the controls back.
            else if (isMouse.current) player.current?.toggle();
            else if (isShown) hide();
            else wake();
          }}
          onDoubleClick={() => {
            if (isMouse.current) fullScreen.toggle();
          }}
        />

        {phase === 'failed' && (
          <Notice>
            <p role="alert">{playbackErrorText(t, state?.error)}</p>
            <div className="flex flex-wrap justify-center gap-3">
              {isWorthRetrying(state?.error) && (
                <Button
                  onClick={() => {
                    // The button goes away with the message.
                    frameRef.current?.focus();
                    player.current?.retry();
                  }}
                >
                  {t('play.retry')}
                </Button>
              )}
              {next && <Button onClick={() => playEpisode(next)}>{t('play.next')}</Button>}
              <Button onClick={closeWatch}>{t('play.back')}</Button>
            </div>
          </Notice>
        )}
        {isAsking && next && (
          <Notice>
            <div role="alert">
              <p className="font-bold">{t('play.stillWatching')}</p>
              <p className="text-base text-ink-soft">{t('play.upNext', { name: nextName })}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-3">
              <Button variant="play" autoFocus onClick={() => playEpisode(next)}>
                {t('play.keepWatching')}
              </Button>
              <Button onClick={closeWatch}>{t('play.back')}</Button>
            </div>
          </Notice>
        )}
        {/* Always there: screen readers only announce changes to a status they know. */}
        <p role="status" className="sr-only">
          {isNextUp && t('play.upNext', { name: nextName })}
        </p>
        {isNextUp && (
          <NextUp
            name={nextName}
            skipped={nextQuery.data?.skipped ?? 0}
            onPlay={() => playEpisode(next)}
            onCancel={() => {
              frameRef.current?.focus({ preventScroll: true });
              setCancelledId(title.id);
            }}
          />
        )}
        {phase === 'reconnecting' && <Spinner>{t('play.reconnecting')}</Spinner>}
        {(phase === 'loading' || (phase === 'ready' && state?.isWaiting && isPlaying)) && (
          <Spinner>
            {phase === 'ready' && state?.isConverted ? t('play.converting') : t('play.loading')}
          </Spinner>
        )}

        <div
          className={`pointer-events-none absolute inset-x-0 top-0 flex items-center gap-4 bg-linear-to-b from-black/80 to-transparent px-[clamp(8px,2.4vw,34px)] pt-4 pb-14 duration-300 motion-safe:transition-opacity ${isShown ? '' : 'opacity-0'}`}
        >
          <IconButton
            label={t('play.back')}
            onClick={closeWatch}
            className={`${BAR_BUTTON} ${isShown ? 'pointer-events-auto' : ''}`}
          >
            <BackIcon />
          </IconButton>
          <div className="min-w-0">
            <h2 className="truncate text-[22px] leading-tight font-bold">{text?.title}</h2>
            {text?.detail && <p className="truncate">{text.detail}</p>}
          </div>
        </div>

        {(phase !== 'failed' || canSeekOn) && (
          <div
            className={`pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/85 to-transparent px-[clamp(14px,3vw,40px)] pt-16 pb-5 duration-300 motion-safe:transition-opacity ${isShown ? '' : 'opacity-0'}`}
          >
            <div className={`space-y-1.5 ${isShown ? 'pointer-events-auto' : ''}`}>
              <SeekBar
                // A place in one title means nothing in the next.
                key={title.id}
                state={state}
                onSeek={(ms) => player.current?.seek(ms)}
                onDragChange={setIsDragged}
              />
              {phase !== 'failed' && (
                <div className="flex flex-wrap items-center justify-between gap-x-3">
                  <div className="flex items-center gap-0.5">
                    <IconButton
                      label={isPlaying ? t('play.pause') : t('play.play')}
                      onClick={() => player.current?.toggle()}
                      className={BAR_BUTTON}
                    >
                      {isPlaying ? <PauseIcon /> : <PlayingIcon />}
                    </IconButton>
                    <IconButton
                      label={t('play.skipBack')}
                      onClick={() => skip(-SKIP_MS)}
                      className={BAR_BUTTON}
                    >
                      <SkipBackIcon />
                    </IconButton>
                    <IconButton
                      label={t('play.skipForward')}
                      onClick={() => skip(SKIP_MS)}
                      className={BAR_BUTTON}
                    >
                      <SkipForwardIcon />
                    </IconButton>
                    <IconButton label={muteLabel} onClick={volume.toggleMute} className={BAR_BUTTON}>
                      <SoundIcon isMuted={volume.isMuted} />
                    </IconButton>
                    {volume.canChange && (
                      <input
                        type="range"
                        aria-label={t('play.volume')}
                        aria-valuetext={t('play.volumeOf', {
                          percent: volume.isMuted ? 0 : Math.round(volume.level * 100),
                        })}
                        min={0}
                        max={100}
                        step={5}
                        value={volume.isMuted ? 0 : Math.round(volume.level * 100)}
                        onChange={(event) => volume.setLevel(Number(event.target.value) / 100)}
                        className="ml-1 h-8 w-27 cursor-pointer accent-white max-sm:hidden"
                      />
                    )}
                  </div>
                  <div className="relative ml-auto flex items-center gap-0.5">
                    {openMenu === 'speed' && (
                      <ChoiceMenu
                        id={speedMenuId}
                        title={t('play.speed')}
                        options={SPEEDS.map((option) => ({
                          value: option,
                          label: t('play.speedOf', { speed: option.toLocaleString(i18n.language) }),
                        }))}
                        value={speed}
                        onPick={setSpeed}
                      />
                    )}
                    {openMenu === 'quality' && quality !== null && (
                      <ChoiceMenu
                        id={qualityMenuId}
                        title={t('play.quality')}
                        options={quality.options.map((height) => ({
                          value: height,
                          label: qualityText(t, height),
                        }))}
                        value={quality.current}
                        onPick={(height) => player.current?.setMaxHeight(height)}
                      />
                    )}
                    {openMenu === 'episodes' && isEpisode && (
                      <WatchEpisodes
                        id={episodesMenuId}
                        current={title}
                        onPick={(episode) => {
                          if (episode.episodeId === title.id) playAgain();
                          else playEpisode({ ...episode, id: episode.episodeId });
                        }}
                      />
                    )}
                    {isEpisode && (next !== null || isNextUnknown) && (
                      <IconButton
                        label={t('play.next')}
                        aria-disabled={next === null}
                        onClick={() => next && goTo(next)}
                        className={BAR_BUTTON}
                      >
                        <NextIcon />
                      </IconButton>
                    )}
                    {isEpisode && (
                      <IconButton
                        ref={episodesButtonRef}
                        label={t('play.episodes')}
                        aria-expanded={openMenu === 'episodes'}
                        aria-controls={episodesMenuId}
                        onClick={() => toggleMenu('episodes')}
                        className={`${BAR_BUTTON} ${openMenu === 'episodes' ? 'bg-white/25' : ''}`}
                      >
                        <EpisodesIcon />
                      </IconButton>
                    )}
                    {quality !== null && quality.options.length > 1 && (
                      <IconButton
                        ref={qualityButtonRef}
                        label={t('play.quality')}
                        aria-expanded={openMenu === 'quality'}
                        aria-controls={qualityMenuId}
                        onClick={() => toggleMenu('quality')}
                        className={`${BAR_BUTTON} ${openMenu === 'quality' ? 'bg-white/25' : ''}`}
                      >
                        <QualityIcon />
                      </IconButton>
                    )}
                    <IconButton
                      ref={speedButtonRef}
                      label={t('play.speed')}
                      aria-expanded={openMenu === 'speed'}
                      aria-controls={speedMenuId}
                      onClick={() => toggleMenu('speed')}
                      className={`${BAR_BUTTON} ${openMenu === 'speed' ? 'bg-white/25' : ''}`}
                    >
                      <SpeedIcon />
                    </IconButton>
                    <IconButton
                      label={isFilled ? t('play.fit') : t('play.fill')}
                      onClick={() => setIsFilled(!isFilled)}
                      className={BAR_BUTTON}
                    >
                      <FillIcon isFilled={isFilled} />
                    </IconButton>
                    {fullScreen.isPossible && (
                      <IconButton
                        label={fullScreen.isFull ? t('play.leaveFullScreen') : t('play.fullScreen')}
                        onClick={fullScreen.toggle}
                        className={BAR_BUTTON}
                      >
                        <FullScreenIcon isFull={fullScreen.isFull} />
                      </IconButton>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </dialog>
  );
}
