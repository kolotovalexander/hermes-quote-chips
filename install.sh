#!/bin/sh
# Install hermes-quote-chips into the Hermes Desktop plugin folder (the app hot-reloads it).
# An existing plugin.js is backed up first; rollback = restore the backup or run with --uninstall.
# Installs of the former ids "quote-ask" and "quote-chips" are moved (not deleted) to the backups dir so two copies never run.
# Preferred for end users: `hermes plugins install hermes-quote-chips` (catalog) or Install from Git.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
src="$here/desktop/plugin.js"
root="${HERMES_HOME:-$HOME/.hermes}/desktop-plugins"
dest="$root/hermes-quote-chips"
bdir="$root/.backups"

if [ "${1:-}" = "--uninstall" ]; then
  rm -f "$dest/plugin.js"
  rmdir "$dest" 2>/dev/null || true
  echo "removed $dest/plugin.js"
  exit 0
fi

# Retire old installs under former ids (they would run next to this one).
for id in quote-ask quote-chips; do
  old="$root/$id"
  if [ -e "$old" ]; then
    mkdir -p "$bdir"
    moved="$bdir/$id-install-$(date +%Y%m%d-%H%M%S)"
    mv "$old" "$moved"
    echo "moved old install: $old -> $moved"
  fi
done

mkdir -p "$dest"
if [ -f "$dest/plugin.js" ]; then
  if cmp -s "$src" "$dest/plugin.js"; then
    echo "already up to date: $dest/plugin.js"
    exit 0
  fi
  mkdir -p "$bdir/hermes-quote-chips"
  backup="$bdir/hermes-quote-chips/plugin.js.bak-$(date +%Y%m%d-%H%M%S)"
  cp "$dest/plugin.js" "$backup"
  echo "backup: $backup"
fi
cp "$src" "$dest/plugin.js"
echo "installed: $dest/plugin.js"
