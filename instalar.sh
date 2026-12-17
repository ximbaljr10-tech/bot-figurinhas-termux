#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
source ./progresso.sh

if [[ ${1:-} != --sem-pacotes ]]; then
  if ! command -v pkg >/dev/null 2>&1; then
    echo 'Abra este script pelo Termux.' >> "$log"
    exit 1
  fi
  instalar_pacotes clang make pkg-config libcurl openssl libwebp libsqlite libandroid-spawn ffmpeg nodejs-lts npm nano tmux tar util-linux
fi

etapa='Conferindo a instalação'
for tool in node npm ffmpeg ffprobe make pkg-config flock; do
  command -v "$tool" >/dev/null || { printf 'Ferramenta ausente: %s\n' "$tool" >> "$log"; exit 1; }
done
node -e 'const [major, minor] = process.versions.node.split(".").map(Number); if (major < 22 || major === 22 && minor < 19) throw Error("Instale Node.js 22.19 ou superior."); require("node:sqlite"); if (typeof WebSocket!=="function") throw Error("Node.js sem WebSocket.");' >> "$log" 2>&1
pkg-config --print-errors --exists libcurl openssl libwebp libwebpdemux libwebpmux sqlite3 >> "$log" 2>&1

compiler=${CXX:-clang++}
if ! command -v "$compiler" >/dev/null 2>&1; then compiler=g++; fi
passo 'Montando o bot' 'Preparando os arquivos…' 'Pode levar alguns minutos.' make -j"${YESTE_BUILD_JOBS:-2}" CXX="$compiler"
passo 'Quase lá' 'Preparando o WhatsApp…' 'Deixe o Termux aberto.' npm --prefix transport ci --omit=dev --ignore-scripts --no-audit --no-fund
passo 'Conferindo tudo' 'Testando o bot…' '' ./build/yeste-cpp --check
passo 'Conferindo tudo' 'Testando a conexão…' '' node transport/main.cjs --check
etapa='✓ Pronto!'
if [[ ${P7_ATUALIZANDO:-0} == 1 ]]; then
  mostrar 'Atualização concluída' 'Abra ./painel.sh ou use ./ligar.sh.'
else
  mostrar 'Para conectar seu WhatsApp' './ligar.sh'
fi
printf '\n\n'
