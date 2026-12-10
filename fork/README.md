# abdulbari149/t3code fork

This fork is [T3 Code](https://github.com/pingdotgg/t3code) plus **design boards**: a canvas for designs that you can hand to an agent to build ([docs](../docs/user/design-mode.md)). Every day it is rebased onto upstream `main`.

## Install

Needs git. The script installs [Vite+](https://viteplus.dev) (`vp`) if you don't have it.

```sh
curl -fsSL https://raw.githubusercontent.com/abdulbari149/t3code/main/fork/install.sh | bash
cd ~/t3code-fork && node apps/server/dist/bin.mjs
```

Open the URL it prints. To update, run the same install command again.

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
