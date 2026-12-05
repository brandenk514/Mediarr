# Releasing Mediarr

A tag on `main` produces a **signed, scanned, promoted** container image and
a GitHub release whose notes are generated from the milestone's closed
issues.

## Pipeline

```
git tag vX.Y.Z && git push origin vX.Y.Z
  └─ CI (ci.yml, on: push tags v*)
       ├─ Lint, vet, test            (unit + integration + e2e + govulncheck)
       ├─ Build + scan image
       │    ├─ multi-arch build      linux/amd64 + linux/arm64 (buildx)
       │    ├─ Trivy scan            exit 1 on CRITICAL/HIGH (unfixed ignored)
       │    ├─ SBOM (trivy SPDX)     artifact: mediarr-sbom
       │    ├─ cosign sign           release key (docs/cosign.pub)
       │    ├─ cosign verify         --key docs/cosign.pub
       │    └─ push                  ghcr.io/brandenk514/mediarr:vX.Y.Z
       ├─ (tag only) Promote         :latest ← vX.Y.Z (buildx imagetools, no rebuild)
       └─ (tag only) Generate release notes → GitHub release (--latest)
```

Pushes to `main` (no tag) run the same build/scan/sign pipeline and publish
the test image `ghcr.io/brandenk514/mediarr:sha-<short>`, then the Docker
smoke test (real Postgres + Redis via `deploy/compose.dev.yml`).

## Image tags

| Tag | When | Purpose |
|---|---|---|
| `sha-<short>` | every push to `main` | rolling test image, used by the smoke test |
| `vX.Y.Z` | tag push | the release image (multi-arch, signed) |
| `latest` | tag push (promoted) | always the newest **tagged** release |

## Verifying a release

Images are signed with the repo's release key (public key committed at
`docs/cosign.pub`). Consumers verify with that public key:

```sh
cosign verify \
  --key docs/cosign.pub \
  ghcr.io/brandenk514/mediarr:vX.Y.Z
```

Signatures are also uploaded to the public Sigstore transparency log
(`--tlog-upload=true`), so `sigstore verify` works for consumers who trust
the log instead of the key.

The SBOM for a run is the `mediarr-sbom` artifact of that Actions run.

### Browser verification (UI)

Since v0.3.0 the image ships the built UI, served same-origin on `:8080`
(#86 decision A, shipped in #87/#88). Release acceptance includes a
real-browser pass against the published image: **sign in → dashboard → one
per-kind page** (`/movies`, `/tv`, `/music`, `/books`).

Prerequisites: Docker (compose not required — this is the documented minimal
run), a browser, and `cosign` (for the verify step above). Credentials use
overridable placeholders in the `E2E_USER`/`E2E_PASSWORD` pattern
(`ui/e2e/login.ts`) — pick your own username (3–32 chars of
`[A-Za-z0-9_-]`) and password (≥ 10 chars); never paste the minted token
anywhere:

```sh
export E2E_USER="<username>"
export E2E_PASSWORD="<password, at least 10 chars>"
```

1. **Pull and verify the image** (the cosign step above):

   ```sh
   docker pull ghcr.io/brandenk514/mediarr:vX.Y.Z
   cosign verify --key docs/cosign.pub ghcr.io/brandenk514/mediarr:vX.Y.Z
   ```

2. **Run the minimal stack** — throwaway Postgres + Redis + the published
   image on one network, with the same constraints as the compose deployment
   (read-only rootfs, `/tmp` tmpfs, the two declared media volumes):

   ```sh
   docker network create mediarr-verify
   docker run -d --name mediarr-verify-pg --network mediarr-verify \
     -e POSTGRES_USER=mediarr -e POSTGRES_PASSWORD=mediarr -e POSTGRES_DB=mediarr \
     postgres:16-alpine
   docker run -d --name mediarr-verify-redis --network mediarr-verify \
     redis:7-alpine
   ```

   (The `mediarr`/`mediarr` Postgres pair is the documented dev default in
   `deploy/compose.dev.yml` — it is not a secret; the throwaway stack is
   destroyed in step 6.)

   The minimal run has no compose-style health gate, so wait for Postgres
   before starting the app (its migration pass is fatal on a refused
   connection — otherwise the app can exit before Postgres finishes
   initializing):

   ```sh
   until docker run --rm --network mediarr-verify postgres:16-alpine \
     pg_isready -h mediarr-verify-pg -U mediarr; do sleep 1; done
   ```

   Then start the app container:

   ```sh
   docker run -d --name mediarr-verify --network mediarr-verify \
     -p 8080:8080 \
     --read-only --tmpfs /tmp:rw,noexec,nosuid \
     -v mediarr-verify-downloads:/downloads \
     -v mediarr-verify-media:/media \
     -e MEDIARR_ENCRYPTION_KEY="$(openssl rand -hex 32)" \
     -e 'MEDIARR_POSTGRES_DSN=postgres://mediarr:mediarr@mediarr-verify-pg:5432/mediarr?sslmode=disable' \
     -e MEDIARR_REDIS_URL=redis://mediarr-verify-redis:6379 \
     -e MEDIARR_DOWNLOADS_DIR=/downloads -e MEDIARR_MEDIA_ROOT=/media/movies \
     ghcr.io/brandenk514/mediarr:vX.Y.Z
   ```

3. **Wait for readiness**:

   ```sh
   for i in $(seq 1 60); do
     curl -fsS http://localhost:8080/readyz && break
     sleep 2
   done
   ```

   Expected: a readiness JSON report containing `"status": "ok"` (Postgres +
   Redis ping OK).

4. **Seed the first-boot admin** (the README first-boot pattern; on an empty
   `users` table this first `POST /api/v1/auth/login` mints the admin):

   ```sh
   curl -fsS -X POST http://localhost:8080/api/v1/auth/login \
     -H 'Content-Type: application/json' \
     -d "{\"username\":\"${E2E_USER}\",\"password\":\"${E2E_PASSWORD}\"}"
   ```

   Expected: `200` with a JSON body containing `token` (an opaque
   `ma_`-prefixed secret — shown once, never stored or pasted), `user`,
   `role`, and `token_prefix`.

5. **The browser pass** — open **http://localhost:8080** in a real browser:

   - `GET /` renders the login page (the SPA is served same-origin — 200,
     not a 404);
   - sign in with `E2E_USER` / `E2E_PASSWORD` → the unified **Discover**
     page (the v0.4.0 default landing) renders, not an error card;
   - visit the **dashboard** (live counts and queue cards, not an error
     card);
   - visit one page per kind — `/movies`, `/tv`, `/music`, `/books` — each
     renders its real header without unhandled JavaScript errors.

   Automated equivalent (headless Chromium, the same checks — the spec the
   `ui-e2e` CI job runs against the PR-local image):

   ```sh
   cd ui
   npm ci
   npx playwright install chromium   # once per machine
   E2E_BASE_URL=http://localhost:8080 E2E_USER="$E2E_USER" E2E_PASSWORD="$E2E_PASSWORD" \
     npx playwright test e2e/container-ui.spec.ts
   ```

   Expected: `5 passed` (sign-in + dashboard, one per-kind page).

   Machine-checkable surface probes (the script the CI `smoke` job runs):

   ```sh
   BASE_URL=http://localhost:8080 scripts/ui-smoke.sh
   ```

   Expected: `ok:` lines for `GET /`, `GET /movies`, the hashed asset(s),
   `GET /api/v1/auth/me → 401`, and `GET /api/v1/events → 401`, ending in
   `=== ui-smoke: all probes passed ===`.

6. **Teardown** (zero residue):

   ```sh
   docker rm -f mediarr-verify mediarr-verify-pg mediarr-verify-redis
   docker volume rm mediarr-verify-downloads mediarr-verify-media
   docker network remove mediarr-verify
   ```

The existing kind/Helm steps below and the cosign verification are unchanged
and still part of acceptance.

## Dry run

The workflow has a `workflow_dispatch` trigger with a `dry_run` boolean
(default `true`). A dry run does the **full build, Trivy scan, SBOM and
release-notes generation** but publishes nothing (no ghcr push, no signing,
no `:latest`, no GitHub release) — safe to point at any ref:

```sh
gh workflow run ci.yml --field dry_run=true
gh run watch <run-id>
```

The generated notes are the "Show generated notes" step output (and the
release-notes job is skipped entirely, so no release is created).

## Real run

```sh
# from a clean checkout of main
git fetch origin --tags
git tag v0.1.0
git push origin v0.1.0
```

Requires: the `GITHUB_TOKEN` package permission (automatic for public
repos), and — only if you scan/pull Docker Hub images anonymously at scale —
the `DOCKERHUB_USERNAME` / `DOCKERHUB_TOKEN` repo secrets (optional; CI
pulls anonymously otherwise).

## Signing key

Keyless (Fulcio/OIDC) signing requires account-level OpenID Connect, which
this GitHub account does not have — GitHub silently drops the `id-token:
write` request and cosign falls back to an interactive device flow that
times out in CI. So the pipeline signs with a **long-lived release keypair**:

| Where | What |
|---|---|
| `docs/cosign.pub` | public key (committed; used by `cosign verify`) |
| secret `COSIGN_KEY` | private key, `base64` of the `cosign generate-key-pair` output |
| secret `COSIGN_PASSWORD` | passphrase that encrypts the private key |

**Rotate the key:** `cosign generate-key-pair` (new keypair), commit the new
`docs/cosign.pub`, then `gh secret set COSIGN_KEY -b "$(base64 -w0 <newkey>)"`
and `gh secret set COSIGN_PASSWORD`. Release after the new key lands; old
signatures stay verifiable with the old public key. If the account ever
enables OIDC, swap the sign/verify steps back to keyless (the `id-token:
write` permission is already in place).

## Release notes

`scripts/release-notes.sh <tag>` (run by the `release-notes` job) collects
every `#<issue>` referenced by commit subjects in the range since the
previous tag (or all history for the first release) and renders:

```
# vX.Y.Z
_range label · date · commit_
## Closed issues          ← one line per issue, number-ordered, with state
## Commits                ← full `git log --oneline` of the range
```

Heuristic: issues are "the milestone's closed issues" because every
milestone PR merges with a `(#NN)` subject reference. An issue that is not
closed yet is flagged inline (`_(still open — verify before closing the
milestone)_`) so a notes pass can catch it.

## Versioning

Semver (`MAJOR.MINOR.PATCH`), tag = version with `v` prefix. Minor bump per
milestone; patch for fixes between milestones.

## v0.5.0 (planned — notes skeleton)

**Seerr-style UI & UX parity (epic #146).** In-flight milestone; the run-log
row below is filled in by the release process at tag time. The notes
generated at release come from commit subjects (`scripts/release-notes.sh`)
— the list below is the skeleton for that pass, not the generated notes.

- #147 — Seerr theme tokens & palette (v0.5.0 UI foundation)
- #148 — App shell: Seerr sidebar + content header (nav IA restructure)
- #149 — Backend artwork API: poster + backdrop URL fields
- #150 — Per-kind pages as Seerr poster grids (Movies/Series/Music/Books)
- #151 — Discover: cinematic dashboard rows (absorbs Dashboard)
- #152 — Detail pages: cinematic Seerr hero
- #153 — Activity: Seerr Requests-style tabs (Queue/History/Blocklist)
- #154 — Settings + System tab row, Indexers tab, Calendar restyle
- #155 — Login: cinematic Seerr backdrop
- #157 — TV detail metadata enrichment API (overview / genres / scores /
  crew / cast / network / first air)
- #158 — Responsive follow-through: new v0.5.0 surfaces at 375/768
- #156 — v0.5.0 e2e migration + docs

## Run log

| Tag | Date | Dry run | Real run | Result |
|---|---|---|---|---|
| v0.1.0 | 2026-10-16 | [39001054696](https://github.com/brandenk514/Mediarr/actions/runs/39001054696) — success, 4m22s | [39009920760](https://github.com/brandenk514/Mediarr/actions/runs/39009920760) — success, 13m42s | success — multi-arch build, Trivy clean (0 CRITICAL), SBOM, cosign sign + verify (repo release key), `:latest` promoted, [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.1.0) with generated notes. Signing switched from keyless (account has no Actions OIDC) to the repo release key (`docs/cosign.pub`). Two re-tags along the way: key-based signing fix, then notes/load-test hardening (partial `/issues` list call on CI + single-sample p95 flake). |
| v0.1.1 | 2026-10-23 | [39906045175](https://github.com/brandenk514/Mediarr/actions/runs/39906045175) — success, 5m13s | [39906928541](https://github.com/brandenk514/Mediarr/actions/runs/39906928541) — success, 15m46s | success — **M8 shipped**: OpenAPI spec (#76), generated UI types (#77), 70-operation drift guard (#78), CI lockstep + contract doc (#79), typed-client skip decision (#80); plus the Go 1.27.3 security fix (GO-2026-6809) and CI hardening (#74/#83/#84/#85) unshipped since v0.1.0. Multi-arch build, Trivy, SBOM, cosign sign + verify — consumer-side `cosign verify --key docs/cosign.pub` re-run locally against ghcr (claims validated, tlog presence confirmed); `:latest` promoted and verified identical to the v0.1.1 manifest; [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.1.1) with generated notes. First release where the new lockstep gate was live: it caught (and the PR fixed) a stale `types.gen.ts` caused by #78's spec change. |
| v0.2.0 | 2026-11-06 | [42161888254](https://github.com/brandenk514/Mediarr/actions/runs/42161888254) — success, 6m53s | [42162630428](https://github.com/brandenk514/Mediarr/actions/runs/42162630428) — success, 16m26s | success — **five-app drop-in parity + Books metadata module**: Sonarr P1–P7 (#46–#52), Radarr R1–R6 (#53–#58), Lidarr L1–L5 (#60–#64), Prowlarr PR1–PR6 (#65–#71), Readarr B1–B6 (#72–#77), movies grid server-side sort (#70), Books metadata MT1–MT5 (#79–#81). Multi-arch build, Trivy, SBOM, cosign sign + verify; consumer-side `cosign verify --key docs/cosign.pub` re-run locally against ghcr with the pinned cosign v3.1.3 for both `v0.2.0` and `:latest` (claims validated, tlog presence confirmed — the signature lives in the `sha256-<digest>` tag the pinned cosign reads; an unpinned local devel-build cosign reports "no signatures found" on this layout); `:latest` promoted and verified digest-identical to the v0.2.0 manifest list; [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.2.0) with generated notes. All 45 roadmap items `Done`, milestone "v0.2.0 Release" closed, phase branches deleted (local + remote). |
| v0.3.0 | 2026-11-19 | [44437609652](https://github.com/brandenk514/Mediarr/actions/runs/44437609652) — success, 7m20s | [44438868712](https://github.com/brandenk514/Mediarr/actions/runs/44438868712) — success, 15m23s | success — **containerized UI (epic #85)**: #86 host placement (same-origin in the mediarr container), #87 serve the built UI same-origin with SPA fallback, #88 build the UI in the image pipeline for the distroless runtime, #89 one `docker compose up` serves the UI on :8080, #90 browser-grade CI verification (extended image smoke + Playwright), #91 docs + release-acceptance browser step; plus v0.2.0 run log (#82), stop pre-releasing v0.x tags (#83), Go 1.27.4 security fix (#84), otel/trace 1.44.0→1.47.0 bump (#92), LibraryColumn mount-sync flake fix (#98), picomatch audit-gate allowlist (#103), 4 local-suite debt specs fixed (#104). Multi-arch build (linux/amd64 + linux/arm64), Trivy, SBOM, cosign sign + verify; consumer-side `cosign verify --key docs/cosign.pub` re-run locally against ghcr with the pinned cosign v3.1.3 (claims validated, tlog presence confirmed); `:latest` promoted and verified digest-identical to the v0.3.0 manifest list; real-browser pass against the published image: `e2e/container-ui.spec.ts` **5 passed** + `scripts/ui-smoke.sh` all probes passed (throwaway verify stack torn down with zero residue); [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.3.0) with generated notes. Milestone v0.3.0 (#2) closed (7 issues); generated notes sanity-checked — closed-issues list matches the v0.2.0..main range, no "still open" flags. |
| v0.3.1 | 2026-11-23 | [45246922050](https://github.com/brandenk514/Mediarr/actions/runs/45246922050) — success, 7m25s | [45248748218](https://github.com/brandenk514/Mediarr/actions/runs/45248748218) — success, 18m43s | success — **CodeQL path-injection hardening + darwin build fix**: confine import-by-path scan roots to the configured media locations (#107), convert CodeQL suppressions to valid `codeql[go/path-injection]` annotations (#108), model path sanitizers as CodeQL barriers (#111), widen the `Statfs_t.Bsize` cast so `internal/system` compiles on darwin (#94). Multi-arch build (linux/amd64 + linux/arm64), Trivy, SBOM, cosign sign + verify; consumer-side `cosign verify --key docs/cosign.pub` re-run locally against ghcr with the pinned cosign v3.1.3 (claims validated, tlog presence confirmed); `:latest` promoted and verified digest-identical to the v0.3.1 manifest list; real-browser pass against the published image: `e2e/container-ui.spec.ts` **5 passed** + `scripts/ui-smoke.sh` all probes passed (throwaway verify stack torn down with zero residue); [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.3.1) with generated notes. Milestone v0.3.1 (#3) closed (6 items); generated notes sanity-checked — closed-issues list matches the CI preview (#94, #105, #106, #107 + PR refs #109, #110, #112 per the commit-subject heuristic), no "still open" flags. |
| v0.4.0 | 2026-11-26 | [45874709785](https://github.com/brandenk514/Mediarr/actions/runs/45874709785) — success, 8m01s | [45875913923](https://github.com/brandenk514/Mediarr/actions/runs/45875913923) — success, 13m41s | success — **unified Seerr-style UI/UX (epic #114)**: #115 design-system foundation (Tailwind v4, tokens, core primitives), #116 unified app shell (sidebar + global search bar), #117 functional cross-kind global search, #118 unified Discover as the default landing, #119 unified cross-kind Library grid, #120 unified media detail view with add flow, #121 unified Calendar + Activity/Queue views, #122 Settings/System restyle, #123 responsive/mobile pass (+ #141 narrow-screen toolbar follow-up), #124 e2e + docs migration to the unified shell, #126 gorilla→coder/websocket migration (GO-2026-6278), #139/#142 UTC calendar date fix. Multi-arch build (linux/amd64 + linux/arm64), Trivy, SBOM, cosign sign + verify; consumer-side `cosign verify --key docs/cosign.pub` re-run locally against ghcr with the pinned cosign v3.1.3 (claims validated, tlog presence confirmed; signed manifest-list digest `sha256:4d7eb5dd19f73eae91a6fe735d0cedbe3951a96a3a89b9b3dc06f288fc369e88`); `:latest` promoted and verified digest-identical to the v0.4.0 manifest list; real-browser pass against the published image: `e2e/container-ui.spec.ts` **5 passed** + `scripts/ui-smoke.sh` all probes passed (throwaway verify stack torn down with zero residue; verify app on host port 18080 — 8080 was held by the local dev stack); [GitHub release](https://github.com/brandenk514/Mediarr/releases/tag/v0.4.0) with generated notes. Generated notes sanity-checked — 27 closed-issue lines match the v0.3.1→main commit-subject range, no "still open" flags; epic #114 and milestone v0.4.0 closure deferred (post-release housekeeping). |
