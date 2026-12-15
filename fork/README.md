# abdulbari149/t3code fork

This fork is [T3 Code](https://github.com/pingdotgg/t3code) plus **design boards**: a canvas for designs that you can hand to an agent to build ([docs](../docs/user/design-mode.md)). Every day it is rebased onto upstream `main`.

## Download

Get the installer for your system from **[Releases](https://github.com/abdulbari149/t3code/releases)**. You don't need Node or anything else.

| System                | File                 | Notes                                                                                                        |
| --------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ |
| Windows               | `T3-Code-*.exe`      | The installer is unsigned. If SmartScreen warns, click _More info_ → _Run anyway_.                           |
| macOS (Apple Silicon) | `T3-Code-*.dmg`      | Drag it to Applications, then run `xattr -cr /Applications/T3\ Code*.app` once, because the app is unsigned. |
| Linux                 | `T3-Code-*.AppImage` | `chmod +x T3-Code-*.AppImage && ./T3-Code-*.AppImage`                                                        |

A release only has the platforms that were ticked when it was built. If yours is missing, ask the maintainer for a build, or install from source.

The app updates itself from this fork's releases. Fork builds can't sign in to T3 Connect, which needs upstream's hosted service. Local, LAN, and Tailscale connections all work.

## Install from source

You need [git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org) 22 or newer. The script handles everything else. On Windows, run it in WSL or Git Bash.

```sh
curl -fsSL https://raw.githubusercontent.com/abdulbari149/t3code/main/fork/install.sh | bash
t3code-fork
```

`t3code-fork` starts T3 Code. Open the URL it prints. To update, run the install command again.

| Setting            | Default          | What it is                                                   |
| ------------------ | ---------------- | ------------------------------------------------------------ |
| `T3CODE_DIR`       | `~/t3code-fork`  | Where the source is cloned and built.                        |
| `T3CODE_BIN_DIR`   | `~/.local/bin`   | Where the `t3code-fork` launcher goes. It must be on `PATH`. |
| `T3CODE_HOME`      | `~/.t3code-fork` | Data folder, kept apart from an official T3 Code install.    |
| `T3CODE_FORK_REPO` | this fork        | Repo to clone.                                               |

Set them before the command, for example `curl … | T3CODE_DIR=~/src/t3 bash`. `T3CODE_HOME` is read when `t3code-fork` starts.

> `main` is rebased onto upstream every day, so `git pull` fails on an existing clone. Use the install script, or run `git fetch origin && git reset --hard origin/main`. Keep your own changes on a separate branch. The script refuses to update a clone with uncommitted changes.

## Maintainer guide

### What runs where

| Piece                                                  | Where                            | Job                                                                       |
| ------------------------------------------------------ | -------------------------------- | ------------------------------------------------------------------------- |
| T3 Code scheduled task _Daily fork sync with upstream_ | This machine, daily at 09:00 UTC | Starts a fresh agent session that follows [sync-agent.md](sync-agent.md). |
| [sync.sh](sync.sh)                                     | `../t3code-fork-sync` worktree   | Fetches, rebases, runs checks, pushes, and lists upstream PRs.            |
| [notify.mjs](notify.mjs)                               | called by `sync.sh notify`       | Posts the report to Discord or Slack.                                     |
| [Fork release](../.github/workflows/fork-release.yml)  | GitHub Actions, run by hand      | Builds installers and publishes a prerelease.                             |
| [install.sh](install.sh)                               | the user's machine               | Clones, builds, and installs the `t3code-fork` launcher.                  |

Remotes in the main checkout: `origin` is upstream (`pingdotgg/t3code`, never push to it) and `fork` is this repo.

### Daily sync

Each run does this:

1. `fork/sync.sh start` fetches both remotes and rebases the fork's commits onto upstream `main` in the worktree `../t3code-fork-sync`. The main checkout is never touched.
2. If there are conflicts, the agent resolves them using the upstream PRs that changed each file.
3. `fork/sync.sh finish` runs `vp i` and `vp run check:changed`. If they pass, it force-pushes `main` (and `feat/design-boards`, if it pointed at the same commit) with `--force-with-lease`. A push someone made in the meantime makes the lease fail instead of being overwritten.
4. The agent posts a report to Discord and replies in the T3 Code thread.

**Reading the report.** The first line is the status:

- ✅ **synced** or **up to date**: nothing to do.
- ⚠️ **conflicts resolved**: the agent fixed conflicts itself. **Problems** lists each file, the fork commit, the upstream PRs that caused it, and what the agent did. Skim it. If you disagree with a fix, reply in the thread.
- ❌ **needs you**: the rebase is paused in `../t3code-fork-sync`, and nothing was pushed. **Problems** gives lettered options with a recommendation.

**Answering a ❌.** Open T3 Code → the _Daily fork sync with upstream_ thread for that day and reply, for example "A" or "keep upstream's version and move our handler into the new file". The agent continues the paused rebase, finishes, and posts a new report. Until it is resolved, the next day's run reports the same pause instead of starting over.

**Running a sync now.** In T3 Code, open the scheduled task and choose _Run now_, or ask an agent to run the scheduled task. To do it by hand, follow [sync-agent.md](sync-agent.md) from the main checkout.

### sync.sh commands

Run them from the main checkout. The `vp` binary is at `node_modules/.bin/vp`, so put that on `PATH` first.

| Command                        | What it does                                                                                                |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `fork/sync.sh start`           | Fetch and rebase. Prints `up-to-date` or `rebased`. Exits 2 on conflicts, or if a rebase is already paused. |
| `fork/sync.sh conflicts`       | The fork commit being applied and each conflicted file, with the upstream PRs that changed it.              |
| `fork/sync.sh prs-for <path…>` | Upstream PRs in this sync that touched those paths. Use it when a check fails after the rebase.             |
| `fork/sync.sh finish`          | Install, run `check:changed`, and push with lease. Refuses if a rebase is still in progress.                |
| `fork/sync.sh upstream-report` | Markdown list of every upstream PR in this sync.                                                            |
| `fork/sync.sh notify <file>`   | Post a markdown file to the webhook.                                                                        |

Environment overrides: `FORK_SYNC_UPSTREAM_REMOTE` (`origin`), `FORK_SYNC_FORK_REMOTE` (`fork`), `FORK_SYNC_BRANCH` (`main`), `FORK_SYNC_MIRROR_BRANCHES` (`feat/design-boards`), `FORK_SYNC_WORKTREE`, and `FORK_SYNC_CONFIG_DIR`.

### Config and state

Everything lives in `~/.config/t3code-fork-sync/`, outside the repo:

| File          | What it is                                                                                     |
| ------------- | ---------------------------------------------------------------------------------------------- |
| `env`         | `FORK_SYNC_WEBHOOK_URL=` a Discord or `hooks.slack.com` webhook. Secret, mode 600.             |
| `state.env`   | The fork head, old base, and upstream head of the current run. `finish` uses it for the lease. |
| `upstream.md` | The upstream PR list for the current run.                                                      |
| `report.md`   | The last report the agent posted.                                                              |

To change where reports go, replace the URL in `env`. With no webhook set, `notify` posts nothing and leaves the report in `report.md`.

### Building installers

1. On GitHub, open **Actions → Fork release → Run workflow**.
2. Tick the platforms. Windows is ticked by default. A Windows build takes about 15 minutes.
3. When it finishes, the installers are on a new prerelease named `v<version>-nightly.<date>.<run>`.

It builds from the current `main`, so run it after a sync to ship upstream's latest changes. Windows is cross-built on Linux. The macOS and Linux builds haven't been tried yet; if one fails, its job log in Actions shows why.

### When something goes wrong

| Symptom                            | Fix                                                                                                                                                      |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No report today                    | Check the scheduled task in T3 Code is enabled and look at that day's thread. T3 Code must be running on this machine at 09:00 UTC.                      |
| Every day says a rebase is paused  | A ❌ is waiting for your reply. Answer it in that day's thread, or ask an agent to abort it: `git -C ../t3code-fork-sync rebase --abort`.                |
| Push rejected (stale info / lease) | Someone pushed to the fork's `main` since `start`. Run the sync again; `start` rebases from the new head.                                                |
| Start over cleanly                 | `git -C ../t3code-fork-sync rebase --abort` (if paused), then run the sync again. The worktree is recreated if you delete it with `git worktree remove`. |
