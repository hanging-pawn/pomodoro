import { spawnSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { DEFAULT_ADMIN_REPO, DEFAULT_REPO } from './cli';
import { createFakeApi, dryRunFixture } from './fake-api';
import {
  formatResults,
  runChecks,
  type CheckConfig,
  type Http,
  type Probes,
} from './trennung';

/**
 * trennung-pruefen: runs T-B01–T-B04 and T-B07 (Entscheid C) live against the beta repos.
 *
 *   BETA_KEY_A=… BETA_KEY_GESPERRT=… npm run trennung-pruefen -- --tester-b <id> --gesperrt <id>
 *   npm run trennung-pruefen -- --dry-run
 *
 * The two tester keys come only from the environment; they are never printed or written. The
 * admin side uses the gh login (`gh api`). `--dry-run` runs the same checks against a local fake
 * of the GitHub API with a fixture and needs neither keys nor network.
 */
const API = 'https://api.github.com';

function viaToken(token: string): Http {
  return async (method, path, body) => {
    const r = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: unknown = text;
    try {
      json = JSON.parse(text);
    } catch {
      // Not JSON (e.g. 204): keep the text.
    }
    return { status: r.status, body: json };
  };
}

/** Admin access through the gh CLI login; the token never passes through this process. */
const viaGh: Http = async (method, path, body) => {
  const r = spawnSync(
    'gh',
    [
      'api',
      '--include',
      '--method',
      method,
      path.replace(/^\//, ''),
      '--input',
      '-',
    ],
    { input: body === undefined ? '' : JSON.stringify(body), encoding: 'utf8' },
  );
  const out = r.stdout ?? '';
  const status = Number(/^HTTP\/[\d.]+ (\d{3})/m.exec(out)?.[1] ?? 0);
  const split =
    out.indexOf('\r\n\r\n') >= 0
      ? out.indexOf('\r\n\r\n') + 4
      : out.indexOf('\n\n') + 2;
  const text = out.slice(split).trim();
  let json: unknown = text;
  try {
    json = JSON.parse(text);
  } catch {
    // Empty body.
  }
  if (!status) throw new Error(`gh api ${method} ${path} fehlgeschlagen`);
  return { status, body: json };
};

async function main() {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      'data-repo': { type: 'string', default: DEFAULT_REPO },
      'admin-repo': { type: 'string', default: DEFAULT_ADMIN_REPO },
      branch: { type: 'string', default: 'main' },
      'tester-b': { type: 'string' },
      gesperrt: { type: 'string' },
    },
  });
  const cfg: CheckConfig = {
    dataRepo: values['data-repo']!,
    adminRepo: values['admin-repo']!,
    branch: values.branch!,
    testerB: values['tester-b'] ?? (values['dry-run'] ? 'ben' : ''),
    lockedTester: values.gesperrt ?? (values['dry-run'] ? 'cara' : ''),
  };
  if (!cfg.testerB || !cfg.lockedTester)
    throw new Error('--tester-b <id> und --gesperrt <id> fehlen');

  let probes: Probes;
  if (values['dry-run']) {
    const api = createFakeApi({
      ...dryRunFixture(cfg),
      adminRepo: cfg.adminRepo,
      keys: { a: 'tester', locked: 'locked', admin: 'admin' },
    });
    probes = {
      asA: api.as('a'),
      asLocked: api.as('locked'),
      asAdmin: api.as('admin'),
    };
    console.log(
      'Trockenlauf gegen lokale Fixture (kein Netz, keine Schlüssel)',
    );
  } else {
    const a = process.env.BETA_KEY_A;
    const locked = process.env.BETA_KEY_GESPERRT;
    if (!a || !locked)
      throw new Error(
        'Umgebungsvariablen BETA_KEY_A und BETA_KEY_GESPERRT fehlen',
      );
    probes = { asA: viaToken(a), asLocked: viaToken(locked), asAdmin: viaGh };
  }
  const results = await runChecks(probes, cfg);
  console.log(formatResults(results));
  if (results.some((r) => !r.ok)) process.exitCode = 1;
}

main().catch((e: unknown) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});
