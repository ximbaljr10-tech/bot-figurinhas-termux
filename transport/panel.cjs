'use strict';

const { join } = require('node:path');
const { readFileSync } = require('node:fs');
const { normalizeUserJid, participantJids } = require('./group-admins');
const { listen, failure } = require('../painel/socket.cjs');
const { openConfig } = require('../painel/config.cjs');
const adminFlags = new Set(['antilink','anticall2','antichatvoice','antistatus']);

function installPanel({state, conn, core, request, changed, pairing, submitPhone, terminate}) {
  const preferences = openConfig(state);
  let {config} = preferences.read();
  let groups, loading;
  const apply = async () => {
    const next = preferences.read().config;
    const settings = preferences.settings(next);
    await request('local_panel',{settings});
    config = next;
    changed(settings);
  };
  conn.ev.on('connection.update', update => {
    if (update.connection === 'close') groups = undefined;
  });
  function snapshot() {
    let extra=0;
    try {
      const fields=readFileSync('/proc/'+core.pid+'/status','utf8').match(/^VmRSS:\s+(\d+)/m);
      extra=Number(fields?.[1]||0)*1024;
    } catch {}
    const online = !!conn.connected;
    const {method, code, qr, error, source, waitingPhone, requesting} = pairing();
    const paired=!!conn.authState.creds.registered;
    const number = conn.user?.id?.split(/[:@]/)[0] || '';
    return { running:true, online, status:online ? 'online' : paired ? 'connecting' : 'pairing',
      paired, number:paired || online ? number : '', method, code, qr, pairingError:error,
      source, waitingPhone, requesting,
      uptime:Math.floor(process.uptime()), ram:Math.round((process.memoryUsage().rss+extra)/1048576), partial:!extra };
  }
  async function list() {
    if(!conn.connected) throw failure('Conecte o bot para ver seus grupos.');
    if(groups) return groups;
    if(!loading) loading=conn.groupFetchAllParticipating().then(all=>{
      const ids=[conn.user?.id,conn.user?.lid].map(normalizeUserJid).filter(Boolean);
      return Object.entries(all).filter(([id])=>/^\d+(?:-\d+)?@g\.us$/.test(id)).map(([id,g])=>({
        id,name:g.subject || 'Grupo '+id.split('@')[0].slice(-5),
        admin:g.participants.some(p=>p.admin && participantJids(p).some(x=>ids.includes(x)))
      })).sort((a,b)=>a.name.localeCompare(b.name,'pt-BR'));
    }).finally(()=>{loading=null;});
    return groups=await loading;
  }
  async function route(action,data) {
    if(action==='status') return snapshot();
    if(action==='phone') {
      if(!pairing().waitingPhone || !submitPhone?.(data?.phone))
        throw failure('A etapa de digitar o número já mudou. Confira a conexão.');
      return snapshot();
    }
    if(action==='settings') { await apply(); return {}; }
    if(action==='stop' || action==='unlink') return terminate(action);
    if(action==='groups') return list();
    if(action==='group') {
      if(!conn.connected) throw failure('Conecte o bot para ver seus grupos.');
      const g=groups?.find(g=>g.id===data.id);
      if(!g) throw failure('Abra a lista de grupos novamente.');
      const arg={chat:g.id};
      if(data.patch) {
        if(Object.entries(data.patch).some(([k,v])=>adminFlags.has(k) && v && !g.admin)) throw failure('O bot precisa ser administrador.');
        if(Buffer.byteLength(JSON.stringify(data.patch))>12000) throw failure('Diminua o texto de boas-vindas.');
        arg.patch=data.patch;
      }
      return request('local_panel',arg);
    }
    throw failure('Opção indisponível.');
  }
  const bridge = listen(join(state,'bot.sock'),route);
  bridge.ready.then(apply).catch(()=>console.warn('Não consegui preparar o controle pelo painel.'));
  return {get config(){return config;}, stop:bridge.stop};
}

module.exports={installPanel};
