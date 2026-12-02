# beta-report

Evaluation report for the pomo.pomo beta (FR-504): reads every tester folder of the private data repo and writes a Markdown and a CSV report with usage days, pomodoros, abort rate per mode, plan fulfilment, redemptions and features used, per tester and in total.

```bash
npm run beta-report                      # full clones of the data repo and the admin repo via gh, writes to the vault
npm run beta-report -- --dir <data working copy> --admin-dir <admin working copy> --out <folder> --date 2026-12-01
```

Output defaults to the vault folder `Projekte/Pomodoro/06_Auswertung/` (created if missing), files `<date>_Auswertung_Beta.md` and `.csv`. The tool only reads and never pushes.

- **Locked testers (FR-507):** lock dates come from `testers.json` of the admin repo (`hanging-pawn/pomodoro-beta-admin`); a locked tester's events at or after the lock date are not counted.
- **Fremdänderungen (NFR-20, T-B06):** the Markdown report lists every commit of the data repo that changes files outside the folder of the tester who made it, with SHA and path. Attribution: all tester keys commit through the same GitHub account, so the app ends every commit message with the tester id (`beta: 3 events from anna`, `beta: sign-in anna`, `beta: devices of anna`, `beta: feedback from anna`); `beta-admin: …` commits are the admin and are skipped; a commit with any other message is listed with all its paths as `unknown`. Undo with `npm run beta-admin -- tester restore <id> --bis <commit>`. Needs the full history, so `--dir` must be a full clone. Metric definitions are at the top of each Markdown report. `npx vitest run tools/beta-report` runs the tests (fixture with three testers).
