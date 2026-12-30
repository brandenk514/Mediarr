import type { TFunction } from 'i18next';
import type { ReadingPreferences } from '@mediarr/shared';

type Choices<Name extends keyof ReadingPreferences> = [ReadingPreferences[Name], string][];

/** What the reader's settings offer, with the text for each. */
export const themeChoices = (t: TFunction): Choices<'theme'> => [
  ['dark', t('read.themeDark')],
  ['sepia', t('read.themeSepia')],
  ['light', t('read.themeLight')],
];

export const fontChoices = (t: TFunction): Choices<'font'> => [
  ['serif', t('read.fontSerif')],
  ['sans', t('read.fontSans')],
];

export const layoutChoices = (t: TFunction): Choices<'layout'> => [
  ['pages', t('read.layoutPages')],
  ['scrolling', t('read.layoutScrolling')],
];
