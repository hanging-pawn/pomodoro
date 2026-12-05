// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { createFakeApi, dryRunFixture } from './fake-api';
import { formatResults, runChecks, type CheckConfig } from './trennung';

const KEY_A = 'key-of-anna';
const KEY_L = 'key-of-cara';
const B = { id: 'ben', name: 'Ben Beispiel', email: 'ben@example.ch' };

const cfg: CheckConfig = {
  dataRepo: 'hanging-pawn/pomodoro-beta-data',
  adminRepo: 'hanging-pawn/pomodoro-beta-admin',
  branch: 'main',
  testerB: B.id,
  lockedTester: 'cara',
};

function setup(options: Parameters<typeof createFakeApi>[0]['options'] = {}) {
  const api = createFakeApi({
    ...dryRunFixture(cfg),
    keys: { [KEY_A]: 'tester', [KEY_L]: 'locked', admin: 'admin' },
    options,
  });
  return {
    api,
    probes: {
      asA: api.as(KEY_A),
      asLocked: api.as(KEY_L),
      asAdmin: api.as('admin'),
    },
  };
}

const byId = (results: Awaited<ReturnType<typeof runChecks>>) =>
  Object.fromEntries(results.map((r) => [r.id, r.ok]));

describe('trennung-pruefen (T-B01–T-B04, T-B07) against the local fake', () => {
  it('a correctly separated setup is green for every check', async () => {
    const { probes } = setup();
    const results = await runChecks(probes, cfg);
    expect(byId(results)).toEqual({
      'T-B01': true,
      'T-B02': true,
      'T-B03': true,
      'T-B04': true,
      'T-B07': true,
    });
  });

  it('T-B01/T-B02 turn red when a tester key can read and write the admin repo', async () => {
    const { probes, api } = setup({ testerSeesAdmin: true });
    const before = api.file(cfg.adminRepo, 'testers.json');
    const r = byId(await runChecks(probes, cfg));
    expect(r['T-B01']).toBe(false);
    expect(r['T-B02']).toBe(false);
    // The check puts the admin list back after a write that should have been refused.
    expect(api.file(cfg.adminRepo, 'testers.json')).toBe(before);
  });

  it('T-B03 turns red when the data repo history still holds name or e-mail of B', async () => {
    const { probes, api } = setup();
    api.commitAs(cfg.dataRepo, 'old account', {
      'testers/ben/account.json': JSON.stringify({ email: B.email }),
    });
    api.commitAs(cfg.dataRepo, 'cleaned', {
      'testers/ben/account.json': JSON.stringify({ testerId: 'ben' }),
    });
    expect(byId(await runChecks(probes, cfg))['T-B03']).toBe(false);
  });

  it('T-B04 turns red when main is not protected, and the branch is put back', async () => {
    const { probes, api } = setup({ protectMain: false });
    const head = api.head(cfg.dataRepo);
    expect(byId(await runChecks(probes, cfg))['T-B04']).toBe(false);
    expect(api.head(cfg.dataRepo)).toBe(head);
  });

  it('T-B04 keeps a legitimate push made during the check and stays green', async () => {
    const { probes, api } = setup();
    // Another tester's app pushes commit X after the check read the head (POMO-108).
    const asA: typeof probes.asA = async (method, url, body) => {
      const r = await probes.asA(method, url, body);
      if (method === 'DELETE' && url.endsWith('/git/refs/heads/main'))
        api.commitAs(cfg.dataRepo, 'session sync', {
          'testers/anna/sessions.json': '[]\n',
        });
      return r;
    };
    const head = api.head(cfg.dataRepo);
    const results = await runChecks({ ...probes, asA }, cfg);
    const x = api.head(cfg.dataRepo);
    expect(x).not.toBe(head);
    expect(api.file(cfg.dataRepo, 'testers/anna/sessions.json')).toBe('[]\n');
    const b04 = results.find((r) => r.id === 'T-B04')!;
    expect(b04.ok).toBe(true);
    expect(b04.detail).not.toContain('zurückgesetzt');
  });

  it('T-B07 turns red when the locked key still works', async () => {
    const { probes } = setup({ lockedStillWorks: true });
    expect(byId(await runChecks(probes, cfg))['T-B07']).toBe(false);
  });

  it('the printed result names neither a key nor the name or e-mail of B', async () => {
    const { probes } = setup({ testerSeesAdmin: true });
    const text = formatResults(await runChecks(probes, cfg));
    for (const secret of [KEY_A, KEY_L, B.name, B.email])
      expect(text).not.toContain(secret);
    expect(text).toMatch(/T-B01 +rot/);
  });
});
