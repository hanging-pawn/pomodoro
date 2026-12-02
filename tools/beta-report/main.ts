import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { aggregate } from './aggregate';
import { foreignChanges } from './history';
import { loadLocks, loadTesters } from './load';
import { writeReport } from './write';

const DEFAULT_REPO = 'hanging-pawn/pomodoro-beta-data';
const DEFAULT_ADMIN_REPO = 'hanging-pawn/pomodoro-beta-admin';
const VAULT_OUT = join(
  homedir(),
  'Library/Mobile Documents/iCloud~md~obsidian/Documents/Projekte/Pomodoro/06_Auswertung',
);

/** Full clone (the foreign-change check reads the whole history). */
function clone(repo: string, prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  execFileSync('gh', ['repo', 'clone', repo, dir, '--', '-q'], {
    stdio: 'inherit',
  });
  return dir;
}

try {
  const { values } = parseArgs({
    options: {
      dir: { type: 'string' },
      'admin-dir': { type: 'string' },
      repo: { type: 'string', default: DEFAULT_REPO },
      'admin-repo': { type: 'string', default: DEFAULT_ADMIN_REPO },
      out: { type: 'string', default: VAULT_OUT },
      date: { type: 'string', default: new Date().toISOString().slice(0, 10) },
    },
  });
  const dir = values.dir ?? clone(values.repo!, 'pomo-beta-data-');
  const admin =
    values['admin-dir'] ?? clone(values['admin-repo']!, 'pomo-beta-admin-');
  const report = aggregate(loadTesters(dir), { lockedAt: loadLocks(admin) });
  for (const file of writeReport(
    report,
    values.out!,
    values.date!,
    foreignChanges(dir),
  ))
    console.log(file);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
