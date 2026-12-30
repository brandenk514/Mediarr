import { describe, expect, it } from 'vitest';
import { decodeSubtitles, parseSubtitles } from './subtitle-text.js';

const cue = (startMs: number, endMs: number, text: string) => ({ startMs, endMs, text });

describe('parseSubtitles', () => {
  it('reads SRT, without what it says about looks', () => {
    const srt = [
      ...['1', '00:00:01,000 --> 00:00:02,500 X1:40 X2:600', '<i>Hello</i>, <font color="red">you</font>', '- Yes'],
      ...['', '2', '01:00:03,5 --> 01:00:04,000', '{\\an8}5 < 6 & 7 > 6', ''],
      // Without the empty line in between.
      ...['3', '01:00:05,000 --> 01:00:06,000', 'One', '4', '01:00:07,000 --> 01:00:08,000', 'Two'],
    ].join('\r\n');
    expect(parseSubtitles(srt, 'srt')).toEqual([
      cue(1_000, 2_500, 'Hello, you\n- Yes'),
      cue(3_603_500, 3_604_000, '5 < 6 & 7 > 6'),
      cue(3_605_000, 3_606_000, 'One'),
      cue(3_607_000, 3_608_000, 'Two'),
    ]);
  });

  it('reads WebVTT', () => {
    const vtt = [
      ...['WEBVTT', '', 'STYLE', '::cue { color: red }', '', 'NOTE a note', ''],
      ...['name', '00:01.000 --> 00:02.000 line:0 align:start'],
      '<v.loud Anna>Tom &amp; <00:01.500><c>Jerry</c> &lt;b&gt;&nbsp;&copy;</v>',
    ].join('\n');
    expect(parseSubtitles(vtt, 'vtt')).toEqual([cue(1_000, 2_000, 'Tom & Jerry <b> &copy;')]);
  });

  it('reads ASS in any order of columns, without shapes and repeated layers', () => {
    const ass = [
      ...['[Script Info]', 'Dialogue: not here', '[Events]', 'Format: Start, End, Style, Text'],
      'Dialogue: 0:00:01.00,0:00:02.00,Main,{\\pos(1,2)\\b1}Well,{\\b0} yes\\Nand\\hno',
      'Dialogue: 0:00:01.00,0:00:02.00,Shadow,Well, yes\\Nand no',
      'Dialogue: 0:00:03.00,0:00:04.00,Sign,{\\p1}m 0 0 l 100 0{\\p0}Shop',
      'Dialogue: 0:00:03.00,0:00:04.00,Sign,{\\p4}m 0 0 l 100 0',
      // Moves: a line for each picture.
      'Dialogue: 0:00:05.00,0:00:05.04,Sign,{\\pos(1,1)}Bus',
      'Dialogue: 0:00:05.04,0:00:05.08,Sign,{\\pos(2,1)}Bus',
      'Comment: 0:00:06.00,0:00:07.00,Main,Hidden',
    ].join('\n');
    expect(parseSubtitles(ass, 'ass')).toEqual([
      cue(1_000, 2_000, 'Well, yes\nand no'),
      cue(3_000, 4_000, 'Shop'),
      cue(5_000, 5_080, 'Bus'),
    ]);
  });

  it('keeps braces that were text before ffmpeg made ASS of it', () => {
    const ass = [
      '[Events]',
      'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8}{sighs} {\\i1}hello{\\i0}',
      'Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,\\{thunder\\}',
    ].join('\n');
    expect(parseSubtitles(ass, 'converted')).toEqual([
      cue(1_000, 2_000, '{sighs} hello'),
      cue(3_000, 4_000, '{thunder}'),
    ]);
    // In ASS itself, they are notes that nobody is to see.
    expect(parseSubtitles(ass, 'ass')[0]).toEqual(cue(1_000, 2_000, 'hello'));
  });

  it('sorts, and drops what is empty or ends before it begins', () => {
    const block = (from: string, to: string, text: string) => `${from} --> ${to}\n${text}\n\n`;
    const srt =
      block('00:00:09,000', '00:00:10,000', 'Late') +
      block('00:00:01,000', '00:00:02,000', '<i></i>') +
      block('00:00:03,000', '00:00:02,000', 'Backwards') +
      block('00:00:01,000', '00:00:02,000', 'Early') +
      'garbage --> more';
    expect(parseSubtitles(srt, 'srt')).toEqual([
      cue(1_000, 2_000, 'Early'),
      cue(9_000, 10_000, 'Late'),
    ]);
  });

  it.each(['srt', 'vtt', 'ass', 'converted'] as const)('is quick with a hostile %s file', (format) => {
    const parts = ['<i ', '{\\', '-->', '&a', '{\\p1'];
    const hostile = parts.map((part) => part.repeat(200_000)).join('\n');
    const head = format === 'ass' || format === 'converted' ? '[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,,,,,,,' : '00:01.000 --> 00:02.000\n';
    const startedAt = performance.now();
    parseSubtitles(head + hostile, format);
    parseSubtitles(head + parts.join('').repeat(200_000), format);
    expect(performance.now() - startedAt).toBeLessThan(3_000);
  });
});

describe('decodeSubtitles', () => {
  it.each([
    ['UTF-8', Buffer.from('é я'), null, 'é я'],
    ['UTF-8 with a mark', Buffer.from('\ufeffé'), null, 'é'],
    ['UTF-16', Buffer.from('\ufeffé я', 'utf16le'), null, 'é я'],
    ['UTF-16, the other way round', Buffer.from('\ufeffé', 'utf16le').swap16(), null, 'é'],
    ['an old Western file', Buffer.from([0xe9, 0x20, 0x80]), 'fr', 'é €'],
    ['an old Russian file', Buffer.from([0xff, 0xe0]), 'ru', 'яа'],
  ])('reads %s', (_name, content, language, text) => {
    expect(decodeSubtitles(content, language)).toBe(text);
  });
});
