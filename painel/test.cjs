'use strict';

const fs = require('node:fs');
const {join, resolve} = require('node:path');
const assert = require('node:assert/strict');
const {tmpdir} = require('node:os');
const {execFileSync, spawn} = require('node:child_process');
const {EventEmitter} = require('node:events');
const {setTimeout: delay} = require('node:timers/promises');
const {test} = require('node:test');
const {call} = require('./socket.cjs');
const {installPanel} = require('../transport/panel.cjs');

const root = resolve(__dirname,'..');
function open(state) {
  const output = execFileSync(process.execPath,[join(__dirname,'abrir.cjs')],{
    encoding:'utf8', env:{...process.env,YESTE_CPP_STATE:state}
  });
  const url = new URL(output.match(/http[^\s]+/)[0]);
  const post = (action, data={}, origin=url.origin, token=url.hash.slice(1)) =>
    fetch(url.origin+'/api/'+action,{method:'POST',
      headers:{Origin:origin,Authorization:'Bearer '+token,'Content-Type':'application/json'},
      body:JSON.stringify(data)
    });
  const get = async (action, data) => {
    const response = await post(action,data);
    assert.equal(response.status,200);
    return response.json();
  };
  return {url,post,get};
}
async function waitFor(fn) {
  for (let attempt=0;attempt<80;attempt++) {
    try {const value=await fn();if(value)return value;} catch {}
    await delay(50);
  }
  throw Error('Estado esperado não chegou.');
}

test('Painel abre e salva sem bot, reconhece o bot ligado e persiste após desligar',async t=>{
  const state=fs.mkdtempSync(join(tmpdir(),'p7-panel-'));
  let panel, web;
  t.after(async()=>{
    panel?.stop();
    await web?.get('close').catch(()=>{});
    fs.rmSync(state,{recursive:true,force:true});
  });
  web=open(state);
  const offline=await web.get('info');
  assert.equal(offline.running,false);
  assert.equal(offline.online,false);
  assert.equal((await web.post('info',{},'https://example.org')).status,403);
  assert.equal((await web.post('info',{},web.url.origin,'wrong')).status,403);
  assert.equal((await web.post('groups')).status,400);
  const saved=await web.get('save',{revision:offline.revision,patch:{name:'Meu bot offline',waiting:'Oi'}});
  assert.equal(saved.config.name,'Meu bot offline');
  assert.equal((await web.post('save',{revision:offline.revision,patch:{name:'Outra aba'}})).status,400);
  assert.equal((await web.post('start',{method:'code',phone:'111'})).status,400);

  const conn={ev:new EventEmitter(), connected:true, authState:{creds:{registered:true}},
    user:{id:'5511999999999@s.whatsapp.net'}, groupFetchAllParticipating:async()=>({
      '456@g.us':{subject:'Teste',participants:[]}
    })};
  let applied;
  panel=installPanel({state,conn,core:{pid:process.pid},request:async()=>({}),changed:settings=>applied=settings,
    pairing:()=>({}),terminate:async()=>({})});
  await waitFor(()=>call(join(state,'bot.sock'),'status'));
  assert.equal(panel.config.name,'Meu bot offline');
  assert.equal((await web.get('status')).online,true);
  assert.equal((await web.get('groups'))[0].name,'Teste');
  assert.equal((await web.post('group',{id:'456@g.us',patch:{antilink:true}})).status,400);
  const live=await web.get('save',{revision:saved.revision,patch:{prefix:'#'}});
  assert.equal(live.live,true);
  assert.equal(applied.prefix,'#');
  assert.equal(panel.config.prefix,'#');
  const again=open(state);
  assert.equal((await web.post('info')).status,403);
  web=again;
  await web.get('close');
  assert.equal((await call(join(state,'bot.sock'),'status')).online,true);
  panel.stop();
  panel=undefined;
  web=open(state);
  assert.equal((await web.get('info')).config.prefix,'#');
  assert.equal((await web.get('status')).running,false);
});
