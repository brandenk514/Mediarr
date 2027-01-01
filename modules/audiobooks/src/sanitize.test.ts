/**
 * The description sanitizer (#408): what a provider's HTML, a sidecar's
 * publisher markup or a hand-written value becomes before it is written.
 */
import { describe, expect, it } from 'vitest';
import { sanitizeAudiobookDescription } from './sanitize.js';

describe('sanitizeAudiobookDescription (#408)', () => {
  it('leaves plain text alone', () => {
    expect(sanitizeAudiobookDescription('A tale of adventure.')).toBe('A tale of adventure.');
    // A `<` whose `>` never comes is damage, and the text stands — the
    // OPF reader's rule (#405).
    expect(sanitizeAudiobookDescription('C++ & Co <3')).toBe('C++ & Co <3');
    expect(sanitizeAudiobookDescription('')).toBe('');
    expect(sanitizeAudiobookDescription('   ')).toBe('');
  });

  it('takes the tags off and keeps the text between them', () => {
    expect(sanitizeAudiobookDescription('<p>A <b>tale</b> of adventure.</p>')).toBe('A tale of adventure.');
    expect(sanitizeAudiobookDescription('  <p>hi</p>  ')).toBe('hi');
  });

  it('removes script content, not just the script tag', () => {
    expect(sanitizeAudiobookDescription('<script>alert(1)</script>')).toBe('');
    expect(sanitizeAudiobookDescription('<p>Hi</p><script>alert(1)</script>Bye')).toBe('HiBye');
    expect(sanitizeAudiobookDescription('<SCRIPT >alert(1)</SCRIPT>')).toBe('');
    expect(sanitizeAudiobookDescription('<script src="/x.js"></script>Hi')).toBe('Hi');
    // Two scripts, and one inside markup the sanitizer takes off in turns.
    expect(sanitizeAudiobookDescription('<script>a</script><div><script>b</script></div>')).toBe('');
  });

  it('removes event-handler content with the tag that carries it', () => {
    expect(sanitizeAudiobookDescription('<p onclick="evil()">Hi</p>')).toBe('Hi');
    expect(sanitizeAudiobookDescription('<img src=x onerror="evil()">Hi')).toBe('Hi');
  });

  it('removes a script whose closing tag never comes, to the end', () => {
    // The HTML tokenizer keeps script data open to the end, and the rest
    // of the value is inside it.
    expect(sanitizeAudiobookDescription('<script>alert(1) and more text')).toBe('');
    expect(sanitizeAudiobookDescription('Hi <script>alert(1)')).toBe('Hi');
  });

  it('leaves an element of its own name alone', () => {
    expect(sanitizeAudiobookDescription('<scripture>holy text</scripture>')).toBe('holy text');
  });

  it('removes style content', () => {
    expect(sanitizeAudiobookDescription('<style>p { color: red }</style>Hi')).toBe('Hi');
  });

  it('removes comments, content and all', () => {
    expect(sanitizeAudiobookDescription('Hi<!-- secret -->Bye')).toBe('HiBye');
    // An open comment takes the rest of the value with it.
    expect(sanitizeAudiobookDescription('Hi<!-- secret')).toBe('Hi');
  });

  it('decodes entities a second time so a re-encoded script cannot survive', () => {
    // The #405 review's shape: one decode turns the escape into a tag, the
    // next pass takes the tag — and its content — off.
    expect(sanitizeAudiobookDescription('&lt;script&gt;alert(1)&lt;/script&gt;')).toBe('');
    expect(sanitizeAudiobookDescription('&amp;lt;script&amp;gt;alert(1)&amp;lt;/script&amp;gt;')).toBe('');
    // Escaped markup is markup: it comes off like the tag it stands for.
    expect(sanitizeAudiobookDescription('&lt;b&gt;not a tag&lt;/b&gt;')).toBe('not a tag');
    // The entities that are not markup survive as the text they stand for.
    expect(sanitizeAudiobookDescription('Tom &amp; Jerry')).toBe('Tom & Jerry');
  });

  it('stops at the pass cap and leaves deeper escapes inert', () => {
    // Four escape layers are one more than the cap peels; what remains is
    // escaped characters, not a tag — and a reader that renders a
    // description as text never runs them. The cap is why the fixed point
    // holds for ordinary values, not for arbitrarily escaped ones.
    const deep = '&amp;amp;amp;lt;script&amp;amp;amp;gt;alert(1)&amp;amp;amp;lt;/script&amp;amp;amp;gt;';
    const cleaned = sanitizeAudiobookDescription(deep);
    // Three passes peel three escape layers; the residue is escaped
    // characters, never a tag a renderer could run.
    expect(cleaned).toBe('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('unwraps CDATA and takes NUL bytes off', () => {
    expect(sanitizeAudiobookDescription('<![CDATA[<b>hi</b>]]>')).toBe('hi');
    expect(sanitizeAudiobookDescription('a\u0000b')).toBe('ab');
    // The NUL reference the decoder guards (#405 review).
    expect(sanitizeAudiobookDescription('a&#0;b')).toBe('ab');
  });

  it('is a fixed point: cleaning twice changes nothing', () => {
    for (const value of [
      'plain text',
      '<p>Hi <b>there</b></p>',
      '<script>alert(1)</script>Bye',
      '&amp;lt;script&amp;gt;x&amp;lt;/script&amp;gt;',
      'C++ & Co <3',
      'Hi<!-- c -->Bye',
    ]) {
      const once = sanitizeAudiobookDescription(value);
      expect(sanitizeAudiobookDescription(once)).toBe(once);
    }
  });
});