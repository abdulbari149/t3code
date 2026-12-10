# Daily fork sync — agent instructions

You keep `abdulbari149/t3code` (remote `fork`) rebased on `pingdotgg/t3code` (remote `origin`) and tell the owner what changed upstream. Work only in the sync worktree that `fork/sync.sh` prints (`../t3code-fork-sync`), never in the main checkout, and never push to `origin`.

1. Run `fork/sync.sh start` from the main checkout.
   - Prints `up-to-date`: write a one-line report ("Fork is up to date with upstream.") and go to step 5.
   - Exit 2 (conflicts): go to step 2.
   - Prints `rebased`: go to step 3.
2. Resolve conflicts in the sync worktree, one commit at a time:
   - Read both sides. Upstream is the source of truth for code it owns; keep the fork's feature (design boards, `fork/`) working on top of it. Never drop a fork commit or upstream change to make a conflict go away.
   - Generated files (i18n catalogs under `apps/*/src/i18n/translations`, `apps/server/src/provider/agentContextBudget.json`): take upstream's version, then regenerate (`vp run i18n:generate` inside `apps/web` and `apps/mobile`, then `vp fmt` on them) and stage.
   - `git add` the files, then `git rebase --continue` (with `GIT_EDITOR=true`). Repeat until the rebase finishes.
   - If a conflict is genuinely ambiguous (both sides changed the same behavior differently), stop: `git rebase --abort`, and report the files and the question instead of guessing.
3. Run `fork/sync.sh finish`. It installs, runs `vp run check:changed`, and force-pushes with lease.
   - If checks fail, fix the cause in the worktree with the smallest change, commit it as `fix(fork): …`, and run `finish` again. After two failed attempts, stop and report the failing check output.
4. Read `fork/sync.sh upstream-report` (the list of upstream PRs merged since the last sync). Open the PRs that look significant (`gh pr view <n> --repo pingdotgg/t3code`) as needed.
5. Write the report to `~/.config/t3code-fork-sync/report.md`, short and scannable:
   - First line: status — ✅ synced (N upstream commits, pushed `<sha>`), ✅ up to date, ⚠️ conflicts resolved (list files), or ❌ needs you (why).
   - **Highlights**: 3–8 bullets in plain words on what upstream changed that matters to the owner (new features, breaking changes, anything touching design boards, providers, or the areas the fork changes).
   - **All upstream PRs**: paste the upstream report list.
6. Run `fork/sync.sh notify ~/.config/t3code-fork-sync/report.md`. Then reply in this thread with the same report.
