/** Languages of audio and subtitle tracks, as tags such as `en` and `pt-BR`. */

/** Codes that say there is no language, or not which one. */
const NO_LANGUAGE: ReadonlySet<string> = new Set(['mis', 'mul', 'und', 'zxx']);
/** Common in the names of subtitle files, and no standard. */
const NICKNAMES = new Map([
  ['chs', 'zh-Hans'],
  ['cht', 'zh-Hant'],
  ['pob', 'pt-BR'],
]);

const NAMES = new Intl.DisplayNames('en', { type: 'language', fallback: 'none' });

/** English names in lower case, such as `german`, for every code of two letters. */
let codesByName: ReadonlyMap<string, string> | null = null;
function codeOfName(name: string): string | undefined {
  if (codesByName === null) {
    const letters = [...'abcdefghijklmnopqrstuvwxyz'];
    const codes = letters.flatMap((first) => letters.map((second) => first + second));
    codesByName = new Map(
      codes.flatMap((code) => {
        // Codes that were replaced have the same name, and the new one is wanted.
        const isCurrent = Intl.getCanonicalLocales(code)[0] === code;
        const known = isCurrent ? NAMES.of(code) : undefined;
        return known === undefined ? [] : [[known.toLowerCase(), code] as const];
      }),
    );
  }
  return codesByName.get(name);
}

/**
 * The shortest tag for a code of two or three letters, a tag or an English
 * name: `ger`, `deu`, `de` and `German` are all `de`. Null when it is none.
 */
export function languageTag(value: string | null): string | null {
  const text = (value ?? '').trim().toLowerCase().replaceAll('_', '-');
  if (text === '' || text.length > 35) return null;
  const named = NICKNAMES.get(text) ?? codeOfName(text) ?? text;
  try {
    const [tag = ''] = Intl.getCanonicalLocales(named);
    const { language, script, region } = new Intl.Locale(tag);
    // A name that nobody knows is no language, whatever it looks like.
    if (NO_LANGUAGE.has(language) || NAMES.of(language) === undefined) return null;
    return [language, script, region].filter(Boolean).join('-');
  } catch {
    return null;
  }
}

/** Without script and region. Files say `no` and `nb` for the same Norwegian. */
function spokenIn(tag: string | null): string | undefined {
  const language = tag?.split('-')[0];
  return language === 'nb' ? 'no' : language;
}

/** `pt-BR` and `pt` are the same language, in the words of someone who has no other. */
export function sameLanguage(a: string | null, b: string | null): boolean {
  return spokenIn(a) === spokenIn(b);
}
