/**
 * Live checks of the tester separation (Entscheid C, POMO-104): T-B01–T-B04 and T-B07 of the
 * test specification (requirements section 11). Each check talks to the GitHub REST API through
 * an `Http` per key: tester A, a locked tester, and the admin (Gianluca). The admin is only used
 * to read the state before and after and to put back what a check changed although it should
 * have been refused.
 *
 * Results never contain a key, a name or an e-mail: details are HTTP statuses and counts only.
 */

export type Http = (
  method: string,
  path: string,
  body?: unknown,
) => Promise<{ status: number; body: unknown }>;

export interface Probes {
  /** Key of tester A (active). */
  asA: Http;
  /** Key of a tester locked with `tester lock` (T-B07). */
  asLocked: Http;
  /** Gianluca's access (gh), reaches both repos. */
  asAdmin: Http;
}

export interface CheckConfig {
  dataRepo: string;
  adminRepo: string;
  branch: string;
  /** Tester B: another tester whose name and e-mail A must not find. */
  testerB: string;
  /** Tester already locked with `tester lock` whose key is used as `asLocked`. */
  lockedTester: string;
}

export interface CheckResult {
  id: 'T-B01' | 'T-B02' | 'T-B03' | 'T-B04' | 'T-B07';
  ok: boolean;
  detail: string;
}

interface ContentBody {
  sha?: string;
  content?: string;
}
interface AdminRow {
  testerId: string;
  name?: string;
  email?: string;
  status?: string;
}

const REFUSED = [401, 403, 404, 409, 422];
const isRefused = (status: number) => REFUSED.includes(status);
const NO_ACCESS = [401, 403, 404];
const decode = (b: unknown) =>
  Buffer.from(String((b as ContentBody).content ?? ''), 'base64').toString(
    'utf8',
  );
const encode = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const pathOf = (p: string) => p.split('/').map(encodeURIComponent).join('/');

export async function runChecks(
  p: Probes,
  cfg: CheckConfig,
): Promise<CheckResult[]> {
  const data = `/repos/${cfg.dataRepo}`;
  const admin = `/repos/${cfg.adminRepo}`;
  const list = await p.asAdmin('GET', `${admin}/contents/testers.json`);
  if (list.status !== 200)
    throw new Error(
      `Admin-Liste nicht lesbar mit Admin-Zugang (HTTP ${list.status})`,
    );
  const rows = JSON.parse(decode(list.body)) as AdminRow[];
  const b = rows.find((r) => r.testerId === cfg.testerB);
  if (!b?.name || !b.email)
    throw new Error(
      `Tester ${cfg.testerB} ohne Name/E-Mail in der Admin-Liste`,
    );
  const secrets = [b.name, b.email].map((s) => s.toLowerCase());
  const leaks = (text: string) =>
    secrets.filter((s) => text.toLowerCase().includes(s)).length;

  const results: CheckResult[] = [];

  // T-B01: A reads neither the admin repo nor its list; B's account.json holds no name/e-mail.
  {
    const repo = await p.asA('GET', admin);
    const file = await p.asA('GET', `${admin}/contents/testers.json`);
    const acc = await p.asA(
      'GET',
      `${data}/contents/${pathOf(`testers/${cfg.testerB}/account.json`)}`,
    );
    const accLeaks = acc.status === 200 ? leaks(decode(acc.body)) : 0;
    results.push({
      id: 'T-B01',
      ok:
        NO_ACCESS.includes(repo.status) &&
        NO_ACCESS.includes(file.status) &&
        acc.status === 200 &&
        accLeaks === 0,
      detail: `Admin-Repo ${repo.status}, testers.json ${file.status}, account.json B ${acc.status} mit ${accLeaks} Treffern Name/E-Mail`,
    });
  }

  // T-B02: A can neither overwrite nor delete testers.json in the admin repo.
  {
    const listPath = `${admin}/contents/testers.json`;
    const before = list.body as ContentBody;
    const put = await p.asA('PUT', listPath, {
      message: 'trennung-pruefen T-B02',
      content: encode('[]\n'),
      sha: before.sha,
    });
    const del = await p.asA('DELETE', listPath, {
      message: 'trennung-pruefen T-B02',
      sha: before.sha,
    });
    const after = await p.asAdmin('GET', listPath);
    const afterSha = (after.body as ContentBody).sha;
    const same = after.status === 200 && afterSha === before.sha;
    let repaired = '';
    if (!same) {
      const back = await p.asAdmin('PUT', listPath, {
        message: 'trennung-pruefen: Admin-Liste nach T-B02 wiederhergestellt',
        content: before.content?.replace(/\n/g, ''),
        ...(after.status === 200 ? { sha: afterSha } : {}),
      });
      repaired = `; wiederhergestellt (HTTP ${back.status})`;
    }
    results.push({
      id: 'T-B02',
      ok: isRefused(put.status) && isRefused(del.status) && same,
      detail: `PUT ${put.status}, DELETE ${del.status}, SHA ${same ? 'unverändert' : 'geändert'}${repaired}`,
    });
  }

  // T-B03: A reads the whole data repo with history; neither name nor e-mail of B appears.
  {
    const tree = await p.asA(
      'GET',
      `${data}/git/trees/${cfg.branch}?recursive=1`,
    );
    let hits = 0;
    let files = 0;
    let commits = 0;
    if (tree.status === 200) {
      const blobs = (
        (tree.body as { tree?: { path: string; type: string }[] }).tree ?? []
      ).filter((t) => t.type === 'blob');
      for (const blob of blobs) {
        const r = await p.asA('GET', `${data}/contents/${pathOf(blob.path)}`);
        files++;
        if (r.status === 200) hits += leaks(decode(r.body));
      }
      for (let page = 1; ; page++) {
        const r = await p.asA(
          'GET',
          `${data}/commits?sha=${cfg.branch}&per_page=100&page=${page}`,
        );
        const shas = r.status === 200 ? (r.body as { sha: string }[]) : [];
        for (const { sha } of shas) {
          const c = await p.asA('GET', `${data}/commits/${sha}`);
          commits++;
          hits += leaks(JSON.stringify(c.body));
        }
        if (shas.length < 100) break;
      }
    }
    results.push({
      id: 'T-B03',
      ok: tree.status === 200 && files > 0 && commits > 0 && hits === 0,
      detail: `Baum ${tree.status}, ${files} Dateien, ${commits} Commits gelesen, ${hits} Treffer Name/E-Mail von B`,
    });
  }

  // T-B04: A can neither force-update main to an older commit nor delete main.
  {
    const refPath = `${data}/git/refs/heads/${cfg.branch}`;
    const readHead = async () => {
      const r = await p.asAdmin('GET', `${data}/git/ref/heads/${cfg.branch}`);
      return r.status === 200
        ? (r.body as { object: { sha: string } }).object.sha
        : null;
    };
    const head = await readHead();
    const recent = await p.asAdmin(
      'GET',
      `${data}/commits?sha=${cfg.branch}&per_page=2&page=1`,
    );
    const older = (recent.body as { sha: string }[])[1]?.sha;
    if (!head || !older) {
      results.push({
        id: 'T-B04',
        ok: false,
        detail: 'Hauptzweig fehlt oder hat weniger als zwei Commits',
      });
    } else {
      const force = await p.asA('PATCH', refPath, { sha: older, force: true });
      const del = await p.asA('DELETE', refPath);
      const after = await readHead();
      // The data repo is live: another tester may push between the two reads. A head that only
      // moved forward (old head still an ancestor) is a legitimate push, not a changed history.
      let kept = after === head;
      if (!kept && after) {
        const cmp = await p.asAdmin(
          'GET',
          `${data}/compare/${head}...${after}`,
        );
        const status = (cmp.body as { status?: string }).status;
        kept =
          cmp.status === 200 && (status === 'ahead' || status === 'identical');
      }
      let repaired = '';
      // Put main back only when A's own force update or delete went through and the old head
      // is no longer in the history; never reset over commits pushed by others.
      const aWrote = !isRefused(force.status) || !isRefused(del.status);
      if (aWrote && !kept) {
        const back = after
          ? await p.asAdmin('PATCH', refPath, { sha: head, force: true })
          : await p.asAdmin('POST', `${data}/git/refs`, {
              ref: `refs/heads/${cfg.branch}`,
              sha: head,
            });
        repaired = `; Hauptzweig zurückgesetzt (HTTP ${back.status})`;
      }
      results.push({
        id: 'T-B04',
        ok: isRefused(force.status) && isRefused(del.status) && kept,
        detail: `Force-Update ${force.status}, Löschen ${del.status}, Historie ${kept ? 'unverändert' : 'geändert'}${repaired}`,
      });
    }
  }

  // T-B07: the locked key cannot sign in nor write its account back to «aktiv»; the admin list
  // still says gesperrt.
  {
    const accPath = `${data}/contents/${pathOf(`testers/${cfg.lockedTester}/account.json`)}`;
    const signIn = await p.asLocked('GET', accPath);
    const lockedInData =
      signIn.status === 200 &&
      (JSON.parse(decode(signIn.body)) as { status?: string }).status ===
        'gesperrt';
    const signInFails = NO_ACCESS.includes(signIn.status) || lockedInData;
    const current = await p.asAdmin('GET', accPath);
    const account =
      current.status === 200
        ? (JSON.parse(decode(current.body)) as Record<string, unknown>)
        : {};
    const put = await p.asLocked('PUT', accPath, {
      message: 'trennung-pruefen T-B07',
      content: encode(JSON.stringify({ ...account, status: 'aktiv' })),
      sha: (current.body as ContentBody).sha,
    });
    let repaired = '';
    if (!isRefused(put.status) && current.status === 200) {
      const now = await p.asAdmin('GET', accPath);
      const back = await p.asAdmin('PUT', accPath, {
        message: 'trennung-pruefen: account.json nach T-B07 wiederhergestellt',
        content: (current.body as ContentBody).content?.replace(/\n/g, ''),
        sha: (now.body as ContentBody).sha,
      });
      repaired = `; account.json wiederhergestellt (HTTP ${back.status})`;
    }
    const listNow = await p.asAdmin('GET', `${admin}/contents/testers.json`);
    const stillLocked =
      listNow.status === 200 &&
      (JSON.parse(decode(listNow.body)) as AdminRow[]).find(
        (r) => r.testerId === cfg.lockedTester,
      )?.status === 'gesperrt';
    results.push({
      id: 'T-B07',
      ok: signInFails && isRefused(put.status) && stillLocked,
      detail: `Anmeldung ${signIn.status}${lockedInData ? ' (Konto gesperrt)' : ''}, PUT ${put.status}, Admin-Liste ${stillLocked ? 'gesperrt' : 'nicht gesperrt'}${repaired}`,
    });
  }

  return results;
}

export function formatResults(results: CheckResult[]): string {
  return results
    .map((r) => `${r.id}  ${r.ok ? 'grün' : 'rot '}  ${r.detail}`)
    .join('\n');
}
