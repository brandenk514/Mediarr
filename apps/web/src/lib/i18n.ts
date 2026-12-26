import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import en from '../locales/en.json';

declare module 'i18next' {
  // Makes a key that is not in en.json a type error.
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: { translation: typeof en };
  }
}

const NAMESPACE = 'translation';

/** Every text of a language, in groups. A translation may lack some. */
export interface Catalog {
  [key: string]: string | Catalog;
}

/** Development only: English, but longer. See lengthen(). */
export const LONG_ENGLISH = 'en-XA';

// English is part of the app: it stands in for missing text, also when another
// language cannot be downloaded. The others are downloaded when used.
const loaders = new Map(
  Object.entries(
    import.meta.glob<Catalog>(['../locales/*.json', '!../locales/en.json'], { import: 'default' }),
  ).map(([path, load]) => [path.replace(/^.*\/|\.json$/g, ''), load]),
);
if (import.meta.env.DEV) {
  loaders.set(LONG_ENGLISH, async () => (await import('./lengthen')).lengthen(en));
}

void i18n.use(initReactI18next).init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { [NAMESPACE]: en } },
  // Ready at once, so nothing renders before its text is there.
  initAsync: false,
  // Translation tools save a text nobody has translated yet as "".
  returnEmptyString: false,
  // React escapes what it renders.
  interpolation: { escapeValue: false },
});

/**
 * Switches the app to a language once its text is there; until then the
 * current one stays. Rejects, and changes nothing, when the download fails.
 */
export async function setLanguage(language: string): Promise<void> {
  const load = loaders.get(language);
  if (load && !i18n.hasResourceBundle(language, NAMESPACE)) {
    i18n.addResourceBundle(language, NAMESPACE, await load());
  }
  await i18n.changeLanguage(language);
}

export default i18n;
