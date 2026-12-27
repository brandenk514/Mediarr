import { authorPhotoUrl, type BookAuthorDto, type BookWantedEditionDto } from '@mediarr/shared';
import { api } from '../lib/api';
import { ArtworkImage } from '../components/ArtworkImage';
import { bookQualityBadgeText, wantedEditionLabel } from './book-helpers';
import { ListLink } from '../components/ListLink';
import { TitleLink } from '../components/TitleLink';
import { ListSearch } from '../components/ListSearch';
import { PagedRows } from '../components/PagedRows';
import { MonitoredDot } from '../components/StatusDot';
import { useViewParam } from '../lib/list-params';
import { usePageTitle } from '../lib/page-title';
import { GRID_PAGE_SIZE, ROWS_PAGE_SIZE, usePagedList } from '../lib/paged-list';

/**
 * Books page (issue #46): the tracked author library renders as the same
 * Seerr-style grid the TV, movies and music pages use (#124/#38/#42), and
 * the wanted view (#45) — upgrade candidates below their author's profile
 * cutoff — stays reachable behind the toggle. Matched authors render
 * their OpenLibrary photo, derived from the author key (#192); unmatched
 * and photo-less authors keep the initial tile. Cards link to the
 * /books/authors/:id detail route.
 */

export default function Books() {
  usePageTitle('Books');
  const [view, setView] = useViewParam(['library', 'wanted']);

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Books</h1>
          <p className="text-sm text-zinc-400">
            {view === 'library' ? 'Your tracked book library' : 'Editions below their profile cutoff'}
          </p>
        </div>
        <div
          className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/60 p-1"
          role="group"
          aria-label="Books view"
        >
          <button
            onClick={() => setView('library')}
            aria-pressed={view === 'library'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'library'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Library
          </button>
          <button
            onClick={() => setView('wanted')}
            aria-pressed={view === 'wanted'}
            className={`rounded-md px-3 py-1.5 text-sm transition ${
              view === 'wanted'
                ? 'bg-zinc-700/60 text-zinc-100'
                : 'text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            Wanted
          </button>
        </div>
      </header>

      {view === 'library' ? <BooksLibrary /> : <WantedList />}
    </div>
  );
}

/** The author grid (#46): one card per tracked author. */
function BooksLibrary() {
  const library = usePagedList({
    queryKey: ['books', 'library'],
    load: async (query) => {
      const { authors, total } = await api.booksLibrary(query);
      return { rows: authors, total };
    },
    pageSize: GRID_PAGE_SIZE,
  });

  return (
    <section className="space-y-4">
      <ListSearch label="Search authors" />
      <PagedRows
        list={library}
        pagerLabel="Author pages"
        error="Could not load your book library."
        loading="Loading authors…"
        empty="No authors tracked yet."
      >
        {(rows) => (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 2xl:grid-cols-6">
            {rows.map((author) => (
              <AuthorCard key={author.id} author={author} />
            ))}
          </div>
        )}
      </PagedRows>
    </section>
  );
}

/**
 * One library card (#46/#192): the author's OpenLibrary photo when the
 * row is matched to an author key — photo-less authors downgrade to the
 * initial tile through ArtworkImage's placeholder check — plus the author
 * name and the monitored dot. Unmonitored authors dim — the monitoring
 * state renders per card like the music grid (#42).
 */
function AuthorCard({ author }: { author: BookAuthorDto }) {
  return (
    <ListLink
      to={`/books/authors/${author.id}`}
      className="group rounded-xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-zinc-500"
    >
      <div
        className={`aspect-square overflow-hidden rounded-lg border border-zinc-800 bg-zinc-900 ${
          author.monitored ? '' : 'opacity-60'
        }`}
      >
        <ArtworkImage
          src={authorPhotoUrl(author.authorKey)}
          name={author.name}
          fallbackClassName="flex h-full w-full items-center justify-center bg-zinc-800/60 text-4xl font-bold text-zinc-600"
        />
      </div>
      <div className="mt-2 space-y-1.5">
        <p className="truncate text-sm font-medium text-zinc-200" title={author.name}>
          {author.name}
        </p>
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
          <MonitoredDot monitored={author.monitored} />
        </div>
      </div>
    </ListLink>
  );
}

/**
 * The wanted view (#45/#46): upgrade candidates only — books have no
 * "missing" half (monitored books with no file), mirroring music's #41
 * scope decision. Rows carry the author/book context (#46) and link to the
 * book detail.
 */
function WantedList() {
  const upgrades = usePagedList({
    queryKey: ['books', 'wanted'],
    load: async (query) => {
      const { upgradeCandidates, upgradeCandidatesTotal } = await api.bookWanted(query);
      return { rows: upgradeCandidates, total: upgradeCandidatesTotal };
    },
    pageSize: ROWS_PAGE_SIZE,
  });

  return (
    <>
      <ListSearch label="Search wanted books" />
      <section className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-6">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">Upgrade candidates</h2>
          {upgrades.total !== undefined && (
            <span className="rounded-full bg-zinc-700/40 px-2 py-0.5 text-xs font-medium text-zinc-300">
              {upgrades.total}
            </span>
          )}
        </div>
        <PagedRows
          list={upgrades}
          pagerLabel="Upgrade candidate pages"
          error="Could not load your wanted list."
          loading="Loading…"
          empty="No upgrade candidates — every graded edition meets its author's profile cutoff."
        >
          {(rows) => (
            <ul className="divide-y divide-zinc-800">
              {rows.map((edition) => (
                <WantedRow key={edition.id} edition={edition} />
              ))}
            </ul>
          )}
        </PagedRows>
      </section>
    </>
  );
}

/**
 * One wanted-list row (#46): author — book linking to the book detail,
 * plus the edition's best identifier and the stored format badge — the
 * grade that ranks below the profile cutoff (#45), never a guess.
 */
function WantedRow({ edition }: { edition: BookWantedEditionDto }) {
  const badge = bookQualityBadgeText(edition.quality);
  return (
    <li className="flex items-baseline gap-3 py-2.5 text-sm">
      <TitleLink
        to={`/books/books/${edition.bookId}`}
        className="flex-1 truncate text-zinc-200 transition hover:text-zinc-100"
      >
        {edition.authorName} — {edition.bookTitle}
      </TitleLink>
      <span className="shrink-0 text-xs text-zinc-500">{wantedEditionLabel(edition)}</span>
      {badge !== null && (
        <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs text-zinc-400">
          {badge}
        </span>
      )}
    </li>
  );
}