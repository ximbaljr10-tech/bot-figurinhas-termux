# Interface do instalador. Usa apenas as ferramentas que já vêm no Termux.
log=$PWD/instalacao.log
umask 077
: > "$log"
temporario=$(mktemp -d)
etapa="Preparando o celular"
inicio=$SECONDS
tela=0
verde= claro= fraco= normal= selo= vermelho=
if [[ -t 1 && ${TERM:-dumb} != dumb ]]; then
  tela=1
  if [[ ! -v NO_COLOR ]]; then
    verde=$'\033[1;38;5;156m'
    claro=$'\033[1;97m'
    fraco=$'\033[38;5;151m'
    vermelho=$'\033[1;91m'
    selo=$'\033[1;30;48;5;156m'
    normal=$'\033[0m'
  fi
fi
largura=${COLUMNS:-$(stty size 2>/dev/null | cut -d' ' -f2 || :)}
[[ $largura =~ ^[0-9]+$ && $largura -gt 0 ]] || largura=40
tam=$((largura-11))
if ((tam>29)); then tam=29; elif ((tam<8)); then tam=8; fi
if ((tela)); then printf '\033[?25l\033[2J'; fi

cabecalho() {
  local elapsed=$((SECONDS-inicio))
  if ((tela)); then printf '\033[H'; fi
  printf '%s  %s P7 %s  %sFigurinhas com áudio%s\n\n' "$limpa" "$selo" "$normal" "$claro" "$normal"
  printf '%s  %s%s%s\n' "$limpa" "$verde" "$etapa" "$normal"
  printf '%s  %s%02d:%02d desde o início%s\n\n' "$limpa" "$fraco" "$((elapsed/60))" "$((elapsed%60))" "$normal"
}
limpa=
if ((tela)); then limpa=$'\033[K'; fi
barra() {
  local n=$1 max=$2 cheios vazios rotulo=$3
  ((max>0)) || return 0
  cheios=$((n*tam/max))
  if ((cheios>tam)); then cheios=$tam; fi
  printf -v vazios '%*s' "$((tam-cheios))" ''
  printf -v cheios '%*s' "$cheios" ''
  printf '%s  %s%s%s%s%s%s %s\n' "$limpa" "$verde" "${cheios// /━}" "$normal" "$fraco" "${vazios// /─}" "$normal" "$rotulo"
}

# Os valores de download vêm do APT. Na instalação mostramos fases do dpkg.
mostrar() {
  local nome=${1:-} mensagem=${2:-} total=${3:-0} feito=${4:-0} atual=${5:-0} max=${6:-100} geral=${7:-} faltam
  if ((!tela)); then
    if ((total)); then printf '%s  %d/%d  %s  %s  %d/%d\n' "$etapa" "$feito" "$total" "$nome" "$mensagem" "$atual" "$max"
    else printf '%s  %s  %s\n' "$etapa" "$nome" "$mensagem"; fi
    return
  fi
  cabecalho
  if ((total>0)); then
    faltam="Faltam $((total-feito))"
    if ((feito==total)); then faltam='Tudo certo'; geral=100
    elif ((feito+1==total)); then faltam='Falta 1'; fi
    printf '%s  %s%d de %d%s  ·  %s\n' "$limpa" "$claro" "$feito" "$total" "$normal" "$faltam"
    printf '%s  %sProgresso da etapa%s\n' "$limpa" "$fraco" "$normal"
    geral=${geral:-$((feito*100/total))}
    barra "$geral" 100 "$geral%"
  fi
  printf '%s\n%s  %s%s%s\n' "$limpa" "$limpa" "$claro" "$nome" "$normal"
  if ((total>0)); then
    if ((max==100)); then barra "$atual" 100 "$atual%"; else barra "$atual" "$max" "$atual/$max"; fi
  fi
  printf '%s  %s%s%s\033[J' "$limpa" "$fraco" "$mensagem" "$normal"
}

fim() {
  local rc=$?
  trap - EXIT
  if ((tela)); then printf '\033[?25h\033[0m'; fi
  if ((rc!=0)); then
    printf '\n\n  %sA instalação parou%s\n  %s · código %d\n\n' "$vermelho" "$normal" "$etapa" "$rc" >&2
    local detalhe
    detalhe=$(grep -Ei '(^E:|error|failed|fatal|not found|erro|ausente|sem espaço|cannot|denied|unable|killed|no space)' "$log" | tail -4 || :)
    if [[ -z $detalhe ]]; then detalhe=$(tail -7 "$log"); fi
    printf '%s\n' "$detalhe" | cut -c1-160 >&2
    printf '\nP7 | %s | código %d\n' "$etapa" "$rc" >> "$log"
    printf '\n  Mande uma foto desta tela ao P7.\n  Para ver o erro completo, use\n\n  %scat instalacao.log%s\n\n' "$verde" "$normal" >&2
  fi
  rm -f -- "$temporario/plano"
  rmdir -- "$temporario" || :
  exit "$rc"
}
trap fim EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# O tempo continua mudando enquanto o compilador trabalha sem imprimir nada.
acompanhar() {
  local nome=$1 aviso=$2 linha codigo parcial='' ultimo=-1
  while :; do
    if IFS= read -r -t 1 linha; then
      linha=$parcial$linha
      parcial=''
      if [[ $linha =~ (src|games)/([a-zA-Z0-9_-]+)\.cpp ]]; then
        case ${BASH_REMATCH[2]} in
          ai) nome='Preparando as respostas' ;;
          bot|main|common) nome='Preparando os comandos' ;;
          groups|warnings|mutes) nome='Preparando os grupos' ;;
          media|sticker*|webp*) nome='Preparando as figurinhas' ;;
          video_renderer) nome='Preparando os vídeos' ;;
          transport|status) nome='Preparando a conexão' ;;
          alteradores) nome='Preparando os efeitos' ;;
          games|hangman|board|social|state) nome='Preparando os jogos' ;;
          *) nome='Preparando o bot' ;;
        esac
      else
        continue
      fi
    else
      codigo=$?
      if ((codigo<=128)); then break; fi
      parcial+=$linha
      if ((!tela || ultimo==SECONDS)); then continue; fi
    fi
    ultimo=$SECONDS
    mostrar "$nome" "$aviso"
  done
}
passo() {
  etapa=$1
  local nome=$2 aviso=$3
  shift 3
  printf '\nP7 | %s\n' "$etapa" >> "$log"
  mostrar "$nome" "$aviso"
  "$@" 2>&1 | tee -a "$log" | acompanhar "$nome" "$aviso"
}

pacotes() {
  local total=$1 linha nome='' downloads=0 feitos=0 percentual=0 fase=0 texto='' id='' anterior=''
  local -A prontos=()
  local geral=0 status='pmstatus:([^:]+):([0-9]+)[0-9.]*:(.*)'
  local bytes='\[([0-9]+) ([^ ]+) [^]]* ([0-9]+)%\]'
  local arquivo='^Get:([0-9]+) [^ ]+ [^ ]+ [^ ]+ ([^ ]+) '
  local qtd='Retrieving file [0-9]+ of ([0-9]+)'
  while IFS= read -r linha; do
    if [[ $linha =~ $qtd ]]; then downloads=${BASH_REMATCH[1]}; fi
    if [[ $linha =~ $status ]]; then
      nome=${BASH_REMATCH[1]}
      geral=${BASH_REMATCH[2]}
      texto=${BASH_REMATCH[3]}
      [[ $nome == dpkg-exec ]] && continue
      etapa="Instalando no celular"
      case "$texto" in
        'Preparing to configure '*) fase=3; texto='Preparando os ajustes' ;;
        'Preparing '*) fase=0; texto='Preparando' ;;
        'Unpacking '*) fase=1; texto='Abrindo os arquivos' ;;
        'Installing '*) fase=2; texto='Arquivos no celular' ;;
        'Configuring '*) fase=4; texto='Configurando' ;;
        'Installed '*) fase=5; texto='Item instalado'; prontos["$nome"]=1; feitos=${#prontos[@]} ;;
        *) continue ;;
      esac
      if ((feitos>total)); then total=$feitos; fi
      mostrar "$nome" "$texto" "$total" "$feitos" "$fase" 5 "$geral"
      continue
    elif [[ $linha =~ $bytes ]]; then
      id=${BASH_REMATCH[1]}
      nome=${BASH_REMATCH[2]}
      percentual=${BASH_REMATCH[3]}
    elif [[ $linha =~ $arquivo ]]; then
      id=${BASH_REMATCH[1]}
      nome=${BASH_REMATCH[2]}
      percentual=0
    elif [[ $linha == Fetched* && $downloads -gt 0 ]]; then
      mostrar 'Download concluído' 'Agora vamos instalar.' "$downloads" "$downloads" 100
      continue
    else
      continue
    fi
    if ((downloads>0 && id<=downloads)) && [[ $anterior != "$id-$percentual" ]]; then
      anterior=$id-$percentual
      mostrar "$nome" "Baixando o item $id" "$downloads" "$((id-1))" "$percentual"
    fi
  done
}

instalar_pacotes() {
  local total
  passo 'Conferindo o celular' 'Procurando as novidades…' 'Deixe o Termux aberto.' pkg update -y
  etapa='Contando os itens'
  mostrar 'Só um instante…'
  LC_ALL=C apt-get -s install "$@" 2>&1 | tee -a "$log" > "$temporario/plano"
  total=$(awk '/^Conf / {n++} END {print n+0}' "$temporario/plano")
  etapa='Baixando os arquivos'
  if ((total)); then
    mostrar "$total itens para instalar" 'Deixe o Termux aberto.' "$total" 0
  else
    etapa='Tudo instalado'
    mostrar 'Conferindo os arquivos…'
  fi
  LC_ALL=C COLUMNS=180 apt-get -q=0 -o APT::Status-Fd=3 -o Dpkg::Use-Pty=0 -y install "$@" 3>&1 2>&1 </dev/null |
    tr '\r' '\n' | tee -a "$log" | pacotes "$total"
  etapa='Instalação dos itens concluída'
  mostrar 'Tudo instalado' '' "$total" "$total" 5 5
}
