/**
 * Subtitles as Blu-rays have them (PGS), which ffmpeg cannot make: a white box
 * on a screen of 1920 by 1080, for each pair of seconds.
 */
export function pgsSubtitles(
  times: [from: number, to: number][],
  box: { x: number; y: number; width: number; height: number },
): Buffer {
  const { x, y, width, height } = box;
  const u8 = (...values: number[]) => Buffer.from(values);
  const u16 = (...values: number[]) =>
    Buffer.concat(values.map((value) => u8(value >> 8, value & 255)));
  const u32 = (value: number) => u16(value >>> 16, value & 65_535);
  const segment = (type: number, at: number, ...parts: Buffer[]) => {
    const body = Buffer.concat(parts);
    return Buffer.concat([Buffer.from('PG'), u32(at * 90_000), u32(0), u8(type), u16(body.length), body]);
  };
  const screen = (number: number, state: number, objects: number) =>
    Buffer.concat([u16(1920, 1080), u8(16), u16(number), u8(state, 0, 0, objects)]);
  const window = Buffer.concat([u8(1, 0), u16(x, y, width, height)]);
  const line = u8(0, 0xc0 | (width >> 8), width & 255, 1, 0, 0);
  const pixels = Buffer.concat(Array.from({ length: height }, () => line));
  return Buffer.concat(
    times.flatMap(([from, to], index) => [
      segment(0x16, from, screen(index * 2, 0x80, 1), u16(0), u8(0, 0), u16(x, y)),
      segment(0x17, from, window),
      segment(0x14, from, u8(0, 0, 1, 235, 128, 128, 255)),
      segment(0x15, from, u16(0), u8(0, 0xc0), u32(pixels.length + 4).subarray(1), u16(width, height), pixels),
      segment(0x80, from),
      segment(0x16, to, screen(index * 2 + 1, 0, 0)),
      segment(0x17, to, window),
      segment(0x80, to),
    ]),
  );
}
