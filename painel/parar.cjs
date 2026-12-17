'use strict';

const { resolve } = require('node:path');
const {mkdirSync} = require('node:fs');
const {openLifecycle} = require('./lifecycle.cjs');

const root=resolve(__dirname,'..');
const state=resolve(process.env.YESTE_CPP_STATE || 'state');
mkdirSync(state,{recursive:true,mode:0o700});
openLifecycle(state,root).stop('stop',{duringUpdate:process.argv[2]==='--atualizando'}).catch(error=>{
  console.error(error.public ? error.message : 'Não consegui desligar o bot. Confira a sessão no Termux.');
  process.exitCode=1;
});
