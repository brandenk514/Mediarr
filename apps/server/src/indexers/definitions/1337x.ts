/**
 * The curated 1337x definition (M17 slice F, #246) — the site that
 * started the milestone (#240: keyless, Cloudflare-rejected, no native
 * Torznab API). Verified against the live site on 2026-12-20: search
 * pages answer Cloudflare challenges to non-browser clients (the solver
 * route, #245), empty and out-of-range pages answer 200 without a result
 * table (the pagination stop signal), and category search takes the
 * site's own capitalized slugs.
 *
 * **Grab-time magnet resolution (#252).** The search markup carries no
 * per-row magnet or .torrent link — every row links to its detail page,
 * detail pages are themselves Cloudflare-walled, and the old
 * /download/<id>.torrent pattern 404s (verified 2026-12-20). Rows map the
 * detail-page href as the downloadUrl and display fully — title, size,
 * seeders, leechers, category-narrowed search — and this definition
 * declares the detail-page shape: the grab layer resolves a row's link
 * through the solver at grab time (one round-trip per grab, #252) and
 * pushes the magnet the page carries. The guid stays the site's torrent
 * id — no info hash exists on the search row — so 1337x rows do not
 * dedupe against the info-hash family (tpb, nyaa, torznab); a successful
 * grab records the resolved magnet's info hash as its torrentId.
 *
 * Category mapping: the site's category-search path with its capitalized
 * slugs; unmapped media types (books today) substitute the empty string,
 * which the site answers 200-without-results — a healthy empty search,
 * not a failure (verified 2026-12-20).
 */
import type { ScraperDefinition } from './types.js';

export const definition1337x: ScraperDefinition = {
  id: '1337x',
  displayName: '1337x',
  defaultBaseUrl: 'https://www.1337x.to',
  searchPath: '/category-search/{query}/{category}/{page}/',
  format: 'html',
  // The site is Cloudflare-challenged (verified 2026-12-20: a direct
  // fetch answers 403 "Just a moment..."); searches and probes go
  // solver-first whenever a solver is configured (#245) and stay
  // direct-only without one.
  needsSolver: true,
  rowsSelector: 'table.table-list tbody tr',
  fields: {
    title: { selector: 'a[href^="/torrent/"]' },
    // The detail-page href — resolved to the page's magnet at grab time
    // (#252); see the detail-page declaration below.
    downloadUrl: { selector: 'a[href^="/torrent/"]', attr: 'href' },
    // The size cell carries a nested mobile duplicate (the size text
    // beside a seeds span) — the capture lifts the size out of it.
    size: { selector: 'td.coll-4.size', capture: '([0-9][0-9.,]*\\s*[kKMgGtT]i?B)' },
    seeders: { selector: 'td.coll-2.seeds' },
    leechers: { selector: 'td.coll-3.leeches' },
    // The site's torrent id — no info hash exists on the search row (see
    // above); stable across searches of the same site.
    guid: { selector: 'a[href^="/torrent/"]', attr: 'href', capture: '/torrent/([0-9]+)/' },
  },
  // The site's own category-search slugs — capitalized, as the page's
  // category filter emits them. Books maps none: the empty-category URL
  // answers a healthy empty page (verified). Games joins when M15 ships.
  categories: { tv: 'TV', movies: 'Movies', music: 'Music' },
  // Two pages: the site answers 20–40 rows per page depending on the
  // search shape, and every page is a solver round-trip when the solver
  // is on (#245) — the budget caps the work, an empty page stops it.
  pagination: { maxRequests: 2 },
  // Detail-page resolution (#252): the row's link leads to the page that
  // carries the magnet (verified 2026-12-25 against a recorded page —
  // the magnet lives in an <a href="magnet:..."> of the download
  // section; the site's obfuscated class names rotate per deploy, so the
  // selector is structural). The gate fetches only paths on the row's
  // own origin of this shape, through the solver the site already needs
  // for its searches.
  detailPage: {
    pathPattern: '^/torrent/[0-9]+/',
    magnet: { selector: 'a[href^="magnet:"]', attr: 'href' },
  },
};