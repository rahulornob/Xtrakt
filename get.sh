#!/bin/bash
# Installs or updates Xtrakt:
#   curl -fsSL https://raw.githubusercontent.com/rahulornob/Xtrakt/main/get.sh | bash
set -euo pipefail

main() {      # everything is in one function, so a half-finished download runs nothing
  [ "$(uname)" = Darwin ] || { echo "Xtrakt only supports macOS for now."; exit 1; }
  local url="${XTRAKT_URL:-https://github.com/rahulornob/Xtrakt/archive/refs/heads/main.tar.gz}"
  local app="$HOME/Library/Application Support/Xtrakt" had=0
  local ext="$app/extension"
  mkdir -p "$app"
  WORK="$(mktemp -d "$app/get.XXXXXX")"
  trap 'rm -rf "$WORK"' EXIT

  echo "Downloading Xtrakt"
  curl -fsSL --retry 3 --connect-timeout 20 -o "$WORK/x.tar.gz" "$url" || { echo "Could not download Xtrakt. Check your internet and try again."; exit 1; }
  mkdir "$WORK/new"
  tar -xzf "$WORK/x.tar.gz" -C "$WORK/new" --strip-components 1
  [ -f "$WORK/new/manifest.json" ] && [ -f "$WORK/new/install.sh" ] || { echo "The download was incomplete. Try again."; exit 1; }

  bash "$WORK/new/install.sh" < /dev/null > "$WORK/log" 2>&1 & 
  local pid=$!
  echo "Installing the helper (up to a minute the first time)"
  wait "$pid" || { cat "$WORK/log"; exit 1; }

  if [ -d "$ext" ]; then had=1; mv "$ext" "$WORK/old"; fi
  mv "$WORK/new" "$ext"

  echo
  if [ "$had" = 1 ]; then
    echo "Xtrakt is updated. In chrome://extensions, click the reload icon on Xtrakt."
  else
    echo "Almost done. Chrome needs you to add the extension yourself, once:"
    echo
    echo "  1. In chrome://extensions, turn on Developer mode (top right)."
    echo "  2. Click Load unpacked."
    echo "  3. Press Cmd + Shift + G, then paste this path and press Enter:"
    echo
    echo "     $ext"
    echo
    echo "  4. Click Select."
  fi
  if [ -t 1 ]; then
    if [ "$had" = 0 ]; then printf '%s' "$ext" | pbcopy && echo && echo "The path is already copied, so you can just paste it."; fi
    open -a "Google Chrome" "chrome://extensions" 2>/dev/null || echo "Open Chrome and go to chrome://extensions to continue."
  fi
}

main
