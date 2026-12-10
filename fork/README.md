# abdulbari149/t3code fork

This fork is [T3 Code](https://github.com/pingdotgg/t3code) plus **design boards**: a canvas for designs that you can hand to an agent to build ([docs](../docs/user/design-mode.md)). Every day it is rebased onto upstream `main`.

## Download

Get the installer for your system from **[Releases](https://github.com/abdulbari149/t3code/releases)**. You don't need Node or anything else.

| System                | File                 | Notes                                                                                                        |
| --------------------- | -------------------- | ------------------------------------------------------------------------------------------------------------ |
| Windows               | `T3-Code-*.exe`      | The installer is unsigned. If SmartScreen warns, click _More info_ → _Run anyway_.                           |
| macOS (Apple Silicon) | `T3-Code-*.dmg`      | Drag it to Applications, then run `xattr -cr /Applications/T3\ Code*.app` once, because the app is unsigned. |
| Linux                 | `.AppImage` / `.deb` | `chmod +x T3-Code-*.AppImage && ./T3-Code-*.AppImage`, or `sudo apt install ./T3-Code-*.deb`.                |

The app updates itself from this fork's releases. Builds come from the [Fork release](../.github/workflows/fork-release.yml) workflow. The maintainer runs it from the Actions tab (**Run workflow**) and ticks the platforms to build.

Fork builds can't sign in to T3 Connect, which needs upstream's hosted service. Local, LAN, and Tailscale connections all work.

## Install from source

You need [git](https://git-scm.com/downloads) and [Node.js](https://nodejs.org) 22 or newer. The script handles everything else. On Windows, run it in WSL or Git Bash.

```sh
curl -fsSL https://raw.githubusercontent.com/abdulbari149/t3code/main/fork/install.sh | bash
t3code-fork
```

`t3code-fork` starts T3 Code. Open the URL it prints. Its data lives in `~/.t3code-fork`, separate from any official T3 Code install. To update, run the install command again.

> `main` is rebased onto upstream every day, so `git pull` fails on an existing clone. Use the install script, or run `git fetch origin && git reset --hard origin/main`. Keep your own changes on a separate branch.

## Daily upstream sync (maintainer)

A T3 Code scheduled task runs once a day and follows [sync-agent.md](sync-agent.md):

1. `fork/sync.sh start` fetches upstream and rebases the fork's `main` in the worktree `../t3code-fork-sync`.
2. If there are conflicts, the agent resolves them.
3. `fork/sync.sh finish` runs `vp run check:changed` and force-pushes `main` (and `feat/design-boards`, if it pointed at the same commit) using `--force-with-lease`.
4. The agent posts a summary of the upstream PRs to Discord or Slack, using [notify.mjs](notify.mjs).

Config lives in `~/.config/t3code-fork-sync/env`, outside the repo:

```sh
FORK_SYNC_WEBHOOK_URL=https://discord.com/api/webhooks/...   # or a hooks.slack.com URL
```
