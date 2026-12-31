# Library statistics

Mediarr counts what is in your library: how complete it is, when titles
were added, what quality their files have, and what Mediarr grabbed for
it. The **Statistics** page shows the counts, the same numbers are on the
REST API under `/api/v1/stats`, and agents read them through the
[`get_library_stats` MCP tool](/mcp) — one set of figures, three ways to
see it. System statistics — the database, Redis and the job queues
themselves — are a separate, admin-only surface, not part of this page.

## The page

![The Statistics page: how complete each media type is, and files by quality](/screenshots/statistics.webp)

The media-type switch at the top — **All**, then one entry per visible
module — is part of the address, so a view can be bookmarked and the Back
button returns to it. **All** sums the visible modules; its percent is
recomputed from the summed counts rather than averaged, because averaging
percents would misreport the library.

| Panel | What it shows |
|---|---|
| Completion cards | One per module: "You have 39 of 140 monitored episodes", the percent complete, and — when anything is missing — a link to the module's missing list |
| Library growth | Titles per recorded day, since the day the counting started |
| Quality | Files by quality, with an **Ungraded** group for files whose grade has not landed yet |
| Added by month | Titles added per month over the last 6 months, the current one included |
| Release decade | Titles per release decade |
| Grabbed per day | Gigabytes of grabbed releases per UTC day over the last 14 days |
| Grabs and imports | Everything sent to a download client in the last 30 days: grabbed, imported, downloading, failed |

## What the numbers mean

The page, the API and the agent tool all follow the same definitions.

### Have, missing, and % complete

Each module counts one kind of unit — TV counts **episodes**, movies count
**movies**, music counts **albums**, books count **books** — and splits
that unit into *have* and *missing*. An item that is linked to a
media-server item counts as having its file, even when Mediarr knows no
path for it:

| Module | What counts as missing |
|---|---|
| TV | Monitored episodes that have aired, with no file and no media-server item. Season-0 specials and unaired episodes are never missing — the TV page's own rule, so both pages show the same number |
| Movies | Monitored, released movies with no file and no media-server item. A movie that is not released yet is not missing |
| Music | Monitored albums of monitored artists that are not linked to a media-server item, and have either no tracks at all or a track with neither a file nor a media-server item |
| Books | Monitored books of monitored authors that have no edition with a file or a media-server item |

In every module, *have* is the rest of the same population: everything
the rule counts, minus the missing. Unmonitored items sit in neither
count, so the percent speaks about what you track, not about everything
in the library.

**% complete** is have ÷ (have + missing), rounded down. It stays below
100 while anything is missing, so 100 means nothing is. A module with
nothing to count answers no percent at all, and the card says "Nothing to
count yet".

### Monitored, titles, and unmatched

- **Monitored** counts the units the module tracks — the episodes, movies,
  albums or books marked monitored.
- **Titles** counts the library's titles: a series, movie, album or book
  with at least one file or media-server item behind it. The growth chart
  counts titles; the have/missing counts above count the units.
- **Unmatched** counts rows that carry no provider id yet — the
  needs-identify state that an identify resolves.

### Added

"Added" counts **titles** — series, movies, albums and books, never
individual episodes, tracks or editions. A title gets its added
date when its file is linked: a media-server item brings the server's own
added date, and a file that Mediarr imported or identified itself takes
the day Mediarr linked it. For a series or a book, the earliest date among
its episodes or editions counts. A title with no such date counts from the
day Mediarr first saw it. The **Added by month** chart covers the last
6 months, the current one included, and shows a zero for a month nothing
was added.

### Quality

The quality chart counts files: episodes for TV, movies for movies,
**tracks** for music — albums are never graded — and editions for books.
Files whose grade has not landed yet form the **Ungraded** group.

### Release decade

Titles by the decade of their release year. A title with no release year
is left out of the chart; the API reports how many there are
(`titlesWithoutYear`).

### Grabbed size — and why it is not your library size

Mediarr knows the size of the releases **it grabbed itself** — the size
the indexer listed for the release — and nothing else. It does not measure
the files in your library: the media lives on your disks and media servers,
and Mediarr keeps no running total of their size. The grabbed figures
answer "how much did Mediarr download for you", not "how big is your
library".

- **Failed grabs are left out** of the size, and the chart's note says
  how many grabs had no known size — releases the indexer listed
  without a size.
- Figures are **per day**, never running totals. Grab rows are deleted
  with their download client, series, movie, album or book, so an all-time
  total could go down. A day's figure is final once the next daily record
  has completed it. Until then, it goes down too when its grabs fail or
  their rows are deleted.
- **Today's figure can still grow**: the next daily record completes the
  day that just ended, so today's bar is topped up afterwards.
- A day with **no record shows a dash** — Mediarr has not recorded that
  day, which is not the same as a day without grabs.

### Grabs and imports

The last 30 days, in four counts: everything **grabbed** (sent to a
download client), **imported** (placed into the library), **downloading**
(sent, not stamped imported or failed yet), and **failed**. The API
carries the import outcomes as well — imports that succeeded or failed
and the files they moved or skipped. Import rows that name no module
count only in the cross-module totals.

## When the counting starts

Mediarr records the library **once a day** — a UTC day — as a background
job. The recording starts the day you install the upgrade that carries
the statistics: the first record is made when the server starts after the
upgrade, and one each day after. Earlier days are **not filled in** for
titles that were already in the library. The growth chart names the day
it starts from, and the API reports it as `firstDay`.

Two consequences:

- Right after an upgrade, before the first run, the page says the first
  daily snapshot has not run yet.
- The chart shows each module's recorded titles per day. A module whose
  recording stopped for a while keeps its last recorded figure rather
  than drawing a drop that never happened.

## Hidden modules

Hiding a module (Settings → General) takes it off the Statistics page:
hidden modules drop out of the overview and its totals, their completion
cards, and the history's default scope. The rest of the statistics keep
answering for a hidden module:

- The module's own statistics still answer — asking for one module by
  name, on the page's API or in the history with `?module=`, works for a
  hidden module.
- The daily record keeps recording hidden modules, so un-hiding one
  leaves no gap in its charts.

The page's media switch lists the visible modules only; a bookmarked view
of a module hidden since the link falls back to **All**. With every
module hidden, the page says there is nothing to count.

## The API

| Route | What it answers |
|---|---|
| `GET /api/v1/stats/overview` | One stat set per **visible** module, the cross-module totals, and the sync freshness of every library, except those of hidden modules. The libraries list is admin-only — for anyone else it is empty. The overview is cached for a minute, best effort |
| `GET /api/v1/stats/:module` | One module's full stat set, its own figures included. Answers for hidden modules; an id the registry does not know — or one without a stat set — answers `not_found` |
| `GET /api/v1/stats/history` | The recorded rows, oldest first, and `firstDay`. `?module=` narrows to one module (hidden ones included); `?days=` narrows the look-back, up to 3660 days |

Every module's set shares one shape — have, missing, percent, monitored,
titles, unmatched, added-per-month, release decades, quality, and the
grab pipeline — and each module adds its own figures on top:

| Module | Its own figures |
|---|---|
| TV | Series, seasons and episode counts, episodes airing in the next 7 days, and a per-series completion list |
| Movies | Movie counts and collections, and how many collections are monitored |
| Music | Artists, albums and tracks, and the total playtime of the tracks |
| Books | Authors, books and editions, and `booksWithoutFiles` — books with no file-bearing edition, monitored or not, which is a wider count than *missing* |

Agents read the same numbers through `get_library_stats`: the overview by
default, one module's set when it names one, and the TV per-series list
paged so it fits an agent's context. See
[agent access (MCP)](/mcp).