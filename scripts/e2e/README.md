# End-to-end test

`library-scan-e2e.mjs` shows that a folder of files becomes a library, on the real
Docker Compose stack and through the public API. It makes the files itself, in
throwaway folders, with passwords of its own.

It checks that:

1. media folders for movies, TV and music are scanned as soon as they are added,
2. every file gets its title, from the names or from the tags,
3. another scan adds a new movie and changes no other,
4. a renamed file stays with its title, and a deleted one is missing.

## Running it

It needs Docker, `ffmpeg` and Node. The first run builds both images, which takes
several minutes.

```bash
npm run verify:library-scan

# Leave the stack and the files in place afterwards:
npm run verify:library-scan -- --keep
(cd / && docker compose -p mediarr-e2e down -v)
```

The stack is a Compose project of its own (`mediarr-e2e`), so it does not touch a
Mediarr that runs on this machine. They can't share a port: set `MEDIARR_PORT` when
8080 is taken.

Without Docker it can use a server that is already running here, with an empty
library. The files are then made in a new folder inside the one after `--data`:

```bash
ADMIN_USERNAME=admin ADMIN_PASSWORD=… npm run verify:library-scan -- \
  --server http://localhost:3000 --data /tmp
```
