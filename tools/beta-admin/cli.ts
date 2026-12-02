import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { restoreTester } from './restore';
import { findTokens, openTesters, type ListedTester } from './testers';

export const DEFAULT_REPO = 'hanging-pawn/pomodoro-beta-data';
export const DEFAULT_ADMIN_REPO = 'hanging-pawn/pomodoro-beta-admin';

export interface Context {
  log: (line: string) => void;
  now: () => Date;
}

const USAGE = `Verwendung:
  beta-admin tester add     --id <id> --name <name> --email <mail> --lang de|en|it --token-expiry JJJJ-MM-TT
  beta-admin tester list
  beta-admin tester lock    --id <id>
  beta-admin tester restore <id> --bis <commit>
Optionen: --dir <Arbeitskopie Daten-Repo> (sonst Klon von ${DEFAULT_REPO} via gh),
  --admin-dir <Arbeitskopie Admin-Repo> (sonst Klon von ${DEFAULT_ADMIN_REPO} via gh),
  --repo <owner/name>, --admin-repo <owner/name>, --no-push`;

export function run(argv: string[], ctx: Context): void {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      dir: { type: 'string' },
      'admin-dir': { type: 'string' },
      repo: { type: 'string', default: DEFAULT_REPO },
      'admin-repo': { type: 'string', default: DEFAULT_ADMIN_REPO },
      'no-push': { type: 'boolean', default: false },
      id: { type: 'string' },
      name: { type: 'string' },
      email: { type: 'string' },
      lang: { type: 'string' },
      'token-expiry': { type: 'string' },
      bis: { type: 'string' },
    },
  });
  const [group, command, positionalId] = positionals;
  if (
    group !== 'tester' ||
    !command ||
    !['add', 'list', 'lock', 'restore'].includes(command)
  ) {
    throw new Error(USAGE);
  }
  const required = (
    key: 'id' | 'name' | 'email' | 'lang' | 'token-expiry' | 'bis',
  ) => {
    const v = key === 'id' ? (values.id ?? positionalId) : values[key];
    if (!v) throw new Error(`--${key} fehlt\n\n${USAGE}`);
    return v;
  };
  const upload = !values['no-push'];

  const data = values.dir ?? cloneWithGh(values.repo!);
  syncFromRemote(data);

  if (command === 'restore') {
    const id = required('id');
    const sha = restoreTester(data, id, required('bis'));
    const short = sha.slice(0, 12);
    const changed = commit(data, `tester restore ${id} --bis ${short}`, upload);
    ctx.log(
      changed
        ? `testers/${id}/ auf den Stand von ${short} zurückgesetzt.`
        : `testers/${id}/ entspricht bereits ${short}; nichts geändert.`,
    );
    return;
  }

  const admin = values['admin-dir'] ?? cloneWithGh(values['admin-repo']!);
  syncFromRemote(admin);
  const testers = openTesters({ data, admin }, ctx.now);
  if (testers.legacyListInDataRepo())
    ctx.log(
      'Achtung: Das Daten-Repo enthält noch admin/testers.json. Migration offen (README, Abschnitt Migration).',
    );

  if (command === 'list') {
    printList(testers.list(), ctx.log);
    return;
  }
  if (command === 'add') {
    const id = required('id');
    testers.add({
      id,
      name: required('name'),
      email: required('email'),
      lang: required('lang'),
      tokenExpiry: required('token-expiry'),
    });
    commit(data, `tester add ${id}`, upload);
    commit(admin, `tester add ${id}`, upload);
    ctx.log(
      `Tester ${id} angelegt: testers/${id}/account.json (Daten-Repo), testers.json (Admin-Repo)`,
    );
    return;
  }
  const id = required('id');
  const entry = testers.lock(id);
  commit(admin, `tester lock ${id}`, upload);
  commit(data, `tester lock ${id}`, upload);
  ctx.log(`Tester ${id} gesperrt seit ${entry.lockedAt}.`);
  ctx.log(
    'Jetzt den Token des Testers auf GitHub widerrufen: https://github.com/settings/personal-access-tokens',
  );
}

function printList(testers: ListedTester[], log: (line: string) => void): void {
  const rows = [
    [
      'ID',
      'Name',
      'E-Mail',
      'Token-Ablauf',
      'Status',
      'Gesperrt seit',
      'Herkunft',
    ],
    ...testers.map((t) => [
      t.testerId,
      t.name || '—',
      t.email || '—',
      t.tokenExpiry || '—',
      t.status,
      t.lockedAt ?? '—',
      t.origin === 'app' || t.selfRegistered ? 'App' : 'Admin',
    ]),
  ];
  const widths = rows[0]!.map((_, i) =>
    Math.max(...rows.map((r) => r[i]!.length)),
  );
  for (const r of rows)
    log(
      r
        .map((c, i) => c.padEnd(widths[i]!))
        .join('  ')
        .trimEnd(),
    );
  if (!testers.length) log('(keine Tester)');
}

function git(dir: string, ...args: string[]): string {
  return execFileSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

function hasCommits(dir: string): boolean {
  try {
    git(dir, 'rev-parse', '--verify', 'HEAD');
    return true;
  } catch {
    return false;
  }
}

function hasRemote(dir: string): boolean {
  return git(dir, 'remote').trim().length > 0;
}

function cloneWithGh(repo: string): string {
  const dir = join(mkdtempSync(join(tmpdir(), 'beta-')), 'repo');
  execFileSync('gh', ['repo', 'clone', repo, dir, '--', '-q'], {
    stdio: 'pipe',
  });
  return dir;
}

function syncFromRemote(dir: string): void {
  if (hasRemote(dir) && hasCommits(dir)) git(dir, 'pull', '-q', '--ff-only');
}

/** Commits all changes of one working copy (none: false); refuses if a token-like text is in it. */
function commit(dir: string, message: string, upload: boolean): boolean {
  const leaks = findTokens(dir);
  if (leaks.length) {
    throw new Error(
      `Abbruch: Token-ähnlicher Text in ${leaks.join(', ')}; nichts committet`,
    );
  }
  git(dir, 'add', '-A');
  if (!git(dir, 'status', '--porcelain').trim()) return false;
  git(dir, 'commit', '-q', '-m', `beta-admin: ${message}`);
  if (upload && hasRemote(dir)) git(dir, 'push', '-q', '-u', 'origin', 'HEAD');
  return true;
}
