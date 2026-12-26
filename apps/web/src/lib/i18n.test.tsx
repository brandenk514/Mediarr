import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { useTranslation } from 'react-i18next';
import i18n, { LONG_ENGLISH, setLanguage } from './i18n';
import * as lengthening from './lengthen';

function Labels() {
  const { t } = useTranslation();
  return (
    <>
      <h1>{t('signIn.title')}</h1>
      <p>{t('signIn.username')}</p>
      <p>{t('signIn.password')}</p>
    </>
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  i18n.removeResourceBundle('de', 'translation');
  i18n.removeResourceBundle(LONG_ENGLISH, 'translation');
});

describe('translations (#572)', () => {
  it('shows English for text a language lacks or has left empty', async () => {
    i18n.addResourceBundle('de', 'translation', { signIn: { title: 'Anmelden', username: '' } });
    await setLanguage('de');
    render(<Labels />);

    expect(screen.getByRole('heading')).toHaveTextContent('Anmelden');
    expect(screen.getByText('Username')).toBeInTheDocument();
    expect(screen.getByText('Password')).toBeInTheDocument();
  });

  it('shows English for a language there is no file for', async () => {
    await setLanguage('nl');
    render(<Labels />);
    expect(screen.getByRole('heading')).toHaveTextContent('Sign in');
  });

  it('keeps the current text until the other language is there', async () => {
    render(<Labels />);
    const headings: (string | null)[] = [];
    const observer = new MutationObserver(() =>
      headings.push(screen.getByRole('heading').textContent),
    );
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });

    await act(() => setLanguage(LONG_ENGLISH));
    observer.disconnect();

    expect(new Set(headings)).toEqual(new Set(['[Sign in one two]']));
  });

  it('stays in the current language when the other cannot be loaded', async () => {
    vi.spyOn(lengthening, 'lengthen').mockImplementation(() => {
      throw new Error('offline');
    });
    await expect(setLanguage(LONG_ENGLISH)).rejects.toThrow('offline');
    render(<Labels />);
    expect(screen.getByRole('heading')).toHaveTextContent('Sign in');
  });
});

describe('lengthen', () => {
  it('makes text longer and keeps its placeholders', () => {
    expect(lengthening.lengthen({ a: { wait: 'Wait {{count}} minutes for it' } })).toEqual({
      a: { wait: '[Wait {{count}} minutes for it one two three]' },
    });
  });
});
