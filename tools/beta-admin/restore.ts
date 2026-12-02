import { execFileSync } from 'node:child_process';
import { ID } from './testers';

/**
 * Puts `testers/<id>/` of a data-repo working copy back to its state at `commit` (NFR-20, T-B05):
 * files added later are removed, changed and deleted ones come back, file by file. Stages the
 * result; committing is the caller's. Returns the full commit SHA used.
 */
export function restoreTester(dir: string, id: string, commit: string): string {
  if (!ID.test(id)) throw new Error(`Ungültige ID «${id}»`);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', dir, ...args], {
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  let sha: string;
  try {
    sha = git('rev-parse', '--verify', '--quiet', `${commit}^{commit}`);
  } catch {
    throw new Error(`Commit «${commit}» gibt es im Daten-Repo nicht`);
  }
  const folder = `testers/${id}`;
  git('rm', '-r', '-q', '--ignore-unmatch', '--', folder);
  const files = git('ls-tree', '-r', '--name-only', sha, '--', `${folder}/`);
  if (files) git('checkout', sha, '--', folder);
  return sha;
}
