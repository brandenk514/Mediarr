# Web redesign reference

Screenshots of the approved design for the web interface, 1440 px wide. They
show how each page should look when its slice of the redesign
([#581](https://github.com/brandenk514/Mediarr/issues/581)) is done, not how the
app looks today. The site build leaves this folder out.

The titles shown are in the public domain and the artwork is original. Names,
numbers and dates are made up.

Where a screenshot and an issue disagree, the issue wins: it was written later.
Loading, empty and most error states are not drawn.

## Colors and font

The colors are Tailwind theme tokens in
[`apps/web/src/index.css`](../../apps/web/src/index.css), which says what each
one is for. Three rules are easy to miss:

- **Yellow is for the main action**, with dark text on it (`bg-accent text-on-accent`).
- **White is for Play, Resume, Listen and Read** (`bg-play text-on-play`).
- **`line-control` is not in the screenshots.** The fields there are told apart
  only by a slightly lighter background, which is too faint for WCAG AA. Give a
  text field or an unselected switch an edge in this color.

The font is Inter, served by Mediarr itself.

## Logo

[`apps/web/src/assets/logo/`](../../apps/web/src/assets/logo/) has the logo and
the mark alone, each for dark and for light backgrounds. The browser-tab icon is
one meteor instead of four, because four symbols blur at 16 px.

## Main pages

| Screen | What it shows | Issue |
|---|---|---|
| [home](home.webp) | One featured title, then rows that scroll sideways | [#587](https://github.com/brandenk514/Mediarr/issues/587) |
| [search](search.webp) | One search for everything, in the library and not | [#588](https://github.com/brandenk514/Mediarr/issues/588) |
| [requests](requests.webp) | Requests to approve, on the way and ready | [#344](https://github.com/brandenk514/Mediarr/issues/344) |
| [calendar](calendar.webp) | Four weeks for all media types, the chosen day, and missing episodes | [#597](https://github.com/brandenk514/Mediarr/issues/597) |
| [statistics](statistics.webp) | Library statistics on a page of their own | [#264](https://github.com/brandenk514/Mediarr/issues/264) |
| [sign-in](sign-in.webp) | Sign-in over the featured artwork | [#585](https://github.com/brandenk514/Mediarr/issues/585) |
| [not-found](not-found.webp) | The page for an address that does not exist | [#585](https://github.com/brandenk514/Mediarr/issues/585) |

## TV and movies

| Screen | What it shows | Issue |
|---|---|---|
| [tv](tv.webp) | Series library | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [tv-wanted](tv-wanted.webp) | Missing episodes and better versions | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [series-episodes](series-episodes.webp) | Title pop-up of a series, Episodes tab | [#590](https://github.com/brandenk514/Mediarr/issues/590) |
| [series-manage](series-manage.webp) | Title pop-up of a series, Manage tab for admins | [#592](https://github.com/brandenk514/Mediarr/issues/592) |
| [movies](movies.webp) | Movie library, with titles to request below it | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [movies-wanted](movies-wanted.webp) | Missing movies and better versions | [#593](https://github.com/brandenk514/Mediarr/issues/593) |
| [movie-manage](movie-manage.webp) | Title pop-up of a movie, Manage tab, while replacing the match | [#592](https://github.com/brandenk514/Mediarr/issues/592) |

## Music and books

| Screen | What it shows | Issue |
|---|---|---|
| [music](music.webp) | Artists | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [artist](artist.webp) | Artist page: albums, details and release search | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [album](album.webp) | Title pop-up of an album | [#591](https://github.com/brandenk514/Mediarr/issues/591) |
| [books](books.webp) | Authors | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [author](author.webp) | Author page: books, details and release search | [#594](https://github.com/brandenk514/Mediarr/issues/594) |
| [book](book.webp) | Title pop-up of a book | [#591](https://github.com/brandenk514/Mediarr/issues/591) |

## Players and reader

| Screen | What it shows | Issue |
|---|---|---|
| [player-video](player-video.webp) | Video player | [#608](https://github.com/brandenk514/Mediarr/issues/608) |
| [player-video-subtitles](player-video-subtitles.webp) | Video player with the subtitle and audio menu open | [#611](https://github.com/brandenk514/Mediarr/issues/611) |
| [player-music](player-music.webp) | Music player | [#613](https://github.com/brandenk514/Mediarr/issues/613) |
| [player-music-bar](player-music-bar.webp) | Music bar that stays while browsing | [#613](https://github.com/brandenk514/Mediarr/issues/613) |
| [reader](reader.webp) | Book reader, dark | [#440](https://github.com/brandenk514/Mediarr/issues/440) |
| [reader-settings](reader-settings.webp) | Book reader with its settings open, sepia | [#440](https://github.com/brandenk514/Mediarr/issues/440) |

## Settings

| Screen | What it shows | Issue |
|---|---|---|
| [settings-general](settings-general.webp) | Modules, API tokens and system health | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-infrastructure](settings-infrastructure.webp) | Media servers, libraries, indexers, download clients and folders | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-add-indexer](settings-add-indexer.webp) | A form in a pop-up | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
| [settings-activity](settings-activity.webp) | Downloads, imports and library jobs | [#600](https://github.com/brandenk514/Mediarr/issues/600) |
| [settings-users](settings-users.webp) | Users and their roles | [#599](https://github.com/brandenk514/Mediarr/issues/599) |
| [settings-password](settings-password.webp) | Changing a password | [#599](https://github.com/brandenk514/Mediarr/issues/599) |
| [settings-tv](settings-tv.webp) | Quality profiles and file names; the other media tabs follow it | [#598](https://github.com/brandenk514/Mediarr/issues/598) |
