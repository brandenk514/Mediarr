# Contributing to Mediarr

Thanks for your interest in contributing! **Mediarr** is a fork of
[Seerr](https://github.com/seerr-team/seerr) — an open-source media request
and discovery manager for Jellyfin, Plex, and Emby — and it is being
transformed into a self-contained stack:

- Seerr's frontend and UX stay as they are.
- The Radarr/Sonarr (`*arr`) integrations are removed; requests become
  internal state managed by Mediarr itself.
- The app is backed by its own **PostgreSQL** (persistence) and **Redis**
  (cache, sessions, queues); SQLite goes away.
- It runs as containers: app + PostgreSQL + Redis.

The transformation is planned work, not ad-hoc changes: see the repository's
milestones and issues (v0.1.0 → v0.5.0) and the
[roadmap board](https://github.com/users/brandenk514/projects/8).

Before you get started:

- Read the [code of conduct](CODE_OF_CONDUCT.md) — the short version is: be
  decent to each other.
- **Security issues do not go through here.** If you think you found a
  vulnerability, read [SECURITY.md](SECURITY.md) and use the private
  reporting channel. Never post vulnerable code or secrets in a public issue
  or pull request.
- **Work with the plan.** Pick issues from the milestones, and comment on an
  issue to avoid duplicate work. Contributions that add new `*arr`
  dependencies or otherwise work against the roadmap will be declined — open
  a proposal first if you want to go that direction.
- **AI assistance must be disclosed** — see the
  [AI Assistance Notice](#ai-assistance-notice) below.

## Review times

Mediarr is maintained by volunteers in their free time, so there is no set
timeline for reviews. Depending on maintainer availability and how much work
a change takes to review, it can take days to weeks, and a small diff does
not mean a quick review. **Commenting to ask why a pull request has not been
reviewed yet, pinging maintainers, or re-requesting review will not speed
things up.** This applies to comments on other people's pull requests as
well.

## Before contributing

> [!WARNING]
>
> **Large features and significant refactors need maintainer sign-off before
> you start coding.** If your contribution adds a major new feature, makes
> sweeping changes across the codebase, or refactors a substantial part of
> the project, open a proposal in
> [GitHub Discussions](https://github.com/brandenk514/Mediarr/discussions)
> first. Describe what you want to change and why, and wait for agreement on
> the direction before opening a pull request. Large pull requests opened
> without prior discussion may be closed without review.
>
> **Claim the issue you work on.** The milestone issues are the agreed scope
> for each release; if the work you want does not have an issue yet, discuss
> it first so it can be planned into a milestone.

## AI Assistance Notice

> [!IMPORTANT]
>
> Issues and comments are contributions too, and this policy covers them.
>
> **AI-driven contributions are not allowed and will be rejected**, even if
> you reviewed and tested them. This is an open-source project maintained by
> volunteers, and our time goes into reviewing your work, not your AI's. We
> have no issue with contributors using AI tools as an aid, but the
> contribution has to be yours, and it is your responsibility to make sure
> it meets our quality standards.
>
> **We expect AI-assisted development, not AI-driven development.** Use AI
> as a tool to help you understand the codebase, debug, or scaffold something
> you then write yourself. If an AI wrote the change and your involvement was
> limited to reviewing, testing, and submitting it, that is AI-driven
> development whether or not you disclosed it. The approach and the
> implementation have to be yours, and you have to understand every line of
> it. Whether a contribution is AI-assisted or AI-driven is the
> maintainers' call, based on how it reads and how you handle review;
> claiming you drove it does not override that. Contributors who repeatedly
> submit AI-driven work may be banned.
>
> Signs of unreviewed AI output include, but are not limited to:
>
> - Blank or template-default pull request descriptions
> - AI-generated descriptions that replace our template with their own
>   structure instead of following the pull request template
> - AI-generated content moved under our template's headers without being
>   rewritten in your own words
> - Unchecked checklists, or a missing checklist entirely
> - Failing CI that `pnpm build` or the test suite would have caught
> - Code that does not match the described changes
> - Inability to answer questions about the submitted code
>
> If you are using **any kind of AI assistance** to contribute to Mediarr,
> it must be disclosed in the **AI Disclosure** section of your pull request
> or issue, along with the extent of the assistance (e.g. docs only vs. code
> generation). Pull request responses and issue comments must be written in
> your own words — the one exception is AI-assisted translation, which must
> also be disclosed. Trivial tab-completion (single keywords or short
> phrases) does not need to be disclosed.
>
> Disclosure does not exempt a contribution from the policy above — see the
> "AI-driven" rule.
>
> Examples that meet our bar:
>
> > **AI Disclosure:** I designed the approach and wrote the implementation
> > myself. I used Claude to scaffold the initial component and help debug a
> > TypeScript generics issue.
>
> > **AI Disclosure:** None.

## Development

### Tools required

- [Node.js](https://nodejs.org/en/download/) 22.19+ or 24.22+ (see the
  `engines` field in `package.json`)
- [pnpm](https://pnpm.io/installation) 10.x — the `preinstall` script rejects
  other package managers
- [Git](https://git-scm.com/downloads)
- [Docker](https://docs.docker.com/get-docker/) (optional — for the
  compose-based dev stack)
- An editor with TypeScript support; [VSCode](https://code.visualstudio.com/)
  is recommended and the workspace ships recommended extensions

### Getting started

1. [Fork](https://help.github.com/articles/fork-a-repo/) the repository to
   your own GitHub account and
   [clone](https://help.github.com/articles/cloning-a-repository/) it
   locally:

   ```bash
   git clone https://github.com/YOUR_USERNAME/Mediarr.git
   cd Mediarr
   ```

2. Create a new branch off `main` (this repository's default branch —
   upstream Seerr uses `develop`; syncing with it is a maintainer task):

   ```bash
   git switch -c feat/short-description
   ```

   Name your branch `<type>/<short-description>`, where `<type>` is the
   [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/)
   type of the change (`feat`, `fix`, `docs`, `chore`, `refactor`, `test`,
   …). Good examples: `docs/docker`, `fix/title-cards`. Bad examples: `bug`,
   `feature`, `patch`.

3. Install dependencies and start the dev server:

   ```bash
   pnpm install
   pnpm dev
   ```

   `pnpm dev` starts the Express 5 API server (nodemon + ts-node, watching
   `server/` and `seerr-api.yml`), which also serves the Next.js UI, on
   [http://localhost:5055](http://localhost:5055). Alternatively, use Docker:
   `docker compose up -d` builds and runs the app via `Dockerfile.local`;
   `docker compose -f compose.postgres.yaml up -d` runs it against a
   PostgreSQL 18 container instead of SQLite.

4. Create your patch and test your changes. Follow the
   [code](#contributing-code) and [UI text](#ui-text-style) guidelines
   below.

5. Keep your branch up to date — your work will not be merged unless it is
   rebased off the latest `main`:

   ```bash
   git fetch origin
   git rebase origin/main
   ```

### Running the checks

CI runs these on every pull request; run them locally before pushing:

```bash
pnpm lint           # ESLint over server/ and src/
pnpm format:check   # Prettier
pnpm typecheck      # tsc for server and client
pnpm build          # production build (Next.js + server)
pnpm test           # unit tests (server/test)
```

End-to-end tests use [Cypress](https://www.cypress.io/): `pnpm cypress:open`
for the interactive runner, `pnpm cypress:build` (production build + prepared
test database) to run them headless. CI runs the Cypress suite on pull
requests that touch `src/`, `server/`, `config/`, `cypress/`, or the
dependency and config files that affect them.

### Contributing code

- If you are taking on an existing issue, please comment on it so nobody
  duplicates your work.
- Pull request titles **must** follow
  [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/) —
  the PR Validation workflow checks them automatically, and the generated
  changelog depends on it.
- Please make meaningful commits, or squash them prior to opening a pull
  request. Do not squash commits once people have begun reviewing your
  changes.
- Your code **must** be formatted correctly, or CI will fail. We use
  Prettier; `pnpm install` sets up Git hooks (`.husky/`) that run lint-staged
  on commit and commitlint on commit messages. It is recommended to install
  the Prettier extension and format on save.
- Only open pull requests against `main`.
- If you have questions or need help, reach out via
  [Discussions](https://github.com/brandenk514/Mediarr/discussions).

### UI text style

When adding new UI text, please try to adhere to the following guidelines:

1. Be concise and clear, and use as few words as possible to make your point.
2. Use the Oxford comma where appropriate.
3. Use the appropriate Unicode characters for ellipses, arrows, and other
   special characters/symbols.
4. Capitalize proper nouns, such as Plex, Jellyfin, Emby, Telegram, Slack,
   Pushover, etc. Be sure to also use the official capitalization for any
   abbreviations; e.g., IMDb has a lowercase 'b', whereas TMDB and TheTVDB
   have a capital 'B'.
5. Title case headings, button text, and form labels. Note that verbs such as
   "is" should be capitalized, whereas prepositions like "from" should be
   lowercase (unless as the first or last word of the string, in which case
   they are also capitalized).
6. Capitalize the first word in validation error messages, dropdowns, and
   form "tips." These strings should not end in punctuation.
7. Ensure that toast notification strings are complete sentences ending in
   punctuation.
8. If an additional description or "tip" is required for a form field, it
   should be styled using the global CSS class `label-tip`.
9. In full sentences, abbreviations like "info" or "auto" should not be used
   in place of full words, unless referencing the name/label of a specific
   setting or option which has an abbreviation in its name.
10. Do your best to check for spelling errors and grammatical mistakes.
11. Do not misspell "Seerr" — the inherited UI still uses the upstream name
    until the rebrand work (#15) lands.

### Translations

User-facing strings are extracted from the source with `pnpm i18n:extract`
(the pull request checklist reminds you to run it, and CI checks the i18n
state on pull requests). Upstream Seerr localizes through
[Weblate](https://translate.seerr.dev/projects/seerr/seerr-frontend/); how
Mediarr handles localization beyond the inherited strings is an open question
for the rebrand work (#15).

### Database migrations

The codebase still carries **two migration lineages** —
`server/migration/sqlite` and `server/migration/postgres` — switched by
`DB_TYPE`. Dropping SQLite and consolidating onto a single PostgreSQL lineage
is planned work (#2, #3); until then, schema changes need **both**
migrations.

1. Bring up a PostgreSQL container (the compose file uses the inherited
   default credentials `seerr`/`seerr` and database `seerr`):

   ```bash
   docker compose -f compose.postgres.yaml up -d postgres
   ```

2. Initialize both schemas so `migration:generate` can diff against them:

   ```bash
   pnpm build
   pnpm migration:run    # SQLite lineage (default)
   DB_TYPE=postgres DB_HOST=127.0.0.1 DB_USER=seerr DB_PASS=*** pnpm migration:run    # PostgreSQL lineage
   ```

3. On your feature branch, generate a paired migration in each lineage:

   ```bash
   pnpm migration:generate server/migration/sqlite/YourMigrationName
   DB_TYPE=postgres DB_HOST=127.0.0.1 DB_USER=seerr DB_PASS=*** pnpm migration:generate server/migration/postgres/YourMigrationName
   ```

   Once #2 and #3 land, the SQLite lineage goes away and this becomes a
   single PostgreSQL flow.

### Helm chart

`charts/` carries the Helm chart inherited from Seerr. CI lints it
(`.github/workflows/lint-helm-charts.yml`) and packages/publishes it to GHCR
(`.github/workflows/helm.yml`). A chart for the multi-container Mediarr stack
is planned work (#29).

## Opening a pull request

1. Branch off `main` (`feat/…`, `fix/…`, `docs/…`, …).
2. Fill in the
   [pull request template](.github/PULL_REQUEST_TEMPLATE.md) honestly —
   especially the **AI Disclosure** and **How Has This Been Tested?**
   sections — and link the issue your pull request addresses.
3. CI must be green: PR title validation, lint, `format:check`, typecheck,
   production build, unit tests, the i18n check, and Cypress on path-gated
   changes.
4. Expect review of the *why*, not just the diff. Call out breaking changes
   to the API, configuration, database schema, or Docker image explicitly.

Reviewers will look for:

- a test that proves the fix, or coverage of the new behavior
- no secrets, no `.env` files, no local config in the diff
- migrations on **both** lineages while the dual SQLite/PostgreSQL setup
  lasts
- user-visible behavior changes documented where users will see them
  (README, `docs/`)

## Where things live

| What                             | Where                                                                      |
| -------------------------------- | -------------------------------------------------------------------------- |
| Frontend (Next.js, pages router) | `src/`                                                                     |
| Backend (Express 5, TypeORM)     | `server/`                                                                  |
| OpenAPI spec                     | `seerr-api.yml`                                                            |
| User documentation site          | `docs/`                                                                    |
| End-to-end tests (Cypress)       | `cypress/`                                                                 |
| Helm chart (inherited from Seerr) | `charts/`                                                                |
| CI & release workflows           | `.github/workflows/`                                                       |
| Release process                  | [RELEASE.md](RELEASE.md)                                                   |
| Security policy                  | [SECURITY.md](SECURITY.md)                                                 |
| Code of conduct                  | [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)                                   |
| Roadmap, milestones & issues     | [GitHub project board](https://github.com/users/brandenk514/projects/8)   |

## License

Mediarr is licensed under the **GNU General Public License version 3** (see
[LICENSE](LICENSE)). It is a fork of [Seerr](https://github.com/seerr-team/seerr),
which is MIT-licensed; the upstream copyright and permission notice are
preserved in [NOTICE](NOTICE), and the MIT-licensed upstream portions remain
under those terms. By contributing, you agree that your contributions are
licensed under the same terms as the project.

## Attribution

This contribution guide is adapted from the
[Seerr contributing guide](https://github.com/seerr-team/seerr/blob/develop/CONTRIBUTING.md),
which was inspired by the [Next.js](https://github.com/vercel/next.js),
[Radarr](https://github.com/Radarr/Radarr), and
[Ghostty](https://github.com/ghostty-org/ghostty) contribution guides. Our AI
policy draws from [Jellyfin's LLM
policies](https://jellyfin.org/docs/general/contributing/llm-policies/).