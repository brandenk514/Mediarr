# Discover module

Movies and series from [TMDB](https://www.themoviedb.org), whether they are
in your library or not. Each one says when the library has it already. Albums
from [MusicBrainz](https://musicbrainz.org) and books from
[Open Library](https://openlibrary.org) can be found with the search.

## What you need

- **`TMDB_API_KEY`** ([configuration](/configuration)). Without it, the
  Discover page says that the key is missing, and the other pages leave
  their Discover rows out.
- Nothing for albums and books: both providers work without a key.

## The Discover page

![The Discover page: a trending film in large, and a row of trending titles](/screenshots/discover.webp)

- One trending title in large, then rows with what is **trending this week**,
  **coming soon** (the next 90 days) and **popular**.
- **Everything**, **Movies** or **TV** at the top chooses the type.
- **See all** and the **genres** lead to a page with all titles of a kind.
  There you can filter and sort them, switch between movies and series, and
  hide what is in the library.

## Filters and sorting

The page with all titles combines any of these. They are in its address, so a
filtered page can be bookmarked, and the back button undoes a change.

- Always there: genre, year, original language, length, score, streaming service
  and the order.
- Under **More filters**: exact dates, lengths and scores, the number of votes, the
  studio, keywords to include and to leave out, the age rating (movies) and the
  status (series). TMDB cannot filter series by age rating.
- Each filter in use has a button that takes it off, next to the number of titles.
  That number is TMDB's, so it includes titles that are hidden.
- The pop-up of a title links to all titles of its **studios**, **networks** and
  **keywords**.

Good to know:

- Without a choice of its own, the language follows the settings below. Age ratings
  are those of the region for release dates.
- Only titles with at least 100 votes count when you filter or sort by score, unless
  you choose another number of votes.
- **Newest first** leaves out what is still to come, unless you choose dates for it.
- Several keywords to include mean titles that have all of them.
- The streaming data comes from [JustWatch](https://www.justwatch.com), through TMDB.

## What it shows

Admins choose this for everyone under **Settings → Discover**:

- **Region for release dates** decides what is coming soon: a movie counts from
  its release in cinemas there, or its digital release if it has no other. TMDB
  has no dates by region for series. The same region decides when a movie in your
  library counts as released, from the next refresh of its details on.
- **Region for streaming services** decides which services the filter offers, and
  what is on them.
- **Original languages** limits every list to titles made in these languages.
- **Hide titles that are in the library**, with a file or without.
- **Hide titles that are already requested**: those that wait for approval, and
  those in the library that have no file yet.

Everyone can choose their own two regions and languages under **Settings → Users**,
which is called **Account** for those who are not admins. What you don't choose
follows the admin's choice.

All of this is for the rows and the pages behind them. The search always finds
every title. When little is left of a page, the next ones are loaded as well: up
to two pages for a row, and up to five at a time for a page with all titles.

The pop-up of a movie that is still to come has its date in your region too.

## The pop-up of a title

A title opens over the page with its description, genres, length or seasons,
score, cast and crew, trailer and similar titles. A series has its seasons
too: open one to see its episodes and their air dates. A title that is in your
library opens the library's own pop-up, which shows the cast, trailer and
similar titles as well.

## People and collections

- **A person** in the cast and crew leads to their page, with their biography,
  the titles they acted in and the ones they worked on in another way.
- **All cast and crew** lists everyone who worked on the title.
- **A movie of a collection** leads to a page with all movies of that
  collection, and says which ones are in your library.

## On the other pages

- **Home** has a row of trending titles that you don't have yet.
- The **search** lists titles from TMDB below those in your library. It sends
  the words you search for to TMDB. It finds people as well.
- To find a title by its ID, search for `tmdb:603`, `imdb:tt0133093` or
  `tvdb:81189`.
- **Movies** and **TV** end with popular titles that are not in the library.

## Albums and books

The search also lists albums and books that are not in your library, in rows of
their own, and the artists and authors who match.

- An album or a book opens over the page, with who made it and its year.
- **An artist or an author** leads to a page with their albums and EPs, or their
  books, and says which ones are in your library. Singles are not listed.
- An album or a book that exists in several editions is listed once.
- MusicBrainz and Open Library allow about one request a second for the whole server.
  They are asked only after a longer pause in typing, and their rows can take a few
  seconds. The other rows don't wait for them.
- The words you search for are sent to both, unless Music or Books is hidden.
- There are no rows with popular albums or books: neither provider has a list
  of them that Mediarr uses yet.

## In your library or not

Titles are matched by their TMDB id, so a movie or series that Mediarr has
not matched to TMDB yet shows as not in your library. Albums and books are matched
by their MusicBrainz or Open Library id, or by title and artist or author.

| Text | Meaning |
|---|---|
| In your library | A movie or book with a file, a series with every episode that has aired, or an album with every track |
| Partly in your library | A series with some of its episodes, or an album with some of its tracks |
| In your library, no file yet | Tracked, with nothing to play |
| In your library, not released yet | Tracked, and still to come out |
| Requested | Not in your library, and waiting for an admin's approval |

## Requests

Every movie, series, album and book that is not in the library has a **Request** button.

- A request of a user waits until an admin approves it. Until then the user can
  cancel it. An admin's own request is approved at once.
- **Requests**, in the account menu, lists what waits for approval, what is on
  the way and what can be played or read. Users see their own requests, admins everyone's.
- Admins see the number of waiting requests on the account button. They approve
  or decline each one, or approve all, and can undo a decision until they leave
  the page.
- Approving adds the title to the library, monitored and with the default quality
  profile. If that fails, the request stays in the list and says why.
- Approving an album or a book adds only that one. An artist or author who is new to
  the library is added too, without their other titles, and gets the default quality
  profile. For one who is there already, theirs applies.
- When your library has the artist or author, but does not monitor them, the approval
  fails: nothing of theirs is downloaded. Turn on **Monitored** on their page first.
- **Home** shows what is waiting or approved but has no file yet.

The rules behind it are in the [architecture](/architecture#requests).

## Watchlist

The bookmark on a movie or series puts it on your watchlist, whether it is in the
library or not. It is on the covers, in the pop-ups and on the large picture of Home
and Discover. With a mouse it shows when you point at a cover, and it stays while the
title is on the list. The same button takes the title off again, and both can be undone.

- **Watchlist**, in the account menu, lists the titles with what the library has of
  each, and has a search.
- Only you can see your list. Admins cannot see it either.
- Adding a title does not request it. The page has a **Request** button for each title
  that is not in the library.
- A series is saved as a whole. A title that is not matched to TMDB has no bookmark.
- The list shows the year and pictures from when you added the title.

## Hiding it

An admin can hide Discover in the settings, like the other modules. Hiding
TV or Movies takes that type out of Discover too, and hiding both hides the page.
Hiding Music or Books takes their titles out of the search.
