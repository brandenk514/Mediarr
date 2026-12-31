import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, Suspense, useState } from 'react';
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
  useNavigationType,
} from 'react-router-dom';
import { AudioPlayerProvider } from './components/AudioPlayer';
import { ToastProvider } from './components/Toast';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ReadFailed } from './components/ReadFailed';
import { ApiError } from './lib/api';
import { AuthProvider, RequireAuth } from './lib/auth';
import { CoveredContext, NewEntryContext, popUpAt } from './lib/pop-up';
import { playerKey, watchAt } from './lib/watch';
import Shell from './pages/Shell';
import Home from './pages/Home';
import Discover from './pages/Discover';
import DiscoverBrowse from './pages/DiscoverBrowse';
import DiscoverCollection from './pages/DiscoverCollection';
import DiscoverCreator from './pages/DiscoverCreator';
import DiscoverCredits from './pages/DiscoverCredits';
import DiscoverPerson from './pages/DiscoverPerson';
import DiscoverTitle from './pages/DiscoverTitle';
import DiscoverWork from './pages/DiscoverWork';
import ModulePage from './pages/ModulePage';
import Settings from './pages/Settings';
import BooksTab from './pages/settings/BooksTab';
import DiscoverTab from './pages/settings/DiscoverTab';
import GeneralTab from './pages/settings/GeneralTab';
import InfrastructureTab from './pages/settings/InfrastructureTab';
import UnmatchedFilesTab from './pages/settings/UnmatchedFilesTab';
import MoviesTab from './pages/settings/MoviesTab';
import MusicTab from './pages/settings/MusicTab';
import TvTab from './pages/settings/TvTab';
import ActivityTab from './pages/settings/ActivityTab';
import BackupsTab from './pages/settings/BackupsTab';
import UsersTab from './pages/settings/UsersTab';
import Tv from './pages/Tv';
import TvSeriesDetail from './pages/TvSeriesDetail';
import Movies from './pages/Movies';
import MovieDetail from './pages/MovieDetail';
import Music from './pages/Music';
import ArtistDetail from './pages/ArtistDetail';
import AlbumDetail from './pages/AlbumDetail';
import Books from './pages/Books';
import AuthorDetail from './pages/AuthorDetail';
import BookDetail from './pages/BookDetail';
import Requests from './pages/Requests';
import Search from './pages/Search';
import Calendar from './pages/Calendar';
import Statistics from './pages/Statistics';
import NotFound from './pages/NotFound';
import Watch from './pages/Watch';
import Watchlist from './pages/Watchlist';
import SignIn from './pages/SignIn';

// On its own: what reads PDFs is as large as the rest of the app.
const Read = lazy(() => import('./pages/Read'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      refetchOnWindowFocus: false,
      // Once, unless the server says there is no such thing.
      retry: (failures, error) =>
        failures < 1 && !(error instanceof ApiError && error.status === 404),
    },
  },
});

// Every shipped module (TV #104, Movies #38, Music #42, Books #46) has a
// real page; the games stub was removed with #213 until M15 lands the real
// module. The stub mechanism stays for future roadmap modules.
const MODULE_ROUTES: { path: string; name: string; milestone: string }[] = [];

/**
 * The page for the address, with a title's pop-up over it (`lib/pop-up.ts`),
 * and the video player or the book reader over both (`lib/watch.ts`).
 */
function Pages() {
  const current = useLocation();
  const watch = watchAt(current);
  // Below the player, everything stays as it was.
  const location = watch?.below ?? current;
  const isNewEntry = useNavigationType() !== 'POP' && watch === null;
  // The history entry whose title turned out not to exist.
  const [unknown, setUnknown] = useState<string>();
  const popUp = location.key === unknown ? null : popUpAt(location);
  const onUnknown = () => setUnknown(location.key);
  return (
    <NewEntryContext value={isNewEntry}>
      <CoveredContext value={popUp !== null || watch !== null}>
        {/* Always with a location: adding one later would reset the page. An
            unknown title has no route here, so it shows "not found". */}
        <Routes location={popUp?.page ?? location}>
          <Route element={<Shell />}>
            <Route index element={<Home />} />
            <Route path="search" element={<Search />} />
            <Route path="discover" element={<Discover />} />
            <Route path="discover/browse" element={<DiscoverBrowse />} />
            <Route path="discover/person/:id" element={<DiscoverPerson />} />
            <Route path="discover/artist/:id" element={<DiscoverCreator type="album" />} />
            <Route path="discover/author/:id" element={<DiscoverCreator type="book" />} />
            <Route path="discover/collection/:id" element={<DiscoverCollection />} />
            <Route path="discover/movie/:id/credits" element={<DiscoverCredits type="movie" />} />
            <Route path="discover/series/:id/credits" element={<DiscoverCredits type="series" />} />
            <Route path="tv" element={<Tv />} />
            <Route path="movies" element={<Movies />} />
            <Route path="music" element={<Music />} />
            <Route path="music/artists/:id" element={<ArtistDetail />} />
            <Route path="books" element={<Books />} />
            <Route path="books/authors/:id" element={<AuthorDetail />} />
            <Route path="calendar" element={<Calendar />} />
            <Route path="requests" element={<Requests />} />
            <Route path="watchlist" element={<Watchlist />} />
            <Route path="stats" element={<Statistics />} />
            {MODULE_ROUTES.map((mod) => (
              <Route
                key={mod.path}
                path={mod.path}
                element={<ModulePage name={mod.name} milestone={mod.milestone} />}
              />
            ))}
            {/* Tabbed settings area (issue #206, #117 decision): the shell
                lives in pages/Settings.tsx, the sections under
                pages/settings/. Module tabs derive from the server module
                registry, so #166 can hide modules without another
                restructure. */}
            <Route path="settings" element={<Settings />}>
              <Route index element={<Navigate to="general" replace />} />
              <Route path="general" element={<GeneralTab />} />
              <Route path="infrastructure" element={<InfrastructureTab />} />
              <Route path="unmatched" element={<UnmatchedFilesTab />} />
              <Route path="activity" element={<ActivityTab />} />
              <Route path="backups" element={<BackupsTab />} />
              <Route path="users" element={<UsersTab />} />
              <Route path="discover" element={<DiscoverTab />} />
              <Route path="tv" element={<TvTab />} />
              <Route path="movies" element={<MoviesTab />} />
              <Route path="music" element={<MusicTab />} />
              <Route path="books" element={<BooksTab />} />
              <Route path="*" element={<Navigate to="/settings/general" replace />} />
            </Route>
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </CoveredContext>
      <CoveredContext value={watch !== null}>
        {popUp && (
          <Routes location={location}>
            <Route path="discover/movie/:id" element={<DiscoverTitle type="movie" onUnknown={onUnknown} />} />
            <Route path="discover/series/:id" element={<DiscoverTitle type="series" onUnknown={onUnknown} />} />
            <Route path="discover/album/:id" element={<DiscoverWork type="album" onUnknown={onUnknown} />} />
            <Route path="discover/book/:id" element={<DiscoverWork type="book" onUnknown={onUnknown} />} />
            <Route path="movies/:id" element={<MovieDetail onUnknown={onUnknown} />} />
            <Route path="tv/series/:id" element={<TvSeriesDetail onUnknown={onUnknown} />} />
            <Route path="music/albums/:id" element={<AlbumDetail onUnknown={onUnknown} />} />
            <Route path="books/books/:id" element={<BookDetail onUnknown={onUnknown} />} />
          </Routes>
        )}
      </CoveredContext>
      {watch &&
        (watch.title.type === 'book' ? (
          <ErrorBoundary fallback={<ReadFailed />}>
            <Suspense>
              <Read key={`${watch.title.id} ${watch.title.editionId}`} title={watch.title} />
            </Suspense>
          </ErrorBoundary>
        ) : (
          <Watch key={playerKey(watch.title)} title={watch.title} />
        ))}
    </NewEntryContext>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<SignIn />} />
              <Route
                path="*"
                element={
                  <RequireAuth>
                    <ToastProvider>
                      <AudioPlayerProvider>
                        <Pages />
                      </AudioPlayerProvider>
                    </ToastProvider>
                  </RequireAuth>
                }
              />
            </Routes>
          </BrowserRouter>
        </AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}