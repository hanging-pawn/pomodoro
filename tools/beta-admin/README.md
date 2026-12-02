# beta-admin

Admin CLI for the pomo.pomo beta (FR-503, NFR-19, NFR-20, FR-507): add, list, lock and restore testers. It works on two repos (Entscheid C, POMO-104):

| Repo | Who can reach it | What is in it |
| --- | --- | --- |
| `hanging-pawn/pomodoro-beta-data` (data repo, private) | Gianluca and **every tester key** (read and write) | `README.md`, `testers/<id>/account.json` (no name, no e-mail) and the testers' data |
| `hanging-pawn/pomodoro-beta-admin` (admin repo, private) | **only Gianluca**; no tester token is ever given access | `README.md`, `testers.json`: id, name, e-mail, token expiry, status, lock date |

Every tester key can read, overwrite and delete every tester folder in the data repo. That is an accepted residual risk (NFR-16); it is covered by the git history (`tester restore`) and by the report section «Fremdänderungen» (`tools/beta-report`). The app tells the testers so (FR-508).

The tool never stores a token.

## Prerequisites

- `npm install` in this repo (brings `tsx`).
- `gh auth login` with access to both repos; git pushes use the `gh` credentials (`gh auth setup-git` once).
- The admin repo exists (private). Tester tokens are fine-grained tokens with only «Contents: read/write» on the **data repo**; never select the admin repo for a tester token.

## Usage

```bash
npm run beta-admin -- tester add --id anna --name "Anna Muster" --email anna@example.com --lang de --token-expiry 2027-02-13
npm run beta-admin -- tester list
npm run beta-admin -- tester lock --id anna
npm run beta-admin -- tester restore anna --bis <commit>
```

Without `--dir` / `--admin-dir` the tool clones the repos with `gh repo clone` into a temporary folder, makes the change, commits (`beta-admin: …`) and pushes. Options:

| Option | Effect |
| --- | --- |
| `--dir <path>` | Existing working copy of the data repo (pulled first if it has a remote). |
| `--admin-dir <path>` | Existing working copy of the admin repo (pulled first if it has a remote). |
| `--repo <owner/name>` | Other data repo (default `hanging-pawn/pomodoro-beta-data`). |
| `--admin-repo <owner/name>` | Other admin repo (default `hanging-pawn/pomodoro-beta-admin`). |
| `--no-push` | Commit locally only. |

`tester add` and `tester lock` initialise empty repos on first use (README, `testers/` in the data repo; README, `testers.json` in the admin repo).

## What is written

- Data repo, `testers/<id>/account.json`: tester ID, language, status, created at; `lastLogin`, `device`, `appVersion` stay `null` until the app fills them (FR-502). Never a name or an e-mail.
- Admin repo, `testers.json`: one row per tester with ID, name, e-mail, token expiry, status, created at, lock date (`lockedAt`, `null` while active).

## Locking (FR-507)

`tester lock` sets `status: gesperrt` and `lockedAt` in `testers.json` of the admin repo and prints the reminder to revoke the tester's token on GitHub (Settings → Developer settings → Fine-grained tokens). Locking does not revoke the token by itself; the revoke is what stops access. The status in the admin list counts: the evaluation (`tools/beta-report`) does not count a locked tester's events from the lock date on. The status is mirrored into `account.json` only as a hint for the app (it shows «account locked»); a tester could change that copy, which changes nothing.

## Self-registered testers

Testers can create their account in the app («New account», POMO-85). Since POMO-106 the app asks for neither name nor e-mail: such an account is only `testers/<id>/account.json` (with `selfRegistered: true`). `tester list` shows it with origin `App` and without name. To record name, e-mail and token expiry, run `tester add` with the same id: it adds the row to the admin list and leaves `account.json` as it is. `tester lock` works for it too and adds it to the admin list.

## Restore (NFR-20, T-B05)

Every change in the data repo stays in its git history; force pushes and deleting `main` must be blocked for tester keys (branch protection / ruleset on `main`, checked by `trennung-pruefen`, T-B04).

```bash
git -C <data working copy> log --oneline -- testers/anna     # find the last good commit
npm run beta-admin -- tester restore anna --bis <commit>
```

`tester restore` puts `testers/<id>/` back to that commit file by file: files added later are removed, changed and deleted files come back. It commits `beta-admin: tester restore <id> --bis <commit>` and pushes. Which commits to undo is listed in the report section «Fremdänderungen» (`npm run beta-report`).

## trennung-pruefen (T-B01–T-B04, T-B07)

Checks the separation live against GitHub with two tester keys:

```bash
npm run trennung-pruefen -- --dry-run
BETA_KEY_A=<key of tester A> BETA_KEY_GESPERRT=<key of a locked tester> npm run trennung-pruefen -- --tester-b <id of another tester> --gesperrt <id of the locked tester>
```

- `--dry-run` runs every check against a local fake of the GitHub API (fixture with three testers); no keys, no network.
- The live run reads the keys only from the environment and never prints or stores them; the admin side (state before and after) uses the `gh` login. Output is one line per test with HTTP statuses and counts, no names, no e-mails. Exit code 1 if a check is red.
- T-B01: key A gets 403/404 on the admin repo and on `testers.json`; B's `account.json` holds neither name nor e-mail.
- T-B02: key A cannot overwrite or delete `testers.json` (SHA compared with the admin login).
- T-B03: key A reads the whole data repo, every file and every commit with its diff; name and e-mail of B appear nowhere.
- T-B04: key A cannot force-update `main` to an older commit nor delete it.
- T-B07: the locked key cannot sign in nor write `account.json` back to `aktiv`; the admin list still says `gesperrt`.
- If a write goes through that should have been refused, the check marks it red and puts the previous state back with the admin login (admin list, `main`, `account.json`).

Run it after setting up the admin repo, the branch protection and a locked test tester (manual ticket for Gianluca).

## Migration from the single data repo

Before POMO-106 the list lived in the data repo (`admin/testers.json`) and `account.json` carried name and e-mail. Steps (Gianluca; the tool warns while `admin/testers.json` is still in the data repo):

1. Create the private repo `hanging-pawn/pomodoro-beta-admin` (no tester token gets access to it).
2. Copy the list over and add the new field:
   ```bash
   gh repo clone hanging-pawn/pomodoro-beta-data /tmp/beta-data
   gh repo clone hanging-pawn/pomodoro-beta-admin /tmp/beta-admin
   cp /tmp/beta-data/admin/testers.json /tmp/beta-admin/testers.json
   ```
   Rows without `lockedAt` count as `null`; for a tester that is already `gesperrt`, add the lock date by hand.
3. Remove name and e-mail from the data repo: delete `admin/` and the `name` / `email` fields from every `testers/<id>/account.json`, commit and push. (The app also drops them on the tester's next sign-in.)
4. Check with `npm run beta-admin -- tester list` (no migration warning) and `grep -r "<name or e-mail>" /tmp/beta-data --exclude-dir=.git` (0 hits).
5. **History clean-up (not done by the tool):** the old commits of the data repo still contain name and e-mail of the probe tester, and T-B03 searches the history. Either rewrite the history (e.g. `git filter-repo` removing `admin/testers.json` and the two fields, then force-push once with branch protection briefly lifted by Gianluca), or delete and recreate the data repo with only the current files. Both are irreversible and are Gianluca's decision; afterwards re-issue the tester tokens if the repo was recreated, then run `trennung-pruefen`.

## Tests

`npx vitest run tools/beta-admin` runs against temporary local git repos and the local API fake, never against GitHub.
