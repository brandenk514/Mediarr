#!/usr/bin/env bash
#
# Checks that the programs in a built server image do what the server needs
# (#605): the ffprobe in it is another version than the one the tests use.
# Usage: scripts/check-server-image.sh <image>
set -euo pipefail

image="$1"
docker image inspect --format 'Image size: {{.Size}} bytes' "$image"

docker run --rm -i "$image" bash -euo pipefail <<'EOF'
ffmpeg -hide_banner -version | head -n 1
echo "Licence: $(ffmpeg -hide_banner -L | tr '\n' ' ' | cut -c 1-200)"
if ffmpeg -hide_banner -buildconf | grep -q -- '--enable-nonfree'; then
  echo 'This build of ffmpeg may not be distributed'
  exit 1
fi
# For converting video on an NVIDIA GPU (#610).
ffmpeg -hide_banner -encoders | grep nvenc
pg_dump --version | grep ' 18\.'
pg_restore --version | grep ' 18\.'

# For a Postgres that is reached over TLS.
test -s /etc/ssl/certs/ca-certificates.crt

cd /tmp
# This script is ffmpeg's standard input as well, so it must not read that.
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=d=1:s=320x240 -f lavfi -i sine=d=1 \
  -c:v libx264 -c:a aac -metadata:s:a language=eng video.mkv
ffmpeg -nostdin -loglevel error -f lavfi -i sine=d=1 -metadata title=Song -metadata track=3/12 song.flac
printf '#EXTM3U\n#EXTINF:1,\nfile:///tmp/video.mkv\n#EXT-X-ENDLIST\n' > hls.mkv
printf "ffconcat version 1.0\nfile 'video.mkv'\n" > concat.mkv
head -c 4096 /dev/urandom > damaged.mkv

cat > check.mjs <<'JS'
import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import { createProbe } from '/app/apps/server/dist/library-details/ffprobe.js';

async function read(name) {
  const file = await open(name);
  try {
    return await createProbe()(file.fd, { background: false });
  } finally {
    await file.close();
  }
}
const { details: video } = await read('video.mkv');
assert.equal(video.container, 'matroska');
assert.equal(video.video.codec, 'h264');
assert.equal(video.video.width, 320);
assert.equal(video.audio[0].language, 'eng');
const { details: song } = await read('song.flac');
assert.equal(song.tags.title, 'Song');
assert.equal(song.tags.trackTotal, 12);
for (const name of ['hls.mkv', 'concat.mkv', 'damaged.mkv']) {
  assert.deepEqual(await read(name), { error: 'not_recognized' }, name);
}
console.log('Media files are read, and playlists are refused');
JS
node check.mjs
EOF
