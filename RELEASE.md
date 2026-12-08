# Releases: what "stable" actually promises

Mediarr is pre-1.0: until a 1.0 ships, every release can change anything. This
document is the standard the project is moving to, so that "stable" means
something before anyone depends on it.

Semantic versioning (semver) is `MAJOR.MINOR.PATCH`:

- **PATCH** (`1.0.0` → `1.0.1`): bug fixes only. Always safe to take.
- **MINOR** (`1.0.1` → `1.1.0`): new features, nothing existing breaks.
- **MAJOR** (`1.1.0` → `2.0.0`): something breaks, and you need to read the
  notes before upgrading.
