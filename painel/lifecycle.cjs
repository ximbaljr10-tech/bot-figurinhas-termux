'use strict';

const { execFile, spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { setTimeout: delay } = require('node:timers/promises');
const { call, failure } = require('./socket.cjs');
const { transportOwner } = require('./transport-lock.cjs');
const exec = promisify(execFile);
const unavailableMessage = 'A conexão está reservada, mas o painel não recebeu resposta. Se o Termux estiver pedindo o número ou mostrando o código, continue por lá. Para cancelar, pressione Ctrl+C nessa tela do Termux.';

function savedNumber(auth) {
  if (!existsSync(auth)) return '';
  const { DatabaseSync } = require('node:sqlite');
  let db;
  try {
    db = new DatabaseSync(auth,{readOnly:true, timeout:250});
    return db.prepare("SELECT me_jid FROM auth_credentials WHERE session_id='default' AND signed_identity IS NOT NULL")
      .get()?.me_jid?.split(/[:@]/)[0] || '';
  } catch { return null; }
  finally { db?.close(); }
}

function openLifecycle(state, root) {
  const socket = join(state,'bot.sock');
  const lock = join(state,'transport.lock');
  const updateLock = join(state,'update.lock');
  const script = join(root,'ligar.sh');
  const auth = join(state,'wa.sqlite');
  const request = (action, data, timeout) => call(socket, action, data, timeout);
  let launching;
  let startError='';
  async function free(path=lock) {
    try { await exec('flock',['-n','-E','75',path,'true']); return true; }
    catch (error) { if (error.code === 75) return false; throw error; }
  }
  async function status() {
    if (!await free(updateLock)) return {status:'updating', running:false, online:false, uptime:0, ram:0};
    try {
      const connected=await request('status',{},900);
      if(launching) clearTimeout(launching.timer);
      startError='';
      return connected;
    }
    catch (error) {
      if (!['ENOENT','ECONNREFUSED','ECONNRESET','ETIMEDOUT'].includes(error.code)) throw error;
      const held = !await free();
      const number = savedNumber(auth);
      const starting = Boolean(launching && !launching.cancelled && Date.now()<launching.deadline);
      const unavailable=held && !starting;
      return {running:starting || (unavailable ? null : false), online:unavailable ? null : false,
        status:starting ? 'starting' : unavailable ? 'unavailable' : 'off',
        bridgeError:unavailable ? error.code : undefined,
        paired:number===null ? null : !!number, number, uptime:0, ram:0,
        startupError:held || starting ? '' : startError};
    }
  }
  async function start({method, phone}) {
    if (!['saved','qr','code'].includes(method)) throw failure('Escolha uma forma de conectar.');
    if (method === 'code' && !/^[1-9]\d{6,14}$/.test(phone || '')) throw failure('Digite o número com código do país e DDD, tudo junto.');
    const current = await status();
    if (current.status==='updating') throw failure('Aguarde a atualização terminar.');
    if (current.status==='unavailable') throw failure(unavailableMessage);
    if (current.running) {
      // Reuse the process that is already waiting for input in the terminal.
      if (method==='code' && current.waitingPhone) return request('phone',{phone});
      return current;
    }
    if (method === 'saved' && !current.paired) throw failure('Conecte pelo QR ou com seu número primeiro.');
    if (method !== 'saved' && current.paired) throw failure('Use a sessão salva ou desvincule o aparelho antes de conectar outro número.');
    for (const path of ['build/yeste-cpp','transport/node_modules']) {
      if (!existsSync(join(root,path))) throw failure('Termine a instalação com bash instalar.sh no Termux.');
    }
    const args = method==='code' ? ['codigo',phone] : method==='qr' ? ['qr'] : ['sessao'];
    startError='';
    const child = spawn('bash',[script,...args],{cwd:root, detached:true, stdio:'ignore',
      env:{...process.env, YESTE_CPP_STATE:state, P7_PANEL_START:'1'}});
    child.unref();
    const attempt={child,deadline:Date.now()+15000,timer:null,cancelled:false};
    launching=attempt;
    const finish = code => {
      clearTimeout(attempt.timer);
      if(launching===attempt) launching=undefined;
      if(code && !attempt.cancelled && !startError)
        startError='O bot parou ao iniciar. Confira a instalação ou abra ./ligar.sh para ver o erro.';
    };
    child.once('exit',finish);
    child.once('error',()=>finish(1));
    attempt.timer=setTimeout(async()=>{
      if(launching!==attempt || attempt.cancelled) return;
      try { await request('status',{},900); }
      catch {
        if(launching!==attempt || attempt.cancelled) return;
        startError='O bot não terminou de iniciar. Tente ligar novamente.';
        child.kill('SIGTERM');
      }
    },15000);
    attempt.timer.unref();
    // A successful spawn is not proof of a bridge or of an open WhatsApp session.
    await delay(350);
    return status();
  }
  async function stop(action, {duringUpdate=false}={}) {
    if(!duringUpdate && !await free(updateLock)) throw failure('O bot está atualizando.');
    startError='';
    if(launching) launching.cancelled=true;
    if (await free()) {
      if(launching?.child.pid) launching.child.kill('SIGTERM');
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
      if(action==='unlink') throw failure('Desligue o bot antes de esquecer a sessão salva.');
      const child=launching?.child;
      if(child && child.exitCode===null && child.signalCode===null && child.pid) child.kill('SIGTERM');
      else {
        const owner=transportOwner(lock,root);
        if(!owner) throw failure(unavailableMessage+' Nenhum processo foi encerrado.');
        try { process.kill(owner,'SIGTERM'); }
        catch(error) { if(error.code!=='ESRCH') throw error; }
      }
    }
    for(let attempt=0;attempt<44;attempt++) {
      if (await free()) return status();
      await delay(200);
    }
    throw failure('O bot ainda está desligando.');
  }
  return {status, start, stop, request};
}

module.exports={openLifecycle,savedNumber};
