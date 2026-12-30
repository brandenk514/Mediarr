import { describe, expect, it } from 'vitest';
import { languageTag, sameLanguage } from './languages.js';

describe('languageTag', () => {
  it.each([
    ['eng', 'en'],
    ['ger', 'de'],
    ['deu', 'de'],
    ['German', 'de'],
    ['chi', 'zh'],
    ['pt-BR', 'pt-BR'],
    ['pt_br', 'pt-BR'],
    ['pob', 'pt-BR'],
    ['es-419', 'es-419'],
    ['zh-hant', 'zh-Hant'],
    ['iw', 'he'],
    ['Hebrew', 'he'],
    ['gsw', 'gsw'],
  ])('reads %s as %s', (value, tag) => expect(languageTag(value)).toBe(tag));

  it.each([null, '', 'und', 'mul', 'zxx', 'qqq', 'x', 'not a language', '../etc', '1080p', 'signs'])(
    'finds none in %s',
    (value) => expect(languageTag(value)).toBeNull(),
  );
});

it('takes the kinds of a language for the same', () => {
  expect(sameLanguage('pt-BR', 'pt')).toBe(true);
  expect(sameLanguage('pt', 'es')).toBe(false);
  // Files use both for the same Norwegian; `nn` is the other one.
  expect(sameLanguage('no', 'nb')).toBe(true);
  expect(sameLanguage('nb-NO', 'nb')).toBe(true);
  expect(sameLanguage('no', 'nn')).toBe(false);
  expect(sameLanguage(null, null)).toBe(true);
  expect(sameLanguage(null, 'en')).toBe(false);
});
