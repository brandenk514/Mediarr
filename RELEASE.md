# Releases: what "stable" actually promises

Mediarr is pre-1.0: until a 1.0 ships, every release can change anything. This
document is the standard the project is moving to, so that "stable" means
something before anyone depends on it.

Semantic versioning (semver) is `MAJOR.MINOR.PATCH`:

- **PATCH** (`1.0.0` → `1.0.1`): bug fixes only. Always safe to take.
- **MINOR** (`1.0.1` → `1.1.0`): new features, nothing existing breaks.
- **MAJOR** (`1.1.0` → `2.0.0`): something breaks, and you need to read the
  notes before upgrading.

The number is a promise to the people running the software. Which means before
calling anything 1.0, the project has to decide what it promises not to break:
its config and environment variables, its database upgrade path, its API. Write
that list down.

## Practical things worth doing before our own 1.0

- **Tag every release and write notes a human can follow:** what changed, and
  whether you need to do anything.
- **Mark betas as pre-releases** so nobody lands on one by accident.
- **Stop doing all work on main.** Build on a branch, merge when it's ready,
  and let main always be something you'd be comfortable having people run.
- **Test the upgrade, not just the install.** A fresh install working tells you
  nothing about what happens to someone's existing data.
- **Publish something people can verify.** Images built by CI for both amd64
  and arm64, cryptographically signed, and shipped with a software bill of
  materials. If you're asking people to run your container on their network,
  they should be able to confirm it actually came from this repo.