'use strict';

const { mkdirSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { call } = require('./socket.cjs');

async function open() {
  const state = resolve(process.env.YESTE_CPP_STATE || 'state');
  mkdirSync(state,{recursive:true, mode:0o700});
  const socket = join(state,'controle-painel.sock');
  const url = await call(socket,'open',{},500).catch(async () => {
    const server = spawn('flock',['-F','-n','-E','75',join(state,'painel.lock'),process.execPath,join(__dirname,'server.cjs')],{
      detached:true, stdio:'ignore',env:{...process.env,YESTE_CPP_STATE:state},
    });
    let launchError;
    server.on('error',error=>{launchError=error;});
    server.unref();
    for(let attempt=0;attempt<25;attempt++) {
      if(launchError) throw launchError;
      await delay(160);
      try { return await call(socket,'open',{},400); }
      catch {}
    }
    throw new Error('O painel não abriu. Confira se a atualização terminou.');
  });
  if (!/^http:\/\/127\.0\.0\.1:\d{1,5}\/#[-\w]{43}$/.test(url)) throw new Error('Link do painel indisponível.');
  console.info('\n  \x1b[1;30;48;5;156m P7 \x1b[0m  Painel do bot\n\n  Se o navegador não abrir, toque no link.\n\n' + url +
    '\n\n  Guarde este link só para você.\n  O painel fecha após 10 min sem uso.\n');
  spawnSync('termux-open-url', [url], { timeout:5000, stdio:'ignore' });
}
open().catch(error=>{console.error(error.message);process.exitCode=1;});
