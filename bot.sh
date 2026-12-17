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
export YESTE_CPP_STATE="$pasta"
if [[ $acao == atualizar ]]; then
  # The panel and the launcher see this as maintenance while installation holds the session lock.
  exec 8>"$pasta/update.lock"
  flock -n 8 || falha 'Já existe uma atualização em andamento.'
fi
if [[ $acao == manter ]]; then
  node -e 'if (!require("./painel/lifecycle.cjs").savedNumber(process.argv[1])) process.exit(1)' "$pasta/wa.sqlite" 2>/dev/null ||
    falha 'Conclua a conexão pelo painel ou com ./ligar.sh antes de manter o bot ligado.'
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
  node painel/parar.cjs
  termux-wake-unlock 2>/dev/null || true
  echo 'Bot desligado.'
  exit 0
fi
if [[ $acao == atualizar ]]; then
  node painel/parar.cjs --atualizando
  P7_ATUALIZANDO=1 flock -n -E 75 "$pasta/transport.lock" bash instalar.sh
  flock -u 8
  exec 8>&-
  printf '\nAtualizado. Abra ./painel.sh ou use ./ligar.sh.\n'
  exit 0
fi
if [[ $acao == reiniciar ]]; then
  node painel/parar.cjs
fi
flock -n "$pasta/transport.lock" true || falha 'Desligue o bot no painel ou na tela onde ele está rodando e tente novamente.'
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
