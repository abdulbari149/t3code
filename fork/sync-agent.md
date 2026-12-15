# Daily fork sync — agent instructions

You keep `abdulbari149/t3code` (remote `fork`) rebased on `pingdotgg/t3code` (remote `origin`) and tell the owner what changed upstream. Work only in the sync worktree that `fork/sync.sh` prints (`../t3code-fork-sync`), never in the main checkout, and never push to `origin`.

The owner reads the report on Discord and answers **in this T3 Code thread**. When a message here gives instructions about a stuck sync, the rebase is still paused in the worktree: carry out the instructions from step 2 or 3, then finish the steps and post a new report.

1. Run `fork/sync.sh start` from the main checkout.
   - Prints `up-to-date`: write a one-line report ("Fork is up to date with upstream.") and go to step 5.
   - Exit 2 (conflicts, or a rebase already paused from an earlier run): go to step 2.
   - Prints `rebased`: go to step 3.
2. Resolve conflicts in the sync worktree, one commit at a time. `fork/sync.sh conflicts` lists each conflicted file with the fork commit being applied and the upstream PRs that changed that file in this sync, with links. Read those PRs (`gh pr view <n> --repo pingdotgg/t3code`, plus `--json files,body`) so you know what upstream meant.
   - Upstream is the source of truth for code it owns. Keep the fork's feature (design boards, `fork/`) working on top of it. Never drop a fork commit or an upstream change to make a conflict go away.
   - Generated files (i18n catalogs under `apps/*/src/i18n/translations`, `apps/server/src/provider/agentContextBudget.json`): take upstream's version, regenerate (`vp run i18n:generate` inside `apps/web` and `apps/mobile`, then `vp fmt` on them), and stage.
   - `git add` the files, then run `GIT_EDITOR=true git rebase --continue`. Repeat until the rebase finishes.
   - If a conflict is genuinely ambiguous (both sides changed the same behavior in different ways), **do not abort and do not guess**. Leave the rebase paused, post a ❌ report (step 5), and wait for the owner's reply.
3. Run `fork/sync.sh finish`. It installs, runs `vp run check:changed`, and force-pushes with lease.
   - If checks fail, run `fork/sync.sh prs-for <failing files…>` to find the upstream PRs behind the failure. Fix the cause with the smallest change, commit it as `fix(fork): …`, and run `finish` again. After two failed attempts, post a ❌ report and wait.
4. Read `fork/sync.sh upstream-report`, the list of upstream PRs merged since the last sync. Open the ones that look significant.
5. Write the report to `~/.config/t3code-fork-sync/report.md`. Keep it short and scannable:
   - First line is the status: ✅ synced (N upstream commits, pushed `<sha>`), ✅ up to date, ⚠️ conflicts resolved, or ❌ needs you.
   - For ⚠️ and ❌, add **Problems**. For each conflicted or failing file, give:
     - the file;
     - the fork commit (link `https://github.com/abdulbari149/t3code/commit/<sha>`);
     - every upstream PR that caused it, as a link, with one line on what that PR changed;
     - what you did, or, for ❌, the decision you need, as lettered options (A/B/…) with your recommendation.

     End a ❌ report with: "Reply in T3 Code → _Daily fork sync with upstream_ with A/B or your own instructions."

   - **Highlights**: 3–8 plain-language bullets on what upstream changed that matters to the owner: new features, breaking changes, and anything touching design boards, providers, or the areas the fork changes. Link each PR.
   - **All upstream PRs**: paste the upstream report list.
6. Run `fork/sync.sh notify ~/.config/t3code-fork-sync/report.md`. Then reply in this thread with the same report.

## Where the fork hooks into upstream

Almost all fork code lives in its own `design` files and folders, which upstream never touches. Conflicts and check failures come from the small hooks in upstream-owned files. Re-add these on top of upstream's new shape rather than keeping the old shape:

- **Server RPC and assets**: design board handlers in `apps/server/src/ws.ts` (in the catch-all group since upstream split handlers by domain in #56170), `DesignBoardStore.layer` in `server.ts` and in the test/benchmark layers (`provider/AgentContextBudget.test.ts`, `benchmarks/WireTransferBenchmarkLayers.integration.ts`), the `design-board-assets` tag in `assets/AssetAccess.ts`, plus entries in `auth/RpcAuthorization.ts`, `observability/RpcInstrumentation.ts`, and `mcp/McpHttpServer.ts`.
- **Contracts**: `packages/contracts/src/{rpc,assets,clientRpcPermissions,keybindings,index}.ts`.
- **Web UI**: the right panel (`RightPanelTabs.tsx`, `RightPanelSurfaceContent.tsx`, `useRightPanelActions.ts`, `rightPanelStore.ts`), `CommandPalette.tsx`, shortcuts (`shortcuts/dispatcher.ts`, `lib/keyshortcutClaims.ts`, `useChatShortcuts.ts`, `KeybindingsSettings.logic.ts`), and `lib/imageCompression*.ts`.
- **i18n**: design strings use whatever message API upstream uses now (in 2026-12 it is gt-react's `useMessages()` / `getMessages()`; the old `m()` helper is gone).
- **Generated**: `agentContextBudget.json` grows by the design MCP tools (about 444 bytes). Take upstream's version and re-measure.
