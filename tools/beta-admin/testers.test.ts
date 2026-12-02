// @vitest-environment node
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { run } from './cli';
import { findTokens, openTesters } from './testers';

// Fake token shapes, assembled at runtime so no token-like literal sits in the source.
const FAKE_PAT = [
  'github',
  'pat',
  '11ABCDEFG0123456789',
  'abcdefghijklmnop',
].join('_');
const FAKE_CLASSIC = ['ghp', 'abcdefghijklmnopqrstuvwxyz0123456789'].join('_');
const NOW = new Date('2026-11-13T10:00:00Z');
const LATER = new Date('2026-11-20T08:00:00Z');
const tmp = () => mkdtempSync(join(tmpdir(), 'beta-admin-'));
const readJson = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
const anna = {
  id: 'anna',
  name: 'Anna Muster',
  email: 'anna@example.com',
  lang: 'de',
  tokenExpiry: '2027-02-13',
};
const repos = () => ({ data: tmp(), admin: tmp() });

/** Every file of a working copy (outside .git) with its path, for grep-like checks. */
function allText(dir: string): string {
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((n) => {
      if (n === '.git') return [];
      const p = join(d, n);
      return statSync(p).isDirectory()
        ? walk(p)
        : [`${relative(dir, p)}\n${readFileSync(p, 'utf8')}`];
    });
  return walk(dir).join('\n');
}

describe('openTesters: data repo and admin repo (FR-503, NFR-19)', () => {
  it('init creates README and testers folder in the data repo, README and testers.json in the admin repo', () => {
    const r = repos();
    openTesters(r, () => NOW).init();
    expect(existsSync(join(r.data, 'README.md'))).toBe(true);
    expect(existsSync(join(r.data, 'testers'))).toBe(true);
    expect(existsSync(join(r.data, 'admin'))).toBe(false);
    expect(existsSync(join(r.admin, 'README.md'))).toBe(true);
    expect(readJson(join(r.admin, 'testers.json'))).toEqual([]);
  });

  it('add writes account.json without name and e-mail; the list row goes to the admin repo', () => {
    const r = repos();
    const t = openTesters(r, () => NOW);
    t.add(anna);

    expect(readJson(join(r.data, 'testers/anna/account.json'))).toEqual({
      testerId: 'anna',
      lang: 'de',
      status: 'aktiv',
      createdAt: '2026-11-13T10:00:00.000Z',
      lastLogin: null,
      device: null,
      appVersion: null,
    });
    expect(readJson(join(r.admin, 'testers.json'))).toEqual([
      {
        testerId: 'anna',
        name: 'Anna Muster',
        email: 'anna@example.com',
        tokenExpiry: '2027-02-13',
        status: 'aktiv',
        createdAt: '2026-11-13T10:00:00.000Z',
        lockedAt: null,
      },
    ]);
    expect(t.list().map((x) => x.testerId)).toEqual(['anna']);
  });

  it('grep over the data repo finds neither name nor e-mail nor a token (FR-503 Abnahme)', () => {
    const r = repos();
    const t = openTesters(r, () => NOW);
    t.add(anna);
    t.add({ ...anna, id: 'ben', name: 'Ben Beispiel', email: 'ben@ex.ch' });
    t.lock('ben');
    const data = allText(r.data);
    for (const s of [
      'Anna Muster',
      'anna@example.com',
      'Ben Beispiel',
      'ben@ex.ch',
    ])
      expect(data).not.toContain(s);
    expect(findTokens(r.data)).toEqual([]);
    expect(findTokens(r.admin)).toEqual([]);
  });

  it('refuses a duplicate id and invalid input', () => {
    const t = openTesters(repos(), () => NOW);
    t.add(anna);
    expect(() => t.add(anna)).toThrow(/existiert/);
    expect(() => t.add({ ...anna, id: 'Bad Id' })).toThrow(/ID/);
    expect(() => t.add({ ...anna, id: 'ben', email: 'nope' })).toThrow(
      /E-Mail/,
    );
    expect(() => t.add({ ...anna, id: 'ben', lang: 'fr' })).toThrow(/Sprache/);
    expect(() =>
      t.add({ ...anna, id: 'ben', tokenExpiry: '13.2.2027' }),
    ).toThrow(/Ablauf/);
  });

  it('refuses any input that looks like a token, so no token is ever written', () => {
    const r = repos();
    expect(() =>
      openTesters(r, () => NOW).add({ ...anna, name: FAKE_PAT }),
    ).toThrow(/Token/);
    expect(findTokens(r.data)).toEqual([]);
    expect(findTokens(r.admin)).toEqual([]);
  });

  it('lock sets gesperrt and the lock date in the admin list', () => {
    const r = repos();
    openTesters(r, () => NOW).add(anna);
    const t = openTesters(r, () => LATER);
    t.lock('anna');
    expect(readJson(join(r.admin, 'testers.json'))[0]).toMatchObject({
      status: 'gesperrt',
      lockedAt: '2026-11-20T08:00:00.000Z',
    });
    expect(t.list()[0]).toMatchObject({
      status: 'gesperrt',
      lockedAt: '2026-11-20T08:00:00.000Z',
    });
    expect(() => t.lock('nobody')).toThrow(/unbekannt/);
  });

  it('a lock in the admin list wins over a status the tester wrote back into account.json', () => {
    const r = repos();
    const t = openTesters(r, () => NOW);
    t.add(anna);
    t.lock('anna');
    const path = join(r.data, 'testers/anna/account.json');
    writeFileSync(path, JSON.stringify({ ...readJson(path), status: 'aktiv' }));
    expect(t.list()[0]?.status).toBe('gesperrt');
  });
});

describe('self-registered testers (POMO-87)', () => {
  const lea = {
    testerId: 'lea',
    lang: 'it',
    status: 'aktiv',
    createdAt: '2026-11-13T12:00:00.000Z',
    lastLogin: '2026-11-13T12:00:00.000Z',
    device: 'Safari / iPhone',
    appVersion: '0.0.0',
    selfRegistered: true,
  };
  const withLea = () => {
    const r = repos();
    const t = openTesters(r, () => NOW);
    t.add(anna);
    const path = join(r.data, 'testers/lea/account.json');
    mkdirSync(join(r.data, 'testers/lea'), { recursive: true });
    writeFileSync(path, JSON.stringify(lea));
    return { r, t, path };
  };

  it('list also shows accounts created in the app, without name and e-mail', () => {
    const { t } = withLea();
    expect(t.list()).toEqual([
      expect.objectContaining({ testerId: 'anna', origin: 'admin' }),
      {
        testerId: 'lea',
        name: '',
        email: '',
        tokenExpiry: '',
        status: 'aktiv',
        createdAt: '2026-11-13T12:00:00.000Z',
        lockedAt: null,
        origin: 'app',
      },
    ]);
  });

  it('add for an app account records name and e-mail in the admin list only, account.json untouched', () => {
    const { r, t, path } = withLea();
    const before = readFileSync(path, 'utf8');
    t.add({ ...anna, id: 'lea', name: 'Lea Rossi', email: 'lea@ex.it' });
    expect(readFileSync(path, 'utf8')).toBe(before);
    expect(
      readJson(join(r.admin, 'testers.json')).find(
        (x: { testerId: string }) => x.testerId === 'lea',
      ),
    ).toMatchObject({ name: 'Lea Rossi', selfRegistered: true });
  });

  it('lock works for a self-registered tester and adds it to the admin list', () => {
    const { r, t } = withLea();
    expect(t.lock('lea').status).toBe('gesperrt');
    expect(
      readJson(join(r.admin, 'testers.json')).map(
        (x: { testerId: string }) => x.testerId,
      ),
    ).toEqual(['anna', 'lea']);
    expect(t.list().find((x) => x.testerId === 'lea')?.status).toBe(
      'gesperrt',
    );
  });
});

describe('findTokens', () => {
  it('finds token-like strings in any file of the repo', () => {
    const dir = tmp();
    writeFileSync(join(dir, 'leak.txt'), `x ${FAKE_CLASSIC} y`);
    expect(findTokens(dir)).toEqual(['leak.txt']);
  });
});

function gitRepoWithRemote() {
  const remote = tmp();
  execFileSync('git', ['init', '--bare', '-q', '-b', 'main', remote]);
  const dir = tmp();
  execFileSync('git', ['clone', '-q', remote, dir], { stdio: 'pipe' });
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@example.com']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Test']);
  return { remote, dir };
}
const tree = (remote: string) =>
  execFileSync(
    'git',
    ['--git-dir', remote, 'ls-tree', '-r', '--name-only', 'main'],
    { encoding: 'utf8' },
  ).split('\n');

const addArgs = (data: string, admin: string, id = 'anna') => [
  'tester',
  'add',
  '--dir',
  data,
  '--admin-dir',
  admin,
  '--id',
  id,
  '--name',
  'Anna Muster',
  '--email',
  'anna@example.com',
  '--lang',
  'de',
  '--token-expiry',
  '2027-02-13',
];

describe('cli', () => {
  it('tester add pushes account.json to the data repo and the list row to the admin repo; list reads the admin repo', () => {
    const data = gitRepoWithRemote();
    const admin = gitRepoWithRemote();
    const out: string[] = [];
    const ctx = { log: (s: string) => void out.push(s), now: () => NOW };
    run(addArgs(data.dir, admin.dir), ctx);
    run(['tester', 'list', '--dir', data.dir, '--admin-dir', admin.dir], ctx);

    expect(tree(data.remote)).toEqual(
      expect.arrayContaining(['README.md', 'testers/anna/account.json']),
    );
    expect(tree(data.remote)).not.toContain('admin/testers.json');
    expect(tree(admin.remote)).toEqual(
      expect.arrayContaining(['README.md', 'testers.json']),
    );
    expect(out.join('\n')).toMatch(
      /anna\s+Anna Muster\s+anna@example.com\s+2027-02-13\s+aktiv/,
    );
    const history = execFileSync(
      'git',
      ['--git-dir', data.remote, 'log', '-p', 'main'],
      { encoding: 'utf8' },
    );
    expect(history).not.toContain('Anna Muster');
    expect(history).not.toContain('anna@example.com');
  });

  it('tester lock prints the revoke hint and the lock date', () => {
    const data = gitRepoWithRemote();
    const admin = gitRepoWithRemote();
    const out: string[] = [];
    run(addArgs(data.dir, admin.dir), {
      log: (s) => void out.push(s),
      now: () => NOW,
    });
    run(
      [
        'tester',
        'lock',
        '--dir',
        data.dir,
        '--admin-dir',
        admin.dir,
        '--id',
        'anna',
      ],
      { log: (s) => void out.push(s), now: () => LATER },
    );
    expect(out.join('\n')).toMatch(/Token .*widerrufen/);
    expect(out.join('\n')).toContain('2026-11-20T08:00:00.000Z');
  });

  it('warns while the data repo still holds the old admin/testers.json (migration)', () => {
    const data = gitRepoWithRemote();
    const admin = gitRepoWithRemote();
    mkdirSync(join(data.dir, 'admin'));
    writeFileSync(join(data.dir, 'admin/testers.json'), '[]\n');
    const out: string[] = [];
    run(['tester', 'list', '--dir', data.dir, '--admin-dir', admin.dir], {
      log: (s) => void out.push(s),
      now: () => NOW,
    });
    expect(out.join('\n')).toMatch(/Migration/);
  });
});

describe('tester restore (T-B05, NFR-20)', () => {
  it('restores testers/<id>/ file by file to the state of the given commit', () => {
    const data = gitRepoWithRemote();
    const admin = gitRepoWithRemote();
    run(addArgs(data.dir, admin.dir, 'ben'), { log: () => {}, now: () => NOW });
    const g = (...a: string[]) =>
      execFileSync('git', ['-C', data.dir, ...a], { encoding: 'utf8' }).trim();
    mkdirSync(join(data.dir, 'testers/ben/events'), { recursive: true });
    writeFileSync(
      join(data.dir, 'testers/ben/events/2026-11-14.jsonl'),
      '{"id":"e1"}\n',
    );
    writeFileSync(join(data.dir, 'testers/ben/sync.jsonl'), '{"id":"e1"}\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'beta: 1 events from ben');
    g('push', '-q');
    const good = g('rev-parse', 'HEAD');
    const snapshot = g('ls-tree', '-r', good, 'testers/ben');

    // Foreign change: another tester deletes one file, changes one, adds one.
    g('rm', '-q', 'testers/ben/sync.jsonl');
    writeFileSync(join(data.dir, 'testers/ben/events/2026-11-14.jsonl'), 'x\n');
    writeFileSync(join(data.dir, 'testers/ben/extra.txt'), 'x\n');
    g('add', '-A');
    g('commit', '-q', '-m', 'beta: 3 events from anna');
    g('push', '-q');

    const out: string[] = [];
    run(['tester', 'restore', 'ben', '--bis', good, '--dir', data.dir], {
      log: (s) => void out.push(s),
      now: () => NOW,
    });
    expect(g('ls-tree', '-r', 'HEAD', 'testers/ben')).toBe(snapshot);
    expect(g('log', '-1', '--format=%s')).toMatch(
      /^beta-admin: tester restore ben/,
    );
    const remoteHead = execFileSync(
      'git',
      ['--git-dir', data.remote, 'rev-parse', 'main'],
      { encoding: 'utf8' },
    ).trim();
    expect(remoteHead).toBe(g('rev-parse', 'HEAD'));
    expect(out.join('\n')).toContain('ben');
  });

  it('refuses an unknown commit', () => {
    const data = gitRepoWithRemote();
    const admin = gitRepoWithRemote();
    run(addArgs(data.dir, admin.dir, 'ben'), { log: () => {}, now: () => NOW });
    expect(() =>
      run(
        ['tester', 'restore', 'ben', '--bis', 'deadbeef', '--dir', data.dir],
        { log: () => {}, now: () => NOW },
      ),
    ).toThrow(/Commit/);
  });
});
