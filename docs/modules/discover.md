# Discover module

Movies and series from [TMDB](https://www.themoviedb.org), whether they are
in your library or not. Each one says when the library has it already.

## What you need

- **`TMDB_API_KEY`** ([configuration](/configuration)). Without it, the
  Discover page says that the key is missing, and the other pages leave
  their Discover rows out.

## The Discover page

- One trending title in large, then rows with what is **trending this week**,
  **coming soon** (the next 90 days) and **popular**.
- **Everything**, **Movies** or **TV** at the top chooses the type.
- **See all** and the **genres** lead to a page with all titles of a kind.
  There you can change the genre and switch between movies and series.

## The pop-up of a title

A title opens over the page with its description, genres, length or seasons,
score, cast and crew, trailer and similar titles. A title that is in your
library opens the library's own pop-up, which shows the cast, trailer and
similar titles as well.

## On the other pages

- **Home** has a row of trending titles that you don't have yet.
- The **search** lists titles from TMDB below those in your library. It sends
  the words you search for to TMDB.
- **Movies** and **TV** end with popular titles that are not in the library.

## In your library or not

Titles are matched by their TMDB id, so a movie or series that Mediarr has
not matched to TMDB yet shows as not in your library.

| Text | Meaning |
|---|---|
| In your library | A movie with a file, or a series with every episode that has aired |
| Partly in your library | A series with some of its episodes |
| In your library, no file yet | Tracked, with nothing to play |
| In your library, not released yet | Tracked, and still to come out |

## Hiding it

An admin can hide Discover in the settings, like the other modules. Hiding
TV or Movies takes that type out of Discover too, and hiding both hides it.

Requesting titles and a watchlist are not built yet.
