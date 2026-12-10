#!/usr/bin/env bash
# Install or update this fork of T3 Code from source. Needs git and Node.js 22+.
#   curl -fsSL https://raw.githubusercontent.com/abdulbari149/t3code/main/fork/install.sh | bash
# Re-run to update. Then start it with: t3code-fork
# Options (env): T3CODE_DIR (default ~/t3code-fork), T3CODE_FORK_REPO, T3CODE_BIN_DIR (default ~/.local/bin).
set -euo pipefail

REPO=${T3CODE_FORK_REPO:-https://github.com/abdulbari149/t3code.git}
DIR=${T3CODE_DIR:-$HOME/t3code-fork}
BIN_DIR=${T3CODE_BIN_DIR:-$HOME/.local/bin}

say() { printf '\033[1m==>\033[0m %s\n' "$*"; }
fail() {
  printf '\033[31merror:\033[0m %s\n' "$*" >&2
  exit 1
}

command -v git >/dev/null || fail "git is required: https://git-scm.com/downloads"
command -v node >/dev/null || fail "Node.js 22 or newer is required: https://nodejs.org"
node_major=$(node -p 'process.versions.node.split(".")[0]')
((node_major >= 22)) || fail "Node.js 22 or newer is required (found $(node -v)): https://nodejs.org"

if ! command -v vp >/dev/null; then
  export PATH="$HOME/.vite-plus/bin:$PATH"
  if ! command -v vp >/dev/null; then
    say "Installing Vite+ (vp), the build tool this repo uses"
    curl -fsSL https://vite.plus | bash
    command -v vp >/dev/null || fail "vp installed but isn't on PATH; open a new terminal and re-run"
  fi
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
  say "Downloading into $DIR"
  # .repos/ holds vendored reference code that the app doesn't need.
  git clone --quiet --filter=blob:none --no-checkout -c core.longpaths=true "$REPO" "$DIR"
  git -C "$DIR" sparse-checkout set --no-cone '/*' '!/.repos/'
  git -C "$DIR" checkout --quiet main
fi

cd "$DIR"
say "Installing dependencies (a few minutes the first time)"
vp i
say "Building"
# The server build bundles the web UI; the desktop app isn't needed (and needs extra system libraries).
vp run --filter t3 build

mkdir -p "$BIN_DIR"
cat >"$BIN_DIR/t3code-fork" <<EOF
#!/usr/bin/env bash
# Own data folder, so the fork never shares ~/.t3 with an official T3 Code install.
export T3CODE_HOME="\${T3CODE_HOME:-\$HOME/.t3code-fork}"
exec node "$DIR/apps/server/dist/bin.mjs" "\$@"
EOF
chmod +x "$BIN_DIR/t3code-fork"

say "Done"
echo
echo "  Start T3 Code:   t3code-fork      (then open the URL it prints)"
echo "  Your data:       ~/.t3code-fork   (separate from any official T3 Code install)"
echo "  Update later:    re-run the install command"
case ":$PATH:" in
*":$BIN_DIR:"*) ;;
*) echo && echo "  $BIN_DIR isn't on your PATH yet. Add it, or run: $BIN_DIR/t3code-fork" ;;
esac
