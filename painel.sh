#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"
if [[ -f bot.conf ]]; then source ./bot.conf; fi
export YESTE_CPP_STATE=${YESTE_CPP_STATE:-"$PWD/state"}
exec node painel/abrir.cjs
