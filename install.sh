#!/bin/bash
# Sets up the Xtrakt helper. Needs nothing but macOS. Safe to run again at any time.
# Everything goes in ~/Library/Application Support/Xtrakt.
# Optional argument: another NativeMessagingHosts folder, for browsers other than Chrome.
set -euo pipefail
[ "$(uname)" = Darwin ] || { echo "Xtrakt's helper only supports macOS for now."; exit 1; }
HERE="$(cd "$(dirname "$0")" && pwd)"
APP="$HOME/Library/Application Support/Xtrakt"
BIN="$APP/bin"

# Pinned versions. Each download must match its SHA-256 or it is thrown away.
UV=https://github.com/astral-sh/uv/releases/download/0.14.0
DENO=https://github.com/denoland/deno/releases/download/v2.9.10
FF=https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1

# Ask the hardware, because a Terminal running under Rosetta claims to be Intel.
CHIP="${XTRAKT_ARCH:-}"
if [ -z "$CHIP" ]; then
  if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || true)" = 1 ]; then CHIP=arm64; else CHIP=x86_64; fi
fi
if [ "$CHIP" = arm64 ]; then
  PYTHON=cpython-3.13-macos-aarch64
  TOOLS="uv $UV/uv-aarch64-apple-darwin.tar.gz 9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1
deno $DENO/deno-aarch64-apple-darwin.zip ca251cc3a3e5372d6e3e45fe897f618b85b810996d23397d5c07c2581e7d0b85
ffmpeg $FF/ffmpeg-darwin-arm64.gz 8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa
ffprobe $FF/ffprobe-darwin-arm64.gz d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be"
else
  PYTHON=cpython-3.13-macos-x86_64
  TOOLS="uv $UV/uv-x86_64-apple-darwin.tar.gz 07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45
deno $DENO/deno-x86_64-apple-darwin.zip 23cf3f22b41bed39eb3b417f75420125241a6813f82d2e13c582b3d7da54f26c
ffmpeg $FF/ffmpeg-darwin-x64.gz 929b375c1182d956c51f7ac25e0b2b0411fb01f6f407aa15c9758efeb4242106
ffprobe $FF/ffprobe-darwin-x64.gz d4da574d6e2e197bd259b47d69cf262df9e312af24ad960444f6d806d3d4c186"
fi

mkdir -p "$BIN"
chmod 700 "$APP"
WORK="$(mktemp -d "$APP/setup.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

fetch() {   # name url sha256
  local name=$1 url=$2 sum=$3 dir="$WORK/$1" file
  # The stamp records which download a tool came from, so reruns skip what is already here.
  if [ -x "$BIN/$name" ] && [ "$(cat "$BIN/.$name" 2>/dev/null || true)" = "$sum" ]; then return 0; fi
  mkdir -p "$dir"
  file="$dir/${url##*/}"
  curl -fsSL --proto '=https' --retry 3 --connect-timeout 20 -o "$file" "$url" || { echo "Could not download $name. Check your internet and run this again." >&2; return 1; }
  [ "$(shasum -a 256 "$file" | cut -d' ' -f1)" = "$sum" ] || { echo "The $name download did not match its checksum, so it was not installed." >&2; return 1; }
  case "$file" in
    *.tar.gz) tar -xzf "$file" -C "$dir" --strip-components 1 ;;
    *.zip) unzip -qo "$file" -d "$dir" ;;
    *.gz) gunzip -c "$file" > "$dir/$name" ;;
  esac
  chmod 755 "$dir/$name"
  mv -f "$dir/$name" "$BIN/$name"
  echo "$sum" > "$BIN/.$name"
}

echo "Getting the tools (about 100 MB the first time)"
PIDS=""
while read -r name url sum; do fetch "$name" "$url" "$sum" & PIDS="$PIDS $!"; done <<< "$TOOLS"
OK=1
for p in $PIDS; do wait "$p" || OK=0; done
[ "$OK" = 1 ] || exit 1

echo "Setting up the download engine"
export UV_PYTHON_INSTALL_DIR="$APP/python" UV_CACHE_DIR="$WORK/uv" UV_NO_CONFIG=1
# Rebuild if the environment is missing, broken, or uses a Python from outside this folder.
if ! grep -qF "$APP/python/$(echo "$PYTHON" | cut -d- -f1-2)" "$APP/env/pyvenv.cfg" 2>/dev/null || ! "$APP/env/bin/python" -c '' 2>/dev/null; then
  "$BIN/uv" python install -q --no-bin "$PYTHON"
  "$BIN/uv" venv -q --clear --python-preference only-managed --python "$PYTHON" "$APP/env"
fi
"$BIN/uv" pip install -q -U --compile-bytecode --python "$APP/env/bin/python" "yt-dlp[default,curl-cffi]" gallery-dl

# macOS checks every new program the first time it runs. Doing it now keeps the first scan fast.
"$APP/env/bin/python" -c 'import yt_dlp, yt_dlp.extractor.extractors, curl_cffi' || { echo "The download engine did not start. Run this again."; exit 1; }
for t in deno ffmpeg ffprobe; do
  "$BIN/$t" -version >/dev/null 2>&1 || "$BIN/$t" --version >/dev/null 2>&1 || { echo "$t did not start on this Mac."; exit 1; }
done

cp "$HERE/helper/host.py" "$APP/host.py"
printf '#!/bin/bash\nexec "%s/env/bin/python" "%s/host.py" 2>/dev/null\n' "$APP" "$APP" > "$APP/xtrakt-host"
chmod 700 "$APP/xtrakt-host"
ID="$(cat "$HERE/helper/extension-id")"
DIR="${1:-$HOME/Library/Application Support/Google/Chrome/NativeMessagingHosts}"
mkdir -p "$DIR"
cat > "$DIR/com.xtrakt.helper.json" <<J
{"name":"com.xtrakt.helper","description":"Xtrakt helper","path":"$APP/xtrakt-host","type":"stdio","allowed_origins":["chrome-extension://$ID/"]}
J
echo "Xtrakt is ready. Open it from the Chrome toolbar."
