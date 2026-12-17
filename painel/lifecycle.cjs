'use strict';

const { execFile, spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { call, failure } = require('./socket.cjs');
const exec = promisify(execFile);

function openLifecycle(state, root) {
  const socket = join(state,'bot.sock');
  const lock = join(state,'transport.lock');
  const script = join(root,'ligar.sh');
  const auth = join(state,'wa.sqlite');
  const request = (action, data, timeout) => call(socket, action, data, timeout);
  async function free() {
    try { await exec('flock',['-n','-E','75',lock,'true']); return true; }
    catch (error) { if (error.code === 75) return false; throw error; }
  }
  function savedNumber() {
    if (!existsSync(auth)) return '';
    const { DatabaseSync } = require('node:sqlite');
    let db;
    try {
      db = new DatabaseSync(auth,{readOnly:true, timeout:250});
      return db.prepare("SELECT me_jid FROM auth_credentials WHERE session_id='default' AND signed_identity IS NOT NULL")
        .get()?.me_jid?.split(/[:@]/)[0] || '';
    } catch { return ''; }
    finally { db?.close(); }
  }
  async function status() {
    try { return await request('status',{},900); }
    catch (error) {
      if (!['ENOENT','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(error.code)) throw error;
      const running = !await free();
      const number = savedNumber();
      return { running, online:false, status:running ? 'starting' : 'off',
        paired:!!number, number, uptime:0, ram:0 };
    }
  }
  async function start({method, phone}) {
    if (!['saved','qr','code'].includes(method)) throw failure('Escolha uma forma de conectar.');
    if (method === 'code' && !/^[1-9]\d{6,14}$/.test(phone || '')) throw failure('Digite o número com código do país e DDD, tudo junto.');
    const current = await status();
    if (current.running) {
      if (current.online && method === 'saved') return current;
      throw failure('O bot já está aberto. Desligue antes de iniciar uma nova conexão.');
    }
    if (method === 'saved' && !current.paired) throw failure('Conecte pelo QR ou com seu número primeiro.');
    if (method !== 'saved' && current.paired) throw failure('Use a sessão salva ou desvincule o aparelho antes de conectar outro número.');
    for (const path of ['build/yeste-cpp','transport/node_modules']) {
      if (!existsSync(join(root,path))) throw failure('Termine a instalação com bash instalar.sh no Termux.');
    }
    const args = method==='code' ? ['codigo',phone] : method==='qr' ? ['qr'] : ['sessao'];
    const child = spawn('bash',[script,...args],{cwd:root, detached:true, stdio:'ignore',
      env:{...process.env, YESTE_CPP_STATE:state, P7_PANEL_START:'1'}});
    child.unref();
    return new Promise((resolve,reject) => {
      const dead = (error) => { clearTimeout(timer); reject(error); };
      child.once('error', dead);
      child.once('exit', () => dead(failure('O bot não iniciou. Abra ./ligar.sh no Termux para ver o erro.')));
      const timer = setTimeout(() => {
        child.removeListener('error',dead);
        child.removeAllListeners('exit');
        resolve({running:true, online:false, status:'starting', paired:current.paired, number:current.number, uptime:0, ram:0});
      }, 350);
    });
  }
  async function stop(action) {
    if (await free()) {
      if (action === 'unlink') {
        // A stopped process has no active connection to revoke. Remove its local
        // session while holding the same lock used by both start methods.
        try { await exec('flock',['-n','-E','75',lock,process.execPath,'-e',
          "for(const suffix of ['', '-wal', '-shm', '-journal'])require('node:fs').rmSync(process.argv[1]+suffix,{force:true})",auth]); }
        catch (error) { if (error.code === 75) throw failure('O bot acabou de ligar. Desligue antes de tentar novamente.'); throw error; }
      }
      return status();
    }
    try { await request(action,{},action==='unlink'?21000:3000); }
    catch (error) {
      if (error.public) throw error;
      if (await free()) return status();
      throw failure('O bot ainda está iniciando. Aguarde um pouco ou desligue pelo Termux.');
    }
    for(let attempt=0;attempt<44;attempt++) {
      if (await free()) return status();
      await delay(200);
    }
    throw failure('O bot ainda está desligando.');
  }
  return {status, start, stop, request};
}

module.exports={openLifecycle};
