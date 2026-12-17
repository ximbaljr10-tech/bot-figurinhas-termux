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
if ! flock -n "$YESTE_CPP_STATE/update.lock" true; then
  printf '%s\n' 'Aguarde a atualização do bot terminar.' >&2
  exit 75
fi
case ${1:-codigo} in
  codigo|código)
    phone=${2:-}
    if [[ -n $phone && ! $phone =~ ^[1-9][0-9]{6,14}$ ]]; then
      printf '%s\n' 'Digite o número do WhatsApp com o código do país e o DDD, tudo junto, só com números.' >&2
      exit 1
    fi
    export PSEVENS_CONN_METHOD=pairing PSEVENS_PHONE=$phone
    ;;
  sessao|qr)
    unset PSEVENS_CONN_METHOD PSEVENS_PHONE
    ;;
  *) printf '%s\n' 'Use ./ligar.sh ou ./ligar.sh qr.' >&2; exit 1 ;;
esac

# When the panel started the bot first, an interactive terminal can follow it.
if [[ -t 0 && -t 1 && ${P7_BACKGROUND:-0} != 1 && ${P7_PANEL_START:-0} != 1 ]]; then
  if ! flock -n "$YESTE_CPP_STATE/transport.lock" true; then
    exec node painel/acompanhar.cjs
  fi
fi
# Keep the lock in Node so PM2 can signal the transport directly.
exec flock -F -n -E 75 "$YESTE_CPP_STATE/transport.lock" node transport/main.cjs
