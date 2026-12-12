import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { AuthProvider, LoginPage, RequireAuth } from './lib/auth';
import Shell from './pages/Shell';
import Home from './pages/Home';
import ModulePage from './pages/ModulePage';
import Settings from './pages/Settings';
import Tv from './pages/Tv';
import TvSeriesDetail from './pages/TvSeriesDetail';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { refetchOnWindowFocus: false, retry: 1 },
  },
});

// TV has a real page (issue #104); the rest stay roadmap stubs until their
// milestones land.
const MODULE_ROUTES = [
  { path: 'movies', name: 'Movies', milestone: 'M5' },
  { path: 'music', name: 'Music', milestone: 'M6' },
  { path: 'books', name: 'Books', milestone: 'M7' },
  { path: 'games', name: 'Games', milestone: 'M8' },
];

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route
              element={
                <RequireAuth>
                  <Shell />
                </RequireAuth>
              }
            >
              <Route index element={<Home />} />
              <Route path="tv" element={<Tv />} />
              <Route path="tv/series/:id" element={<TvSeriesDetail />} />
              {MODULE_ROUTES.map((mod) => (
                <Route
                  key={mod.path}
                  path={mod.path}
                  element={<ModulePage name={mod.name} milestone={mod.milestone} />}
                />
              ))}
              <Route path="settings" element={<Settings />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </QueryClientProvider>
  );
}