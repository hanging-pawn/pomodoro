// @vitest-environment node
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { aggregate } from './aggregate';
import { foreignChanges, testerOfCommit } from './history';
import { toMarkdown } from './render';

function repo() {
  const dir = mkdtempSync(join(tmpdir(), 'beta-history-'));
  const g = (...a: string[]) =>
    execFileSync('git', ['-C', dir, ...a], { encoding: 'utf8' }).trim();
  g('init', '-q', '-b', 'main');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  const put = (path: string, content = 'x\n') => {
    mkdirSync(join(dir, path, '..'), { recursive: true });
    writeFileSync(join(dir, path), content);
  };
  const commit = (message: string) => {
    g('add', '-A');
    g('commit', '-q', '-m', message);
    return g('rev-parse', 'HEAD');
  };
  return { dir, g, put, commit };
}

describe('testerOfCommit: who made a commit (app message ends with the tester id)', () => {
  it.each([
    ['beta: 3 events from anna', 'anna'],
    ['beta: sign-in ben-2', 'ben-2'],
    ['beta: feedback from cara', 'cara'],
    ['beta: devices of anna', 'anna'],
  ])('%s → %s', (message, id) => {
    expect(testerOfCommit(message)).toEqual({ kind: 'tester', id });
  });

  it('beta-admin commits are the admin', () => {
    expect(testerOfCommit('beta-admin: tester add anna')).toEqual({
      kind: 'admin',
    });
  });

  it('anything else is unknown', () => {
    expect(testerOfCommit('Update README.md')).toEqual({ kind: 'unknown' });
  });
});

describe('foreignChanges (T-B06, NFR-20)', () => {
  it('lists a commit made as tester A that changes files under testers/B/, with SHA and path', () => {
    const r = repo();
    r.put('README.md');
    r.put('testers/anna/account.json');
    r.put('testers/ben/account.json');
    r.commit('beta-admin: tester add anna');
    r.put('testers/anna/events/2026-11-14.jsonl');
    r.commit('beta: 1 events from anna');
    r.put('testers/ben/events/2026-11-14.jsonl', 'overwritten\n');
    rmSync(join(r.dir, 'testers/ben/account.json'));
    r.put('testers/anna/sync.jsonl');
    const bad = r.commit('beta: 2 events from anna');

    expect(foreignChanges(r.dir)).toEqual([
      {
        sha: bad,
        author: 'anna',
        paths: [
          'testers/ben/account.json',
          'testers/ben/events/2026-11-14.jsonl',
        ],
      },
    ]);
  });

  it('also lists commits nobody can be attributed to, with every path they touch', () => {
    const r = repo();
    r.put('testers/anna/account.json');
    r.commit('beta-admin: tester add anna');
    r.put('testers/anna/account.json', 'changed\n');
    const odd = r.commit('Update account.json');
    expect(foreignChanges(r.dir)).toEqual([
      { sha: odd, author: null, paths: ['testers/anna/account.json'] },
    ]);
  });

  it('the report shows the section Fremdänderungen with SHA and path', () => {
    const md = toMarkdown(aggregate([]), '2026-12-02', [
      {
        sha: 'abc1234def',
        author: 'anna',
        paths: ['testers/ben/sync.jsonl'],
      },
    ]);
    expect(md).toContain('## Fremdänderungen');
    expect(md).toMatch(/abc1234def.*anna.*testers\/ben\/sync\.jsonl/);
  });

  it('the report says so when there are no foreign changes', () => {
    expect(toMarkdown(aggregate([]), '2026-12-02', [])).toMatch(
      /## Fremdänderungen\n\nNone\./,
    );
  });
});
