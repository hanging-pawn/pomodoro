import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative } from 'node:path';

/**
 * Tester administration on two working copies (FR-503, NFR-19, Entscheid C POMO-104):
 * - data repo (shared with every tester key): README.md, testers/<id>/account.json (FR-502),
 *   never a name or an e-mail;
 * - admin repo (only Gianluca): README.md, testers.json, the list with name, e-mail, token expiry,
 *   status and lock date. The status there is the one that counts (FR-507).
 * Never stores a token: inputs that look like one are refused.
 */

export type TesterStatus = 'aktiv' | 'gesperrt';
export const LANGS = ['de', 'en', 'it'] as const;

export interface NewTester {
  id: string;
  name: string;
  email: string;
  lang: string;
  /** Expiry date of the tester's fine-grained token, YYYY-MM-DD. The token itself is never given. */
  tokenExpiry: string;
}

export interface TesterListEntry {
  testerId: string;
  name: string;
  email: string;
  tokenExpiry: string;
  status: TesterStatus;
  createdAt: string;
  /** ISO time of the lock, null while active. */
  lockedAt: string | null;
  /** Account created by the tester in the app (POMO-85). */
  selfRegistered?: boolean;
}

/** A tester as `list` shows it: from the admin list, or only from its account folder (POMO-87). */
export type ListedTester = TesterListEntry & { origin: 'admin' | 'app' };

/** `testers/<id>/account.json` in the data repo: no name, no e-mail (FR-502). */
export interface Account {
  testerId: string;
  lang: string;
  status: TesterStatus;
  createdAt: string;
  lastLogin: string | null;
  device: string | null;
  appVersion: string | null;
  lockedAt?: string;
  selfRegistered?: boolean;
}

export interface Repos {
  /** Working copy of the shared beta data repo. */
  data: string;
  /** Working copy of the private admin repo. */
  admin: string;
}

export interface Testers {
  /** Creates README and folders in both repos where missing; keeps existing files. */
  init(): void;
  /**
   * New tester: account.json in the data repo, list row in the admin repo. For an account the
   * tester created in the app it only adds the list row (name, e-mail, token expiry).
   */
  add(tester: NewTester): void;
  /** Admin list plus accounts created in the app (`testers/<id>/account.json` only). */
  list(): ListedTester[];
  /**
   * Status `gesperrt` and lock date in the admin list, which counts (FR-507). Mirrored into
   * account.json only as a hint for the app.
   */
  lock(id: string): TesterListEntry;
  /** True while the data repo still holds the list from before the admin repo (migration). */
  legacyListInDataRepo(): boolean;
}

/** GitHub token prefixes (fine-grained, classic, OAuth, app, refresh). */
const TOKEN = /(github_pat_|gh[pousr]_)[A-Za-z0-9_]{20,}/;
export const ID = /^[a-z0-9][a-z0-9-]{1,31}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const DATA_README = `# pomo.pomo beta data

Shared data of the pomo.pomo beta (FR-501 to FR-504). Every tester key can read and write this repo.
Managed with \`tools/beta-admin\` in the app repo.

- \`testers/<tester-id>/account.json\`: account of one tester (no name, no e-mail); the app writes the tester's data next to it.

Names, e-mails and locks live only in the private admin repo. Tokens are never stored anywhere.
`;

const ADMIN_README = `# pomo.pomo beta admin

Private admin list of the pomo.pomo beta (FR-503, NFR-19). Only Gianluca has access; no tester key reaches this repo.

- \`testers.json\`: one row per tester (id, name, e-mail, token expiry, status, lock date). Never a token.

Managed with \`tools/beta-admin\` in the app repo. The status here counts (FR-507); revoke the token on GitHub as well.
`;

export function openTesters(
  repos: Repos,
  now: () => Date = () => new Date(),
): Testers {
  const listPath = join(repos.admin, 'testers.json');
  const accountPath = (id: string) =>
    join(repos.data, 'testers', id, 'account.json');

  const init = () => {
    if (!existsSync(join(repos.data, 'README.md')))
      write(join(repos.data, 'README.md'), DATA_README);
    if (!existsSync(join(repos.data, 'testers/.gitkeep')))
      write(join(repos.data, 'testers/.gitkeep'), '');
    if (!existsSync(join(repos.admin, 'README.md')))
      write(join(repos.admin, 'README.md'), ADMIN_README);
    if (!existsSync(listPath)) writeJson(listPath, []);
  };

  const adminList = (): TesterListEntry[] =>
    existsSync(listPath)
      ? (JSON.parse(readFileSync(listPath, 'utf8')) as TesterListEntry[]).map(
          (t) => ({ ...t, lockedAt: t.lockedAt ?? null }),
        )
      : [];

  const readAccount = (id: string): Account | null => {
    try {
      return JSON.parse(readFileSync(accountPath(id), 'utf8')) as Account;
    } catch {
      return null;
    }
  };

  /** Testers that exist only as an account folder: created in the app (POMO-85). */
  const appOnly = (known: Set<string>): TesterListEntry[] => {
    const root = join(repos.data, 'testers');
    if (!existsSync(root)) return [];
    return readdirSync(root)
      .filter((id) => ID.test(id) && !known.has(id))
      .sort()
      .flatMap((id) => {
        const a = readAccount(id);
        if (!a) return [];
        return [
          {
            testerId: id,
            name: '',
            email: '',
            tokenExpiry: '',
            status: a.status ?? 'aktiv',
            createdAt: a.createdAt ?? '',
            lockedAt: a.lockedAt ?? null,
          },
        ];
      });
  };

  return {
    init,
    list() {
      const admin = adminList();
      const known = new Set(admin.map((t) => t.testerId));
      return [
        ...admin.map((t) => ({ ...t, origin: 'admin' as const })),
        ...appOnly(known).map((t) => ({ ...t, origin: 'app' as const })),
      ];
    },
    add(t) {
      validate(t);
      init();
      const testers = adminList();
      if (testers.some((x) => x.testerId === t.id))
        throw new Error(`Tester ${t.id} existiert bereits`);
      const existing = readAccount(t.id);
      const createdAt = existing?.createdAt ?? now().toISOString();
      if (!existing) {
        const account: Account = {
          testerId: t.id,
          lang: t.lang,
          status: 'aktiv',
          createdAt,
          lastLogin: null,
          device: null,
          appVersion: null,
        };
        writeJson(accountPath(t.id), account);
      }
      testers.push({
        testerId: t.id,
        name: t.name,
        email: t.email,
        tokenExpiry: t.tokenExpiry,
        status: existing?.status ?? 'aktiv',
        createdAt,
        lockedAt: existing?.lockedAt ?? null,
        ...(existing ? { selfRegistered: true } : {}),
      });
      writeJson(listPath, testers);
    },
    lock(id) {
      init();
      const testers = adminList();
      let entry = testers.find((x) => x.testerId === id);
      if (!entry) {
        // Self-registered: it joins the admin list so the lock is recorded there.
        const found = appOnly(new Set()).find((x) => x.testerId === id);
        if (!found) throw new Error(`Tester ${id} unbekannt`);
        entry = { ...found, selfRegistered: true };
        testers.push(entry);
      }
      const lockedAt = now().toISOString();
      Object.assign(entry, { status: 'gesperrt', lockedAt });
      writeJson(listPath, testers);
      const account = readAccount(id);
      if (account)
        writeJson(accountPath(id), {
          ...account,
          status: 'gesperrt',
          lockedAt,
        });
      return entry;
    },
    legacyListInDataRepo: () =>
      existsSync(join(repos.data, 'admin/testers.json')),
  };
}

function validate(t: NewTester): void {
  if (Object.values(t).some((v) => TOKEN.test(String(v)))) {
    throw new Error(
      'Eingabe sieht aus wie ein Token; Tokens werden nie gespeichert',
    );
  }
  if (!ID.test(t.id))
    throw new Error(`Ungültige ID «${t.id}» (a-z, 0-9, -, 2–32 Zeichen)`);
  if (!t.name.trim()) throw new Error('Name fehlt');
  if (!EMAIL.test(t.email)) throw new Error(`Ungültige E-Mail «${t.email}»`);
  if (!(LANGS as readonly string[]).includes(t.lang)) {
    throw new Error(
      `Sprache «${t.lang}» nicht unterstützt (${LANGS.join(', ')})`,
    );
  }
  if (!DATE.test(t.tokenExpiry) || Number.isNaN(Date.parse(t.tokenExpiry))) {
    throw new Error(`Ungültiges Ablaufdatum «${t.tokenExpiry}» (JJJJ-MM-TT)`);
  }
}

/** Relative paths of files under `dir` (outside .git) that contain a token-like string. */
export function findTokens(dir: string): string[] {
  const hits: string[] = [];
  const walk = (d: string) => {
    for (const name of readdirSync(d)) {
      if (name === '.git') continue;
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (TOKEN.test(readFileSync(p, 'utf8'))) hits.push(relative(dir, p));
    }
  };
  walk(dir);
  return hits.sort();
}

function write(path: string, content: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function writeJson(path: string, value: unknown): void {
  write(path, JSON.stringify(value, null, 2) + '\n');
}
