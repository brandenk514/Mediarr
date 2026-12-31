# A tour of the interface

Where everything is in the web app. The titles in the screenshots are old films,
series and books, or made up, and the artwork is Mediarr's own.

## Home

![Home: a large picture of Metropolis with Resume, More info and Watchlist, and a row to pick up again](/screenshots/home.webp)

- **The title in large** is the movie or series you are in the middle of, or else the
  newest one.
- **Pick up where you left off** goes on with episodes, movies, albums and books, also
  on another device. **Not interested**, in the pop-up of a title, takes it off this
  row and keeps your place. **Mark as played** does what it says.
- Below are requests that are on the way, what was added last, and trending
  titles that you don't have yet.

## At the top of every page

- **The navigation** leads to Discover, the pages of the media types, the calendar and
  the statistics. An admin can hide media types and Discover.
- **The magnifying glass** searches everything: your library first, then titles that
  you can request. See [Discover](/modules/discover#on-the-other-pages).
- **Settings** is the button with the sliders.
- **The button with your initial** has your requests, your watchlist, your account
  settings and **Sign out**. For admins, a number on it says how many requests wait
  for approval.

## The pop-up of a title

![The pop-up of the series Sherlock Holmes: Resume, the marks, the description and the episodes](/screenshots/series.webp)

A movie, series, album or book opens over the page where you clicked it. It has an
address of its own, so it can be bookmarked or sent to someone.

- **Play**, **Resume**, **Listen** or **Read** opens the
  [video player](/modules/movies#watching), the [music player](/modules/music#listening)
  or the [book reader](/modules/books#reading).
- **Episodes**, **Tracks** or **Editions** lists what is in it.
- **Manage** is for admins: monitoring, the quality profile, the match, the files,
  the release search and the grab history. Everyone else has **Details** there, with
  the release search but without the rest.
- The cast and similar titles are at the end, for movies and series.

Artists and authors have pages of their own.

## The pages of the media types

TV, Movies, Music and Books show the library as covers, with a search. The switch at
the top right leads to **Wanted**, with what is missing and what has a better version.
Admins can look for one title, or for all that are missing.

## Calendar

![The calendar with four weeks, and new titles on their days](/screenshots/calendar.webp)

Four weeks with the releases of all media types, as a month or as a list. The arrows
go back and forward, and the buttons at the top show one media type. A movie is there
once for each date: in cinemas, digital and on disc. Missing episodes are listed below.

## Settings

| Section | What is in it |
|---|---|
| **General** | Which media types are shown, limits for converting videos, API tokens, and **System health** with the version |
| **Infrastructure** | Media folders and when they are scanned, indexers, download clients, importing downloads |
| **Unmatched files** | Files whose title Mediarr is not sure about. Choose the title, or have Mediarr ignore them |
| **Activity** | Running scans, everything in your download clients, recent imports, and jobs to start by hand |
| **Backups** | Making, scheduling, downloading and deleting [backups](/operations/backups) |
| **Users** | People, their roles and passwords, and what Discover shows you |
| **Discover** | What [Discover](/modules/discover#what-it-shows) shows everyone |
| **TV**, **Movies**, **Music**, **Books** | Quality profiles and the names of imported files |

Only admins see all of it. Everyone else has **General**, with their API tokens and
the system health, and **Account**, where they change their password and choose the
regions and languages of Discover.

**Passwords:** everyone changes their own under **Settings → Users** or **Account**.
An admin can also set one for someone else there.

## On a phone

All pages work on a phone too. The navigation wraps onto lines of its own below the logo,
and the settings sections become buttons above the page.
