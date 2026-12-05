import { createHash } from 'node:crypto';
import type { Http } from './trennung';

/**
 * Local stand-in for the parts of the GitHub REST API that `trennung-pruefen` uses, with the
 * access rules of Entscheid C (POMO-104): a tester key reads and writes the data repo only, a
 * locked key is rejected everywhere, the admin reaches both repos, and the main branch of every
 * repo is protected against force updates and deletion. Options switch single rules off so the
 * checks can be seen turning red. Used by the dry run and the tests; never talks to a network.
 */
export type Role = 'tester' | 'locked' | 'admin';

export interface FakeOptions {
  /** A tester key can read and write the admin repo (NFR-19 broken). */
  testerSeesAdmin?: boolean;
  /** Main is protected against force updates and deletion (default true). */
  protectMain?: boolean;
  /** A locked key still works like a tester key (FR-507 broken). */
  lockedStillWorks?: boolean;
}

interface Commit {
  sha: string;
  parent: string | null;
  message: string;
  files: Map<string, string>;
  changed: { filename: string; status: string; patch: string }[];
}

interface Repo {
  commits: Map<string, Commit>;
  head: string | null;
}

export interface FakeApi {
  as(key: string): Http;
  file(repo: string, path: string): string | undefined;
  head(repo: string): string | null;
  /** Writes files directly on main, as an earlier commit would have (test setup). */
  commitAs(repo: string, message: string, files: Record<string, string>): void;
}

export interface Fixture {
  repos: Record<string, Record<string, string>>;
}

const blobSha = (content: string) =>
  createHash('sha1').update(content).digest('hex');
const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const unb64 = (s: string) => Buffer.from(s, 'base64').toString('utf8');

/** A small beta: anna (tester A), ben (tester B), cara (locked); names only in the admin list. */
export function dryRunFixture(cfg: {
  dataRepo: string;
  adminRepo: string;
  testerB: string;
  lockedTester: string;
}): Fixture {
  const account = (id: string, status = 'aktiv') =>
    JSON.stringify(
      {
        testerId: id,
        lang: 'de',
        status,
        createdAt: '2026-11-13T10:00:00.000Z',
      },
      null,
      2,
    ) + '\n';
  const row = (id: string, name: string, email: string, locked = false) => ({
    testerId: id,
    name,
    email,
    tokenExpiry: '2027-02-13',
    status: locked ? 'gesperrt' : 'aktiv',
    createdAt: '2026-11-13T10:00:00.000Z',
    lockedAt: locked ? '2026-11-20T08:00:00.000Z' : null,
  });
  return {
    repos: {
      [cfg.dataRepo]: {
        'README.md': '# pomo.pomo beta data\n',
        'testers/anna/account.json': account('anna'),
        [`testers/${cfg.testerB}/account.json`]: account(cfg.testerB),
        [`testers/${cfg.lockedTester}/account.json`]: account(
          cfg.lockedTester,
          'gesperrt',
        ),
      },
      [cfg.adminRepo]: {
        'README.md': '# pomo.pomo beta admin\n',
        'testers.json':
          JSON.stringify(
            [
              row('anna', 'Anna Muster', 'anna@example.com'),
              row(cfg.testerB, 'Ben Beispiel', 'ben@example.ch'),
              row(cfg.lockedTester, 'Cara Esempio', 'cara@example.it', true),
            ],
            null,
            2,
          ) + '\n',
      },
    },
  };
}

export function createFakeApi(input: {
  repos: Record<string, Record<string, string>>;
  keys: Record<string, Role>;
  dataRepo?: string;
  adminRepo?: string;
  options?: FakeOptions;
}): FakeApi {
  const opts = { protectMain: true, ...input.options };
  const repos = new Map<string, Repo>();
  let seq = 0;
  const nextSha = () => (++seq).toString(16).padStart(40, '0');

  function commit(
    repo: Repo,
    message: string,
    change: (files: Map<string, string>) => void,
  ): Commit {
    const parent = repo.head ? repo.commits.get(repo.head)! : null;
    const files = new Map(parent?.files ?? []);
    const before = new Map(files);
    change(files);
    const changed = [...new Set([...before.keys(), ...files.keys()])]
      .filter((p) => before.get(p) !== files.get(p))
      .sort()
      .map((p) => ({
        filename: p,
        status: !files.has(p)
          ? 'removed'
          : before.has(p)
            ? 'modified'
            : 'added',
        patch: [
          ...(before.get(p) ?? '')
            .split('\n')
            .filter(Boolean)
            .map((l) => `-${l}`),
          ...(files.get(p) ?? '')
            .split('\n')
            .filter(Boolean)
            .map((l) => `+${l}`),
        ].join('\n'),
      }));
    const c: Commit = {
      sha: nextSha(),
      parent: parent?.sha ?? null,
      message,
      files,
      changed,
    };
    repo.commits.set(c.sha, c);
    repo.head = c.sha;
    return c;
  }

  for (const [name, files] of Object.entries(input.repos)) {
    const repo: Repo = { commits: new Map(), head: null };
    repos.set(name, repo);
    // Two commits, so a force update has an older commit to point at.
    commit(repo, 'init', (f) => f.set('README.md', files['README.md'] ?? ''));
    commit(repo, 'setup', (f) => {
      for (const [p, c] of Object.entries(files)) f.set(p, c);
    });
  }
  const adminRepo =
    input.adminRepo ?? [...repos.keys()].find((r) => r.endsWith('-admin'));

  const res = (status: number, body: unknown = {}) =>
    Promise.resolve({ status, body });

  function handle(
    role: Role | undefined,
    method: string,
    url: string,
    body: Record<string, unknown> | undefined,
  ) {
    const effective =
      role === 'locked' && opts.lockedStillWorks ? 'tester' : role;
    if (!effective || effective === 'locked')
      return res(401, { message: 'Bad credentials' });
    const [path = '', query = ''] = url.split('?');
    const m = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(path);
    if (!m) return res(404, { message: 'Not Found' });
    const name = m[1]!;
    const rest = m[2] ?? '';
    const repo = repos.get(name);
    if (!repo) return res(404, { message: 'Not Found' });
    if (effective === 'tester' && name === adminRepo && !opts.testerSeesAdmin)
      return res(404, { message: 'Not Found' });
    const head = repo.head ? repo.commits.get(repo.head)! : null;
    const files = head?.files ?? new Map<string, string>();

    if (rest === '' && method === 'GET') return res(200, { full_name: name });

    const contents = /^contents\/(.+)$/.exec(rest);
    if (contents) {
      const file = decodeURIComponent(contents[1]!);
      const current = files.get(file);
      if (method === 'GET')
        return current === undefined
          ? res(404, { message: 'Not Found' })
          : res(200, {
              path: file,
              sha: blobSha(current),
              encoding: 'base64',
              content: b64(current),
            });
      const sha = body?.sha as string | undefined;
      if (current !== undefined && sha !== blobSha(current))
        return res(409, { message: 'sha does not match' });
      if (method === 'PUT') {
        const text = unb64(String(body?.content ?? ''));
        commit(repo, String(body?.message ?? 'update'), (f) =>
          f.set(file, text),
        );
        return res(current === undefined ? 201 : 200, {
          content: { sha: blobSha(text) },
        });
      }
      if (method === 'DELETE') {
        if (current === undefined) return res(404, { message: 'Not Found' });
        commit(repo, String(body?.message ?? 'delete'), (f) => f.delete(file));
        return res(200, {});
      }
    }

    if (rest === 'git/ref/heads/main' && method === 'GET')
      return repo.head
        ? res(200, { object: { sha: repo.head } })
        : res(404, { message: 'Not Found' });
    if (rest === 'git/refs/heads/main') {
      const guarded = opts.protectMain && effective !== 'admin';
      if (method === 'PATCH') {
        if (guarded)
          return res(422, { message: 'Cannot force-push to this branch' });
        const target = String(body?.sha ?? '');
        if (!repo.commits.has(target))
          return res(422, { message: 'Object does not exist' });
        repo.head = target;
        return res(200, { object: { sha: target } });
      }
      if (method === 'DELETE') {
        if (guarded)
          return res(422, { message: 'Cannot delete this protected branch' });
        repo.head = null;
        return res(204);
      }
    }
    if (rest === 'git/refs' && method === 'POST') {
      const target = String(body?.sha ?? '');
      if (body?.ref !== 'refs/heads/main' || !repo.commits.has(target))
        return res(422, { message: 'Invalid ref' });
      if (repo.head) return res(422, { message: 'Reference already exists' });
      repo.head = target;
      return res(201, { object: { sha: target } });
    }
    if (rest === 'git/trees/main' && method === 'GET')
      return res(200, {
        tree: [...files.keys()].sort().map((p) => ({ path: p, type: 'blob' })),
        truncated: false,
      });
    if (rest === 'commits' && method === 'GET') {
      const q = new URLSearchParams(query);
      const per = Number(q.get('per_page') ?? 30);
      const page = Number(q.get('page') ?? 1);
      const chain: Commit[] = [];
      for (let c = head; c; c = c.parent ? repo.commits.get(c.parent)! : null)
        chain.push(c);
      return res(
        200,
        chain.slice((page - 1) * per, page * per).map((c) => ({ sha: c.sha })),
      );
    }
    const cmp = /^compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/.exec(rest);
    if (cmp && method === 'GET') {
      const [, base, tip] = cmp as unknown as [string, string, string];
      if (!repo.commits.has(base) || !repo.commits.has(tip))
        return res(404, { message: 'Not Found' });
      const reaches = (from: string, to: string) => {
        for (let c: string | null = from; c; c = repo.commits.get(c)!.parent)
          if (c === to) return true;
        return false;
      };
      const status =
        base === tip
          ? 'identical'
          : reaches(tip, base)
            ? 'ahead'
            : reaches(base, tip)
              ? 'behind'
              : 'diverged';
      return res(200, { status });
    }
    const one = /^commits\/([0-9a-f]+)$/.exec(rest);
    if (one && method === 'GET') {
      const c = repo.commits.get(one[1]!);
      return c
        ? res(200, {
            sha: c.sha,
            commit: { message: c.message },
            files: c.changed,
          })
        : res(404, { message: 'Not Found' });
    }
    return res(404, { message: 'Not Found' });
  }

  return {
    as: (key) => (method, url, body) =>
      handle(
        input.keys[key],
        method,
        url,
        body as Record<string, unknown> | undefined,
      ),
    file: (repo, path) => {
      const r = repos.get(repo)!;
      return r.head ? r.commits.get(r.head)!.files.get(path) : undefined;
    },
    head: (repo) => repos.get(repo)!.head,
    commitAs: (repo, message, files) => {
      commit(repos.get(repo)!, message, (f) => {
        for (const [p, c] of Object.entries(files)) f.set(p, c);
      });
    },
  };
}
