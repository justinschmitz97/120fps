#!/bin/sh
# The CI job of the README, wherever this runs: sh test/gate.sh <npm | pnpm>, after `npm pack`
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
tarball=$(ls "$here"/120fps-*.tgz)
app=$(mktemp -d)
cp -r "$here/test/frameworks/preact-vite/." "$app"
cd "$app"
echo node_modules > .gitignore
if [ "$1" = pnpm ]; then
  rm package-lock.json
  pnpm add -D "$tarball"
  rm -r node_modules
fi

export GIT_AUTHOR_NAME=gate GIT_AUTHOR_EMAIL=gate@example.com GIT_COMMITTER_NAME=gate GIT_COMMITTER_EMAIL=gate@example.com
git init -q
git add .
git commit -qm "A fast component"
git update-ref refs/remotes/origin/main HEAD
cp src/components/Slow.tsx src/components/Fast.tsx
git commit -qam "Make it slow"

if [ "$1" = pnpm ]; then pnpm install --frozen-lockfile; else npm ci; fi

gate() {
  code=0
  if [ "$1" = pnpm ]; then
    pnpm exec 120fps --vs origin/main > "$app/out.txt" 2>&1 || code=$?
  else
    npx --yes --package "$tarball" -- 120fps --vs origin/main > "$app/out.txt" 2>&1 || code=$?
  fi
  cat "$app/out.txt"
}
gate "$1"
if [ "$code" = 2 ]; then
  # A slim image lacks libraries, and the message has to name the command that adds them.
  sh -c "$(sed -n 's/.*as root: //p' "$app/out.txt" | head -1)"
  gate "$1"
fi
grep -q "slower" "$app/out.txt"
[ "$code" = 1 ]
