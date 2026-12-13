#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"

if [[ ${1:-} != --sem-pacotes ]]; then
  if ! command -v pkg >/dev/null 2>&1; then
    printf '%s\n' 'Abra este script pelo Termux. Para teste em Linux use --sem-pacotes.' >&2
    exit 1
  fi
  pkg update -y
  pkg install -y clang make pkg-config libcurl openssl libwebp libsqlite libandroid-spawn ffmpeg nodejs-lts npm nano tmux tar util-linux
fi

for tool in node npm ffmpeg ffprobe make pkg-config flock; do
  command -v "$tool" >/dev/null || { printf 'Ferramenta ausente: %s\n' "$tool" >&2; exit 1; }
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || major === 22 && minor < 19) throw Error("Instale Node.js 22.19 ou superior."); require("node:sqlite"); if (typeof WebSocket!=="function") throw Error("Node.js sem WebSocket.");'
pkg-config --exists libcurl openssl libwebp libwebpdemux libwebpmux sqlite3

compiler=${CXX:-clang++}
if ! command -v "$compiler" >/dev/null 2>&1; then compiler=g++; fi
printf '\nCompilando o bot em C++. Na primeira instalação isso pode levar alguns minutos.\n'
make -j"${YESTE_BUILD_JOBS:-2}" CXX="$compiler"
npm --prefix transport ci --omit=dev --ignore-scripts --no-audit --no-fund
./build/yeste-cpp --check
node transport/main.cjs --check
printf '\nPronto. Rode ./ligar.sh para conectar seu WhatsApp.\n'
