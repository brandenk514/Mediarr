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
    // The block leaves its line break behind (#408 review), so the text
    // after the script stands on a line of its own.
    expect(sanitizeAudiobookDescription('<p>Hi</p><script>alert(1)</script>Bye')).toBe('Hi\nBye');
    expect(sanitizeAudiobookDescription('<SCRIPT >alert(1)</SCRIPT>')).toBe('');
    expect(sanitizeAudiobookDescription('<script src="/x.js"></script>Hi')).toBe('Hi');
    // Two scripts, and one inside markup the sanitizer takes off in turns.
    expect(sanitizeAudiobookDescription('<script>a</script><div><script>b</script></div>')).toBe('');
  });

  it('removes event-handler content with the tag that carries it', () => {
    expect(sanitizeAudiobookDescription('<p onclick="evil()">Hi</p>')).toBe('Hi');
    expect(sanitizeAudiobookDescription('<img src=x onerror="evil()">Hi')).toBe('Hi');
  });

  it('keeps the shape of the text the review measured (#408 review)', () => {
    // The review's table — what a publisher's markup was written as, and
    // what the cleaner used to store. The blocks leave their line breaks
    // behind, and the repeated ones collapse into one.
    expect(
      sanitizeAudiobookDescription('<p>First sentence.</p><p>Second one.<br>Third'),
    ).toBe('First sentence.\nSecond one.\nThird');
    expect(sanitizeAudiobookDescription('<li>a</li><li>b</li>')).toBe('a\nb');
    expect(sanitizeAudiobookDescription('<div>a</div><div></div><div>b</div>')).toBe('a\nb');
    expect(sanitizeAudiobookDescription('<h1>Title</h1>text')).toBe('Title\ntext');
    // The named references decode to their characters, so the reader sees
    // the text and not the codes.
    expect(sanitizeAudiobookDescription('Ender&rsquo;s&nbsp;end &mdash; x')).toBe(
      'Ender\u2019s\u00a0end \u2014 x',
    );
    expect(sanitizeAudiobookDescription('a&lsquo;b&rdquo;c&ldquo;d&ndash;e&hellip;')).toBe(
      'a\u2018b\u201dc\u201cd\u2013e\u2026',
    );
    // The #407 extension: the Latin-1 letters an author's name carries,
    // the copyright, registered and trade marks, and the currency and
    // symbol set the issue names ("é, ©, ™ and the like") decode the
    // same way the first round's references do.
    expect(sanitizeAudiobookDescription('Caf&eacute; &copy; 2021 &trade;')).toBe(
      'Caf\u00e9 \u00a9 2021 \u2122',
    );
    expect(sanitizeAudiobookDescription('S&ouml;ren &aring;ngstr&ouml;m &Ntilde;')).toBe(
      'S\u00f6ren \u00e5ngstr\u00f6m \u00d1',
    );
    expect(sanitizeAudiobookDescription('&pound;1 &euro;2 &yen;3 &bull; &dagger; &rarr;')).toBe(
      '\u00a31 \u20ac2 \u00a53 \u2022 \u2020 \u2192',
    );
    // A reference outside the table stays as written, the way the ones
    // beyond the table always did.
    expect(sanitizeAudiobookDescription('&fnof; &weierp;')).toBe('&fnof; &weierp;');
    // A `<` that opens no tag — no letter, `/`, `!` or `?` behind it —
    // stands as text, the way a browser reads it.
    expect(sanitizeAudiobookDescription('Price < 5 and 7 > 6. I <3 this. <b>bold</b>')).toBe(
      'Price < 5 and 7 > 6. I <3 this. bold',
    );
    // A tag that never closes takes the rest of the value with it: the
    // event-handler content goes, the way the issue asks.
    expect(sanitizeAudiobookDescription('Hi <img src=x onerror=alert(1)')).toBe('Hi');
    expect(sanitizeAudiobookDescription('&lt;img src=x onerror=alert(1)')).toBe('');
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

  it('sweeps the tag a reassembly leaves behind the pass cap (#408 review)', () => {
    // The passes take one reassembly layer off per pass: the review's
    // value loses a `<x>` each pass, and three passes leave the last `<`
    // in front of a working tag. The sweep after the passes takes that
    // `<` off, so the stored value is text and no tag a reader could run.
    expect(
      sanitizeAudiobookDescription('<<<<x>x>x>img src=x onerror=alert(1)>'),
    ).toBe('img src=x onerror=alert(1)>');
    // One layer more than the cap peels: the value ends the passes with
    // two `<` in front of the tag — and the sweep reads right to left,
    // so the `<` its removal exposes is decided against the same
    // character and goes too. Only the `<` goes; the `x>` the innermost
    // layer leaves stands as the plain text it is.
    expect(
      sanitizeAudiobookDescription('<<<<<x>x>x>x>img src=x onerror=alert(1)>'),
    ).toBe('x>img src=x onerror=alert(1)>');
    // No `<` survives either value, so no reader of the stored text can
    // read a tag in it however it renders.
    for (const value of [
      '<<<<x>x>x>img src=x onerror=alert(1)>',
      '<<<<<x>x>x>x>img src=x onerror=alert(1)>',
    ]) {
      expect(sanitizeAudiobookDescription(value)).not.toContain('<');
    }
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
      // The reassembly the sweep answers (#408 review): the cleaned form
      // holds no `<`, so the second cleaning changes nothing.
      '<<<<x>x>x>img src=x onerror=alert(1)>',
      '<<<<<x>x>x>x>img src=x onerror=alert(1)>',
    ]) {
      const once = sanitizeAudiobookDescription(value);
      expect(sanitizeAudiobookDescription(once)).toBe(once);
    }
  });
});