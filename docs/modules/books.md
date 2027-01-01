# Books module

Book library tracking — the Readarr-parity module. It watches the book
files in your media folders and keeps a tracked
author → book → edition database on top, with metadata from OpenLibrary.

## What you need

- A **media folder** with your books
  ([getting started](/getting-started)). An older install can have a synced
  Jellyfin library until it
  [switches](/operations/upgrades#from-plex-or-jellyfin-to-media-folders).

::: warning Plex cannot map book libraries
This is only about installs that still use a media server.
The content-type mapping has no Plex books entry: a books library synced
through Plex is kept for display but never walked or imported. Books
tracking requires Jellyfin (with its books plugin).
:::
- **No API key** — OpenLibrary is anonymous, so book metadata works out of
  the box. Mediarr self-throttles (~1 request/s) and sends the required
  descriptive User-Agent; covers come from your folders and EPUBs, or
  else from OpenLibrary ([covers](/architecture#covers)).
- At least one **indexer** (Torznab/Newznab/RSS/scraper) for release search — optional.

## Library and tracking

- **Books** has three views at the top: **Authors**, **Books** and **Wanted**. An
  author has a page with their books. A book opens in a pop-up over the page, with
  its editions and a **Manage** tab for admins.
- **Monitored** flags at both levels: on the author's page, and in the Manage tab of
  a book.
- **Wanted** has two lists: **Missing**, the monitored books of monitored authors
  without a file, and **Better version available**, the books whose format ranks
  below the best one of the author's quality profile. **Get**, **Get all** and
  **Upgrade** search [right away](/architecture#downloads).
- Edition records carry ISBN-10/ISBN-13; the import engine deduplicates
  editions.

## Reading

**Read** in a book's pop-up opens it in Mediarr, and **Continue reading** goes on
where you stopped, on any device. EPUB and PDF can be read; other formats, such as
MOBI, and copy-protected books cannot.

![Treasure Island open in the reader, on two pages](/screenshots/reader.webp)

- **Aa** has the text size, font and theme, and whether the book shows pages or
  scrolls. The choices are kept for each user. A PDF has a zoom instead of the size and
  font.
- **Contents**, next to it, goes to a chapter.
- A book counts as read from 90 % on. **Mark as read** does it by hand.

## Metadata (OpenLibrary)

- Title **and ISBN** searches both work (ISBN-shaped queries hit
  OpenLibrary's ISBN qualifier); author, work, and edition entities are all
  addressable.
- **ASINs intentionally return an empty result** — OpenLibrary indexes none,
  and conflating identifier systems is a documented non-goal.
- Matching happens **during library import**, and when a media folder is scanned.
- A **daily** job looks up publish dates, for books that have none or whose date is
  recent or still to come. Titles and other details are not refreshed.

## Quality profiles

Readarr-style: quality profiles are assigned **per author**, and their books
inherit the author's profile. Every author starts on the seeded **Any**
profile, which cannot be deleted and is the fallback whenever an assignment
is missing. Editing, deleting, or reassigning a profile automatically
enqueues a **regrade** job.

## Naming

Book naming formats are configurable with a live **preview**.
[Download import](/architecture#downloads) names the files it places with
this format. Files already in your library are never renamed.

## Release search and grabbing

**Search releases**, on the page of an author and in the pop-up of a book, asks your
configured indexers. For a book, admins can **grab** a result, which sends it to a
download client, and see the grab history in the Manage tab.

Monitored books without a file, by a monitored author, are also searched
for **automatically**, unless the book is already matched to an item in your media server. Better
versions are not: press **Upgrade** for those. See
[Downloads](/architecture#downloads) for how auto-search and import work.

## Library import

Admins trigger an **import** job that walks the synced media-server items
from your book libraries and attributes them:

1. The **Jellyfin books plugin's edition ISBN** when present — an ISBN that
   resolves to exactly one tracked book wins (ASINs and Google Books ids are
   different identifier systems, never conflated with an ISBN),
2. otherwise path/filename parsing — patterns like `<author> - <title>` and
   `<author>/<book dir> (<year))/`,
3. otherwise an exact (author, title) match with a year tie-break (a
   surviving tie is reported `ambiguous_title`, never guessed),
4. otherwise new tracked authors/books/editions.

::: info No file reading
The library import from a media server never opens EPUB or PDF files; a scan of
your media folders does. In the import, an edition's format and quality
grade come from the file extension and filename, and stay null when they
cannot be parsed rather than being guessed.
:::

Items that cannot be attributed are reported with static reason codes
(`no_file`, `no_author`, `ambiguous_title`).

## UI surface

| Route | What it shows |
|---|---|
| `/books` | Authors, books, and **Wanted**: missing books and better versions |
| `/books/authors/:id` | Page of an author: books, monitored, quality profile, release search |
| `/books/books/:id` | Book in a pop-up: reading, editions; Manage tab with files, release search and grabs |
| `/settings/books` | Quality profiles (per author) and file names |

Reads are available to any signed-in user; imports, regrade, grabs, naming,
monitored toggles, and profile assignment are **admin-only** (the book
settings tab and author/book pages — module settings follow the
[settings architecture](/architecture#settings-architecture)).

## Limits worth knowing

- Book-library syncing requires **Jellyfin** (Plex has no books mapping).
- A book cannot be given another match by hand, only its files: **Wrong title** in the
  Manage tab moves them to another book.
- The library import from a media server does not open EPUB or PDF files. A scan of
  your media folders does.
- Files already in your library are never renamed.