#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")"
umask 077

falha() { printf '\n%s\n' "$1" >&2; exit 1; }
acao=${1:-}
case "$acao" in
  manter|atualizar|reiniciar|parar) ;;
  *) falha 'Use bash bot.sh manter, atualizar ou reiniciar.' ;;
esac
if [[ -f bot.conf ]]; then source ./bot.conf; fi
pasta=${YESTE_CPP_STATE:-"$PWD/state"}
mkdir -p "$pasta"
if [[ $acao == manter && ! -s "$pasta/wa.sqlite" ]]; then
  falha 'Conecte seu WhatsApp primeiro com ./ligar.sh'
fi
if [[ $acao == manter ]]; then
  if ! command -v pm2 >/dev/null; then
    echo 'Preparando o celular. Aguarde…'
    npm install -g pm2@latest --no-audit --no-fund
  fi
  termux-fix-shebang "$(realpath "$(command -v pm2)")"
fi

gerenciado=0
if command -v pm2 >/dev/null && [[ -S "${PM2_HOME:-$HOME/.pm2}/rpc.sock" ]]; then
  # Only manage the app from this folder, never a namesake from another copy.
  gerenciado=$(pm2 jlist | node -e '
    const data = require("node:fs").readFileSync(0,"utf8");
    const apps = JSON.parse(data.slice(data.indexOf("[")));
    const same = apps.filter(p=>p.name==="p7bot");
    if (same.length > 1 || same.some(p=>p.pm2_env.pm_cwd!==process.cwd())) {
      console.error("Já existe outro bot com esse nome. Chame o P7.");
      process.exit(1);
    }
    console.log(same.length);
  ')
fi
if [[ $gerenciado == 1 ]]; then
  pm2 stop p7bot >/dev/null
fi
if [[ $acao == parar ]]; then
  if [[ $gerenciado == 0 ]]; then falha 'Se o bot estiver aberto na tela, aperte Ctrl+C.'; fi
  termux-wake-unlock || true
  echo 'Bot desligado.'
  exit 0
fi
flock -n "$pasta/transport.lock" true || falha 'Volte à tela onde ligou o bot, aperte Ctrl+C e cole o comando de novo.'
if [[ $acao == atualizar ]]; then
  P7_ATUALIZANDO=1 bash instalar.sh
fi
if [[ $acao != manter && $gerenciado == 0 ]]; then
  exec ./ligar.sh
fi
if [[ $acao == manter ]]; then
  termux-wake-lock || echo 'Permita que o Termux continue funcionando com a tela apagada.'
fi
if [[ $gerenciado == 1 ]]; then
  pm2 restart ecosystem.config.js >/dev/null
else
  pm2 start ecosystem.config.js >/dev/null
fi
sleep 2
if ! pm2 pid p7bot | grep -Eq '^[1-9][0-9]*$'; then
  falha 'O bot parou. Abra ./ligar.sh e confira se o WhatsApp está conectado.'
fi
printf '\n  P7  ♡  Teste !ping no grupo.\n  Se o bot responder, pode sair da tela do Termux.\n\n'
