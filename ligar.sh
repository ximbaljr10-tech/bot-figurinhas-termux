#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
umask 077
cd -- "$(dirname -- "$0")"

if [[ ! -x build/yeste-cpp || ! -d transport/node_modules ]]; then
  printf '%s\n' 'Execute bash instalar.sh antes de ligar.' >&2
  exit 1
fi

if [[ -f bot.conf ]]; then
  source ./bot.conf
fi
export TZ=${TZ:-America/Sao_Paulo}
export YESTE_CPP_STATE=${YESTE_CPP_STATE:-"$PWD/state"}
export YESTE_STREAM_MEDIA_TO_DISK=1
mkdir -p -- "$YESTE_CPP_STATE"
case ${1:-qr} in
  codigo|código)
    phone=${2:-}
    if [[ -z $phone ]]; then
      read -r -p 'Número do WhatsApp com DDI e DDD: ' phone
    fi
    phone=${phone//[^0-9]/}
    if [[ ! $phone =~ ^[1-9][0-9]{9,14}$ ]]; then
      printf '%s\n' 'Digite um número com DDI e DDD, entre 10 e 15 dígitos.' >&2
      exit 1
    fi
    export PSEVENS_CONN_METHOD=pairing PSEVENS_PHONE=$phone
    export PSEVENS_LINK_EXPIRES_AT=$((($(date +%s) + 300) * 1000))
    ;;
  qr)
    unset PSEVENS_CONN_METHOD PSEVENS_PHONE
    export PSEVENS_LINK_EXPIRES_AT=$((($(date +%s) + 300) * 1000))
    ;;
  *) printf '%s\n' 'Use ./ligar.sh codigo [número] ou ./ligar.sh qr.' >&2; exit 1 ;;
esac

exec flock -n -E 75 "$YESTE_CPP_STATE/transport.lock" node transport/main.cjs
