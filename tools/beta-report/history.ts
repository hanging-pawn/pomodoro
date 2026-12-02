import { execFileSync } from 'node:child_process';

/**
 * Foreign changes in the beta data repo (NFR-20, T-B06): commits that touch files outside the
 * folder of the tester who made them.
 *
 * Attribution: all tester keys commit through the same GitHub account, so the git author says
 * nothing. The app writes every commit message as `beta: … <tester-id>` (sign-in, events,
 * devices, feedback); the admin tool writes `beta-admin: …`. A commit with any other message
 * cannot be attributed and is listed with every path it touches.
 */
export type CommitAuthor =
  | { kind: 'tester'; id: string }
  | { kind: 'admin' }
  | { kind: 'unknown' };

export interface ForeignChange {
  sha: string;
  /** Tester id from the commit message, null if the commit cannot be attributed. */
  author: string | null;
  paths: string[];
}

const APP_MESSAGE = /^beta: .*?\b([a-z0-9][a-z0-9-]{1,31})$/;

export function testerOfCommit(message: string): CommitAuthor {
  if (message.startsWith('beta-admin:')) return { kind: 'admin' };
  const m = APP_MESSAGE.exec(message.trim());
  return m ? { kind: 'tester', id: m[1]! } : { kind: 'unknown' };
}

/** Reads the full history of a working copy (needs a full clone, not a shallow one). */
export function foreignChanges(dir: string): ForeignChange[] {
  const log = execFileSync(
    'git',
    [
      '-C',
      dir,
      'log',
      '--reverse',
      '--no-renames',
      '--name-only',
      '--format=%x00%H%x09%s',
    ],
    { encoding: 'utf8', stdio: 'pipe', maxBuffer: 256 * 1024 * 1024 },
  );
  const out: ForeignChange[] = [];
  for (const block of log.split('\0').filter((b) => b.trim())) {
    const [head = '', ...rest] = block.split('\n');
    const tab = head.indexOf('\t');
    const sha = head.slice(0, tab);
    const author = testerOfCommit(head.slice(tab + 1));
    if (author.kind === 'admin') continue;
    const paths = rest.filter((p) => p.trim()).sort();
    const own = author.kind === 'tester' ? `testers/${author.id}/` : null;
    const foreign = own ? paths.filter((p) => !p.startsWith(own)) : paths;
    if (foreign.length)
      out.push({
        sha,
        author: author.kind === 'tester' ? author.id : null,
        paths: foreign,
      });
  }
  return out;
}
