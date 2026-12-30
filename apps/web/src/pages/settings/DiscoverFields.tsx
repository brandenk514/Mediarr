// The regions and languages of Discover (#522), the same for an admin, who
// chooses for everyone, and for users, who can choose their own instead.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SearchField, SelectField } from '../../components/fields';
import {
  languageList,
  originalLanguages,
  regionName,
  regions,
} from '../../lib/discover-settings';

/** With `serverDefault`, null follows it. */
export function RegionField({
  label,
  hint,
  value,
  serverDefault,
  onChange,
}: {
  label: string;
  hint?: string;
  value: string | null;
  serverDefault?: string;
  onChange: (region: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const [all] = useState(() => regions(i18n.language));
  return (
    <SelectField
      label={label}
      hint={hint}
      value={value ?? ''}
      onChange={({ target }) => onChange(target.value || null)}
    >
      {serverDefault !== undefined && (
        <option value="">
          {t('settings.discover.serverDefault', {
            value: regionName(serverDefault, i18n.language),
          })}
        </option>
      )}
      {all.map(({ code, name }) => (
        <option key={code} value={code}>
          {name}
        </option>
      ))}
    </SelectField>
  );
}

/** `null` follows the server's default. An empty list is still to be filled in, and can't be saved. */
export type LanguageChoice = 'all' | string[] | null;

/** The server has an empty list for all languages. */
export function languageChoice(stored: string[] | null): LanguageChoice {
  return stored?.length === 0 ? 'all' : stored;
}

export function storedLanguages(choice: LanguageChoice): string[] | null {
  return choice === 'all' ? [] : choice;
}

export function isIncomplete(choice: LanguageChoice): boolean {
  return Array.isArray(choice) && choice.length === 0;
}

/** The values of the options, which nobody sees. */
const OPTION = { serverDefault: 'default', all: 'all', some: 'some' };

export function LanguageField({
  label,
  value,
  serverDefault,
  showsError,
  onChange,
}: {
  label: string;
  value: LanguageChoice;
  /** The languages of the server, for a user's own choice. */
  serverDefault?: string[];
  /** Says so when none are chosen. */
  showsError: boolean;
  onChange: (choice: LanguageChoice) => void;
}) {
  const { t, i18n } = useTranslation();
  // Stays while another option is tried out.
  const [lastChosen, setLastChosen] = useState<string[]>([]);
  const isSome = Array.isArray(value);
  const chosen = isSome ? value : lastChosen;
  const allLanguages = t('settings.discover.allLanguages');
  const listed = (codes: string[]) =>
    codes.length === 0 ? allLanguages : languageList(codes, i18n.language);

  return (
    <>
      <SelectField
        label={label}
        error={
          showsError && isIncomplete(value) ? t('settings.discover.languagesError') : undefined
        }
        value={value === null ? OPTION.serverDefault : isSome ? OPTION.some : OPTION.all}
        onChange={({ target }) => {
          setLastChosen(chosen);
          onChange(
            target.value === OPTION.some ? chosen : target.value === OPTION.all ? 'all' : null,
          );
        }}
      >
        {serverDefault !== undefined && (
          <option value={OPTION.serverDefault}>
            {t('settings.discover.serverDefault', { value: listed(serverDefault) })}
          </option>
        )}
        <option value={OPTION.all}>{allLanguages}</option>
        <option value={OPTION.some}>
          {chosen.length === 0 ? t('settings.discover.someLanguages') : listed(chosen)}
        </option>
      </SelectField>
      {isSome && <LanguageList label={label} chosen={value} onChange={onChange} />}
    </>
  );
}

/** Across all columns of the grid that the field is in. */
function LanguageList({
  label,
  chosen,
  onChange,
}: {
  label: string;
  chosen: string[];
  onChange: (codes: string[]) => void;
}) {
  const { t, i18n } = useTranslation();
  const [query, setQuery] = useState('');
  // Those chosen before come first. They keep their place from then on.
  const [all] = useState(() => {
    const languages = originalLanguages(i18n.language, chosen);
    const isFirst = ({ code }: { code: string }) => chosen.includes(code);
    return [...languages.filter(isFirst), ...languages.filter((language) => !isFirst(language))];
  });
  const wanted = query.trim().toLocaleLowerCase(i18n.language);
  const found = all.filter(({ name }) => name.toLocaleLowerCase(i18n.language).includes(wanted));

  return (
    <fieldset className="col-span-full min-w-0 space-y-3 rounded-md border border-line p-4">
      <legend className="sr-only">{label}</legend>
      <SearchField
        label={t('settings.discover.findLanguage')}
        value={query}
        onChange={({ target }) => setQuery(target.value)}
        onKeyDown={(event) => {
          // It filters as you type; Enter must not save the form.
          if (event.key === 'Enter') event.preventDefault();
        }}
      />
      {found.length === 0 ? (
        <p className="text-[15px] text-ink-muted">{t('settings.discover.noLanguage')}</p>
      ) : (
        <ul className="grid max-h-64 grid-cols-[repeat(auto-fill,minmax(min(11rem,100%),1fr))] gap-x-4 overflow-y-auto">
          {found.map(({ code, name }) => (
            <li key={code}>
              <label className="flex min-h-11 cursor-pointer items-center gap-3 text-base text-ink">
                <input
                  type="checkbox"
                  checked={chosen.includes(code)}
                  onChange={({ target }) =>
                    onChange(
                      target.checked
                        ? [...chosen, code]
                        : chosen.filter((other) => other !== code),
                    )
                  }
                  className="size-5 shrink-0 rounded border-line-control bg-field accent-accent"
                />
                <span className="min-w-0 wrap-anywhere">{name}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
    </fieldset>
  );
}
