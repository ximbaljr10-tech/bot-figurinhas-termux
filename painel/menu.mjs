// O painel e o WhatsApp usam o mesmo modelo. O texto fica editável mesmo offline.
const stickers = [
  ['s','s','Usa foto ou vídeo'],
  ['cortar','cortar','Recorta o centro'],
  ['amassar','amassar','Deixa quadrada'],
  ['dublar','dublar','Troca o áudio'],
  ['toimg','toimg','Transforma em foto']
];
const tools = [
  ['alteradores','alteradores','Efeitos'],
  ['','brincadeiras','Jogos e rankings'],
  ['perfil','perfil @pessoa','Ver perfil'],
  ['','ping','Testa a conexão']
];
const group = [
  ['','admins','Chama os admins'],
  ['','denunciar','Abre uma votação'],
  ['','menuadm','Moderação'],
  ['','menuconfig','Ajustes']
];

export function defaultMenu(disabled=[]) {
  const section = (title, items) => {
    const rows = items.filter(([id])=>!disabled.includes(id)).map(([,command,description])=>
      '*!'+command+'*  ·  '+description);
    return rows.length ? [title,...rows].join('\n') : '';
  };
  return [
    '🤖 *{nome}*',
    disabled.includes('s') ? '' : '> Pra fazer uma figurinha com som, responda a um vídeo de até 30 segundos com *!s*.',
    section('✨ *Figurinhas*',stickers),
    section('🎮 *Mais comandos*',tools),
    section('🛡️ *Grupo*',group),
    '> Base P7Bot · Kayke Collins'
  ].filter(Boolean).join('\n\n');
}

const admin = `🛡️ *{nome} · Administração*

*Participantes*
!ban @pessoa
!promover @pessoa
!rebaixar @pessoa
!mute @pessoa
!castigo @pessoa 60
!desmute @pessoa
> O tempo do castigo é em minutos.

*Denúncias e avisos*
!resetardn  ·  Cancela a votação
!reverterdn  ·  Desfaz o resultado
!advertencia
!menuadvertencia
!listaadv

*Proteção*
!antilink
!antimedia
!antistatus
!anticall2
!antichatvoice
!antibot

*Boas-vindas*
!bemvindo
!legendabv Seu texto
!setbv  ·  Salva a mídia
!rmbv  ·  Retira a mídia

> !menuconfig para horários e ajustes`;

const settings = `⚙️ *{nome} · Ajustes*

*No grupo*
!grupo a  ·  Abrir agora
!grupo f  ·  Fechar agora
!abrirgp 08:00
!fechargp 22:00
!abrirauto
!fecharauto

*Recursos*
!autosticker
!modobrincadeira
> Use 1 para ligar ou 0 para desligar.

*Símbolos dos comandos*
!prefixos
!multiprefixo
!add_prefixo #
!tirar_prefixo #

*Conversa com IA*
!ativar ia
!desativar ia
!perseguir @pessoa  ·  3 respostas
!perseguir off
> A IA precisa de uma chave configurada.

↩️ !menu  ·  Voltar ao início`;

export function menuText(config, prefix=config.prefix, page='menu') {
  const text = page==='menuadm' ? admin : page==='menuconfig' ? settings :
    config.menuText || defaultMenu(config.disabled);
  return text.replace(/\{nome\}|!(?=[a-z])/gi, match=>match==='!' ? prefix : config.name);
}
