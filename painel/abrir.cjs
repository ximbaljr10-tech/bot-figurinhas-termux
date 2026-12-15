'use strict';
const { connect } = require('node:net');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const socket = connect(join(process.env.YESTE_CPP_STATE, 'painel.sock'));
socket.setTimeout(8000, () => socket.destroy(new Error()));
socket.on('error', () => {
  console.error('\n  O painel não encontrou o bot ligado.\n  Se acabou de atualizar, siga o guia em psevens.online/termux/#painel.\n  Se o bot estiver desligado, use ./ligar.sh primeiro.\n');
  process.exitCode = 1;
});
let url = '';
socket.setEncoding('utf8').on('data', chunk => url += chunk).on('end', () => {
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/#[-\w]{43}$/.test(url)) {
    console.error('Não consegui abrir o painel. Rode ./painel.sh de novo.');
    process.exitCode = 1;
    return;
  }
  console.info('\n  \x1b[1;30;48;5;156m P7 \x1b[0m  Painel do bot\n\n  Se o navegador não abrir, toque no link.\n\n' + url +
    '\n\n  Guarde este link só para você.\n  O painel fecha após 10 min sem uso.\n  Seu bot continua ligado.\n');
  spawnSync('termux-open-url', [url], { timeout: 5000, stdio: 'ignore' });
});
