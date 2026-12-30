# TV module

Series and episode tracking — the Sonarr-parity module. It watches the TV
libraries your media server exposes, keeps a tracked series/episode database
on top, and tells you what aired, what is missing, and what to look for.

## What you need

- A synced **Plex or Jellyfin** TV library ([how syncing works](/architecture#media-server-integration)).
- **`TMDB_API_KEY`** for metadata (search, series details, episode lists,
  the daily refresh). Without it, metadata routes answer
  `provider_not_configured` — everything else keeps working.
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Series grid** with cover art, and a **series detail** page listing
  seasons and episodes with per-series stats. Season 0 holds specials.
- **Monitored** flag per series — monitored series feed the missing list and
  the metadata refresh.
- Episodes track their file state from the synced media-server items; an
  episode whose file disappears in Jellyfin/Plex stops counting as present.

## Watching

**Play** next to an episode opens the video player, and **Resume** goes on where
you stopped. At the top of a series, the button starts the episode you are at.
The keys and the formats that play are those of
[movies](/modules/movies#watching).

The list opens on the season and the episode where you are. The check mark next
to an episode marks it as played or not played, and **Mark season as played** does
that for a whole season. Both can be undone.

Shortly before the end of an episode, the player offers the next one, and starts
it when the episode is over. **Cancel** keeps it from doing so.

- After the last episode of a season comes the first one of the next. Specials
  are not part of the order.
- Episodes without a file are skipped, and the player says how many.
- After three episodes without a key, click or movement, the player asks whether
  you are still watching.
- **Next episode** and **Episodes**, at the bottom right, go to another episode at
  any time.

## Calendar and missing

- **Calendar** — episodes that aired (or will air) in a window, up to 366
  days per query.
- **Missing** — monitored episodes with no file, as of now. This is the
  "what should I go find" list. Specials (season 0) are left out.

## Series from your folders

Mediarr reads the TV files in your root folders and links them to series and
episodes by itself.

- **One folder per series** works best: `Show (2010)/Season 01/Show - S01E01.mkv`.
  The year, or a country as in `The Office (US)`, tells series with the same
  name apart.
- **Ids are certain.** `{tvdb-…}`, `{tmdb-…}` or `{imdb-…}` in the folder's name
  (also `[tvdbid-…]` and so on), or a `tvshow.nfo` in the folder, come before
  the name.
- **Episodes** may be `S01E01`, `1x01`, several in one file (`S01E01-E03`), a
  date (`2024-03-15`), or only a number in a season folder. Specials go in
  `Specials` or `Season 00`. A number without a season, as anime often has, is
  used only when it can mean just one episode.
- **Only a clear match counts.** Other files stay out of the library. A series
  that you reassigned stays that way, also for new files in its folder.
- With several files for one episode, the best quality is used. When it is
  gone, the next best takes its place.
- Without a TMDB key, series are named after their folders, and dates and
  numbers without a season cannot be matched.

## Metadata (TMDB)

- Search TMDB for a series, view season/episode details, and attach the
  result to a tracked series.
- A **daily refresh** job keeps tracked series' metadata current — it runs
  only when a TMDB key is configured; it can also be triggered manually
  (admin).
- **Manual identify**: if a series was matched to the wrong TMDB entry (or
  not matched at all), an admin can reassign it — the replacement flows
  through on the next refresh.
- **Remove**: an admin can take a series that was added by mistake out of the
  library, in the Manage tab. Only without files, because the next scan would
  bring it back and Mediarr deletes no media, and not while a download for it
  is running.

## Quality profiles

Per-series quality profiles decide what "good enough" means. Every series
starts on the seeded **Any** profile, which cannot be deleted and is the
fallback whenever a profile assignment is missing. Editing, deleting, or
reassigning a profile automatically enqueues a **regrade** job that
re-parses stored episode qualities against the new rules.

## Naming

Episode naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

The series detail page can search your configured indexers for releases of
that series. Admins can **grab** a result, which sends it to a download
client, and see the series' grab history on the same page.

Monitored episodes that have aired and have no file are also searched for
**automatically**, as long as their series is monitored. Specials
(season 0) and rows that cover several episodes (`5-6`) are left to manual
grabs. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your TV libraries and attributes them to tracked series:

1. The media server's TMDB provider id when present (Jellyfin exposes it),
2. otherwise an exact title match,
3. with an optional **filename attribution** mode (default off, admin
   setting) that tries a filename-derived series title before creating
   anything new.

Episode numbering comes from the media-server item first, filename parsing
as fallback. Items that cannot be attributed are reported with static reason
codes — Mediarr never guesses a match. Import reads no media files:
attribution is by provider ids, paths, and filenames only.

## UI surface

| Route | What it shows |
|---|---|
| `/tv` | Series grid, missing episodes, better versions |
| `/calendar` | Releases of every media type in four weeks, missing episodes |
| `/tv/series/:id` | Series in a pop-up: episodes by season with what is missing; monitored toggle, identify, release search, grabs |
| `/settings/tv` | TV settings tab: quality profiles, episode naming, series attribution |

Reads are available to any signed-in user; imports, refresh, regrade,
grabs, naming, identify, removal, monitored toggles, and profile assignment are
**admin-only** (the TV settings tab and series detail — module settings
follow the [settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- **TMDB only** for now — TVDB can be added behind the same provider
  interface later.
- Files already in your library are never renamed.
- Import attributes from library metadata and filenames — it does not open
  episode files.