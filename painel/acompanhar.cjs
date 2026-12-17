'use strict';

// Apenas consulte a tentativa já aberta. A conexão pertence à tela que a iniciou.
const {resolve} = require('node:path');
const {setTimeout: delay} = require('node:timers/promises');
const {call} = require('./socket.cjs');
const terminal = require('../transport/terminal.cjs');
const socket=resolve(process.env.YESTE_CPP_STATE || 'state','bot.sock');

async function show() {
  let info;
  for(let i=0;i<15;i++) {
    info=await call(socket,'status',{},900).catch(()=>null);
    if(!info || info.online || info.paired || info.waitingPhone || info.pairingError || info.code || info.qr)break;
    if(i===0) console.info('Acompanhando a conexão que você já iniciou…');
    await delay(500);
  }
  if(!info) return console.info('A conexão está reservada. Não consegui verificar o WhatsApp. Confira a outra tela do Termux.');
  if(info.online) return console.info('O WhatsApp já está conectado. Use ./painel.sh para gerenciar o bot.');
  if(info.pairingError) return console.info(info.pairingError);
  if(info.code) terminal.code(info.code);
  else if(info.qr) {
    terminal.qr();
    require('../transport/node_modules/qrcode-terminal').generate(info.qr,{small:true});
  } else if(info.waitingPhone) return console.info('Falta o número. Digite na outra tela do Termux ou use ./painel.sh para continuar.');
  else return console.info('A conexão já começou. Use ./painel.sh para acompanhar.');
  console.info('Este é o mesmo pedido. Para acompanhar, use ./painel.sh.');
}

show().catch(()=>{console.error('Confira a conexão com ./painel.sh.');process.exitCode=1;});
