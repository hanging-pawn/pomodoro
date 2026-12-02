import { afterEach, describe, expect, it } from 'vitest';
import { LOCALES } from '../i18n/catalogs';
import { createI18n } from '../i18n/i18n';
import { mountPrivacyLink } from '../privacy/notice';
import { createRepoClient } from './github';
import { mountBetaPanel } from './panel';
import { BETA_REPO, createBetaSession } from './session';
import { createFakeGitHub } from './testing/fake-github';

/**
 * T-B09 (FR-508): the first beta sign-in (FR-506) and the privacy notice (NFR-14) say who can
 * read and change the beta data (Gianluca; every tester with a valid key can read, overwrite and
 * delete the usage data of all tester folders, not name and e-mail, which only Gianluca has) and
 * that foreign changes are restored from the git history. Without consent: 0 requests.
 */
const KEY = ['github', 'pat', 'TESTKEY0123456789abcdefghij'].join('_');
const flush = () => new Promise((r) => setTimeout(r, 0));

/** Words that carry each part of the FR-508 statement, per language. */
const MUST: Record<string, string[]> = {
  de: [
    'Gianluca',
    'gültigen Schlüssel',
    'überschreiben',
    'löschen',
    'Name und E-Mail',
    'Git-Historie',
    'wiederhergestellt',
  ],
  en: [
    'Gianluca',
    'valid key',
    'overwrite',
    'delete',
    'name and e-mail',
    'Git history',
    'restored',
  ],
  it: [
    'Gianluca',
    'chiave valida',
    'sovrascrivere',
    'cancellare',
    'nome ed e-mail',
    'cronologia Git',
    'ripristinate',
  ],
};

afterEach(() => document.body.replaceChildren());

const i18nFor = (lang: string) =>
  createI18n({ languages: [lang], storage: undefined as unknown as Storage });

async function consentText(lang: string) {
  const gh = createFakeGitHub();
  const root = document.createElement('div');
  document.body.append(root);
  const i18n = i18nFor(lang);
  const session = createBetaSession({
    events: async () => [],
    lang: () => lang,
    appVersion: '0.3.0',
    device: 'test',
    storage: undefined,
    connect: (key) =>
      createRepoClient({ repo: BETA_REPO, token: key, fetch: gh.fetch }),
    onlineSignal: new EventTarget(),
  });
  const unmount = mountBetaPanel(root, i18n, session);
  root.querySelector<HTMLInputElement>('input[name="testerId"]')!.value =
    'anna';
  root.querySelector<HTMLInputElement>('input[name="key"]')!.value = KEY;
  root
    .querySelector('form')!
    .dispatchEvent(new Event('submit', { cancelable: true }));
  await flush();
  const text = root.textContent!;
  root
    .querySelector<HTMLButtonElement>('button[data-action="decline"]')!
    .click();
  await flush();
  unmount();
  return { text, requests: gh.requests };
}

async function privacyText(lang: string) {
  const root = document.createElement('footer');
  document.body.append(root);
  mountPrivacyLink(root, i18nFor(lang));
  root.querySelector<HTMLElement>('[data-action="privacy"]')!.click();
  await flush();
  return document.querySelector('[role="dialog"]')!.textContent!;
}

describe('who can read and change the beta data (T-B09, FR-508)', () => {
  it.each(LOCALES)(
    'consent dialog in %s names it; declining sends nothing',
    async (lang) => {
      const { text, requests } = await consentText(lang);
      for (const word of MUST[lang]!) expect(text).toContain(word);
      expect(requests).toEqual([]);
    },
  );

  it.each(LOCALES)('privacy notice in %s names it', async (lang) => {
    const text = await privacyText(lang);
    for (const word of MUST[lang]!) expect(text).toContain(word);
  });

  it.each(LOCALES)(
    'neither text in %s claims that only the beta team can read the data',
    async (lang) => {
      const all = (await consentText(lang)).text + (await privacyText(lang));
      expect(all).not.toMatch(
        /Nur das Beta-Team|Only the beta team|Solo il team/i,
      );
    },
  );

  it('the consent text no longer lists name and e-mail as stored in the data repo', async () => {
    const { text } = await consentText('en');
    expect(text).not.toMatch(/account\.json: tester ID, name/);
  });
});
