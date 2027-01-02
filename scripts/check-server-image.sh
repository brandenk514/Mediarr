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
# The same for AMD and Intel chips (#627), on PCs only.
if [ "$(dpkg --print-architecture)" = amd64 ]; then
  ffmpeg -hide_banner -encoders | grep h264_vaapi
  ffmpeg -hide_banner -encoders | grep h264_qsv
  ls /usr/lib/x86_64-linux-gnu/dri/iHD_drv_video.so /usr/lib/x86_64-linux-gnu/dri/radeonsi_drv_video.so \
    /usr/lib/x86_64-linux-gnu/libmfx-gen.so.1.2
fi
pg_dump --version | grep ' 18\.'
pg_restore --version | grep ' 18\.'

# For a Postgres that is reached over TLS.
test -s /etc/ssl/certs/ca-certificates.crt

cd /tmp
# This script is ffmpeg's standard input as well, so it must not read that.
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=d=1:s=320x240 -f lavfi -i sine=d=1 \
  -c:v libx264 -c:a aac -metadata:s:a language=eng video.mkv
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=d=3:s=1280x720 -f lavfi -i sine=d=3 \
  -vf format=yuv420p10le,setparams=color_primaries=bt2020:color_trc=smpte2084:colorspace=bt2020nc \
  -c:v libx265 -x265-params log-level=none -c:a eac3 hdr.mkv
ffmpeg -nostdin -loglevel error -f lavfi -i sine=d=1 -metadata title=Song -metadata track=3/12 song.flac
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=s=900x900 -frames:v 1 cover.png
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=s=900x900 -frames:v 1 -c:v libwebp cover.webp
ffmpeg -nostdin -loglevel error -f lavfi -i sine=d=1 -i cover.png -map 0 -map 1 -c:v copy \
  -disposition:v attached_pic covered.mp3
printf '1\n00:00:02,000 --> 00:00:04,000\nHello\n\n2\n00:04:50,000 --> 00:04:52,000\nBye\n' > text.srt
ffmpeg -nostdin -loglevel error -f lavfi -i testsrc=d=300:s=160x120:r=5 -i text.srt \
  -c:v libx264 -preset ultrafast -g 25 -c:s srt subtitles.mkv
printf '#EXTM3U\n#EXTINF:1,\nfile:///tmp/video.mkv\n#EXT-X-ENDLIST\n' > hls.mkv
printf "ffconcat version 1.0\nfile 'video.mkv'\n" > concat.mkv
head -c 4096 /dev/urandom > damaged.mkv

cat > check.mjs <<'JS'
import assert from 'node:assert/strict';
import { mkdtemp, open, readFile, stat, writeFile } from 'node:fs/promises';
import { createArtworkCache } from '/app/apps/server/dist/artwork/cache.js';
import { fromMusicFile, fromPictureFile } from '/app/apps/server/dist/artwork/pictures.js';
import { createProbe } from '/app/apps/server/dist/library-details/ffprobe.js';
import { createConversions } from '/app/apps/server/dist/playback/conversions.js';
import { createSubtitleReader } from '/app/apps/server/dist/playback/subtitles.js';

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

// Converting while someone watches (#609): with the filters for HDR colors, and
// the sound that browsers do not know.
const { details: hdr } = await read('hdr.mkv');
assert.equal(hdr.video.hdr, 'hdr10');
const folder = await mkdtemp('/tmp/conversion-');
const { size, mtime: modifiedAt } = await stat('hdr.mkv');
const conversions = createConversions({
  folder,
  access: {
    open: async () => {
      const handle = await open('hdr.mkv');
      return { handle, size, modifiedAt, close: () => handle.close() };
    },
  },
  settings: { get: async () => ({ maxVideos: 1, maxDiskGb: 1, hardware: 'none' }) },
  logger: { warn: console.error },
});
const conversion = await conversions.start({
  path: 'hdr.mkv',
  size,
  modifiedAt,
  durationMs: hdr.durationMs,
  positionMs: 0,
  plan: {
    picture: { track: hdr.video, height: 480, subtitles: null },
    sound: { track: hdr.audio[0], convert: true },
  },
});
const playlist = await conversion.playlist(new AbortController().signal);
assert.match(playlist, /^0\.m4s$/m);
const parts = [];
for (const name of ['init.mp4', '0.m4s']) {
  const part = await conversion.open(name);
  const content = Buffer.alloc(part.size);
  await part.read(content, 0);
  await part.close();
  parts.push(content);
}
await writeFile('converted.mp4', Buffer.concat(parts));
const { details: converted } = await read('converted.mp4');
assert.equal(converted.video.codec, 'h264');
assert.equal(converted.video.hdr, null);
assert.equal(converted.audio[0].codec, 'aac');
conversions.stopAll();
console.log('Video is converted, HDR as well');

// The text of subtitles (#611), without reading on to those minutes later.
const film = await stat('subtitles.mkv');
const reader = createSubtitleReader({
  access: {
    open: async (path) => {
      const handle = await open(path);
      return { handle, size: film.size, modifiedAt: film.mtime, close: () => handle.close() };
    },
  },
});
const found = await reader.cues(
  { path: 'subtitles.mkv', size: film.size, modifiedAt: film.mtime },
  { kind: 'track', index: 1, isAss: false, videoIndex: 0, durationMs: 300_000 },
  0,
  new AbortController().signal,
);
assert.deepEqual(found, {
  cues: [{ startMs: 2_000, endMs: 4_000, text: 'Hello' }],
  untilMs: 90_000,
});
console.log('Subtitles are read a piece at a time');

// Covers (#644), in the folder that compose mounts a volume on.
const covers = createArtworkCache(process.env.ARTWORK_DIR ?? '/var/lib/mediarr/artwork');
await covers.prepare();
const never = new AbortController().signal;
for (const [name, draw] of [
  ['cover.png', fromPictureFile],
  ['cover.webp', fromPictureFile],
  ['covered.mp3', fromMusicFile],
]) {
  const drawn = await covers.asFile(await readFile(name), (file) => draw(file, 'cover', never));
  assert.equal(drawn?.get(600)?.toString('latin1', 0, 2), '\xff\xd8', name);
}
console.log('Covers are made, and kept');
JS
node check.mjs
EOF
