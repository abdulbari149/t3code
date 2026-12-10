#!/usr/bin/env bash
# Install or update this fork of T3 Code from source.
#   curl -fsSL https://raw.githubusercontent.com/abdulbari149/t3code/main/fork/install.sh | bash
# Re-run it to update. Options (env): T3CODE_DIR (default ~/t3code-fork), T3CODE_FORK_REPO.
set -euo pipefail

REPO=${T3CODE_FORK_REPO:-https://github.com/abdulbari149/t3code.git}
DIR=${T3CODE_DIR:-$HOME/t3code-fork}

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

command -v git >/dev/null || fail "git is required"
if ! command -v vp >/dev/null; then
  say "Installing Vite+ (vp), which also provides the pinned Node version"
  curl -fsSL https://vite.plus | bash
  export PATH="$HOME/.vite-plus/bin:$PATH"
  command -v vp >/dev/null || fail "vp is installed but not on PATH; open a new shell and re-run"
fi

if [[ -d "$DIR/.git" ]]; then
  say "Updating $DIR"
  [[ -z $(git -C "$DIR" status --porcelain --untracked-files=no) ]] ||
    fail "$DIR has local changes; commit or stash them first"
  # main is rebased onto upstream daily, so update by reset instead of pull.
  git -C "$DIR" fetch --quiet origin main
  git -C "$DIR" checkout --quiet main
  git -C "$DIR" reset --quiet --hard origin/main
else
  say "Cloning $REPO into $DIR"
  git clone --quiet -c core.longpaths=true --branch main "$REPO" "$DIR"
fi

cd "$DIR"
say "Installing dependencies"
vp i
say "Building"
vp run build:desktop

cat <<EOF

Done. Start the T3 Code server and open the URL it prints:

  cd $DIR && node apps/server/dist/bin.mjs

Or run the desktop app in dev mode:  cd $DIR && vp run dev:desktop
Update later by running the same install command again.
EOF
