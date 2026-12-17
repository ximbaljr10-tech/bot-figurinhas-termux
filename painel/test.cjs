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
  await assert.rejects(web.post('info'));
  web=again;
  await web.get('close');
  assert.equal((await call(join(state,'bot.sock'),'status')).online,true);
  panel.stop();
  panel=undefined;
  web=open(state);
  assert.equal((await web.get('info')).config.prefix,'#');
  assert.equal((await web.get('status')).running,false);
});

test('Um bot antigo com a trava aparece sem resposta e pode ser parado pelo painel',async t=>{
  const root=fs.mkdtempSync(join(tmpdir(),'p7-old-'));
  const state=join(root,'state');
  fs.mkdirSync(state);
  fs.mkdirSync(join(root,'transport'));
  fs.writeFileSync(join(root,'transport/main.cjs'),'setInterval(()=>{},1000);');
  const child=spawn('flock',['-F',join(state,'transport.lock'),process.execPath,'transport/main.cjs'],
    {cwd:root,stdio:'ignore'});
  t.after(()=>{
    if(child.exitCode===null && child.signalCode===null)child.kill();
    fs.rmSync(root,{recursive:true,force:true});
  });
  const {openLifecycle}=require('./lifecycle.cjs');
  const bot=openLifecycle(state,root);
  await waitFor(async()=>{
    const {transportOwner}=require('./transport-lock.cjs');
    return transportOwner(join(state,'transport.lock'),root)===child.pid;
  });
  assert.equal((await bot.status()).status,'unavailable');
  assert.equal((await bot.stop('stop')).status,'off');
});

test('Atualização para o bot, bloqueia nova partida e preserva a sessão',async t=>{
  const fixture=fs.mkdtempSync(join(tmpdir(),'p7-update-'));
  const state=join(fixture,'state');
  fs.mkdirSync(state);
  fs.mkdirSync(join(fixture,'transport'));
  fs.mkdirSync(join(fixture,'painel'));
  for(const name of ['bot.sh','ligar.sh'])fs.copyFileSync(join(root,name),join(fixture,name));
  for(const name of ['lifecycle.cjs','transport-lock.cjs','parar.cjs','socket.cjs'])
    fs.copyFileSync(join(__dirname,name),join(fixture,'painel',name));
  fs.writeFileSync(join(fixture,'transport/main.cjs'),'setInterval(()=>{},1000);');
  fs.writeFileSync(join(fixture,'instalar.sh'),'touch "$YESTE_CPP_STATE/installing"; sleep 1');
  fs.writeFileSync(join(state,'wa.sqlite'),'session-test');
  const legacy=spawn('flock',['-F',join(state,'transport.lock'),process.execPath,'transport/main.cjs'],
    {cwd:fixture,stdio:'ignore'});
  const {openLifecycle}=require('./lifecycle.cjs');
  const bot=openLifecycle(state,fixture);
  let update;
  t.after(()=>{
    for(const child of [legacy,update])
      if(child && child.exitCode===null && child.signalCode===null)child.kill();
    fs.rmSync(fixture,{recursive:true,force:true});
  });
  await waitFor(async()=> (await bot.status()).status==='unavailable');
  update=spawn('bash',['bot.sh','atualizar'],{
    cwd:fixture,env:{...process.env,YESTE_CPP_STATE:state,PM2_HOME:join(fixture,'pm2')},stdio:'ignore'
  });
  const finished=new Promise(resolve=>update.once('exit',resolve));
  await waitFor(()=>fs.existsSync(join(state,'installing')));
  assert.equal((await bot.status()).status,'updating');
  await assert.rejects(bot.start({method:'qr'}),/Aguarde a atualização/);
  assert.equal(await finished,0);
  assert.equal((await bot.status()).status,'off');
  assert.equal(fs.readFileSync(join(state,'wa.sqlite'),'utf8'),'session-test');
  assert.ok(legacy.signalCode==='SIGTERM' || legacy.exitCode!==null);
});

test('O número digitado pelo painel continua o pedido do Termux sem duplicar',async t=>{
  const state=fs.mkdtempSync(join(tmpdir(),'p7-phone-'));
  const conn={ev:new EventEmitter(),connected:false,authState:{creds:{registered:false}}};
  let requests=0;
  let pending={method:'code',source:'terminal',waitingPhone:true};
  const panel=installPanel({state,conn,core:{pid:process.pid},request:async()=>({}),changed:()=>{},
    pairing:()=>pending,submitPhone:phone=>{
      assert.equal(phone,'5511999999999');
      ++requests;
      pending={method:'code',source:'terminal',code:'ABCD-EFGH'};
      return true;
    }});
  const bot=require('./lifecycle.cjs').openLifecycle(state,root);
  t.after(()=>{
    panel.stop();
    fs.rmSync(state,{recursive:true,force:true});
  });
  const first=await waitFor(async()=>{const info=await bot.status();return info.waitingPhone && info;});
  assert.equal(first.status,'pairing');
  assert.equal(first.online,false);
  assert.equal(first.paired,false);
  assert.equal(first.code,undefined);
  await assert.rejects(bot.start({method:'code',phone:'111'}),/número/);
  const input={method:'code',phone:'5511999999999'};
  assert.equal((await bot.start(input)).code,'ABCD-EFGH');
  assert.equal((await bot.start(input)).code,'ABCD-EFGH');
  assert.equal(requests,1);
});

test('Uma reserva sozinha não comprova que o bot ou o WhatsApp estejam ligados',async t=>{
  const state=fs.mkdtempSync(join(tmpdir(),'p7-locked-'));
  const unknown=spawn('flock',['-F',join(state,'transport.lock'),'sleep','30'],{stdio:'ignore'});
  t.after(()=>{
    unknown.kill();
    fs.rmSync(state,{recursive:true,force:true});
  });
  const bot=require('./lifecycle.cjs').openLifecycle(state,root);
  const actual=await waitFor(async()=>{const value=await bot.status();return value.status==='unavailable' && value;});
  assert.equal(actual.online,null);
  assert.equal(actual.running,null);
  assert.equal(actual.paired,false);
  assert.equal(actual.bridgeError,'ENOENT');
  await assert.rejects(bot.start({method:'qr'}),/reservada/);
  await assert.rejects(bot.stop('stop'),/Nenhum processo foi encerrado/);
  assert.equal(unknown.signalCode,null);
  assert.equal(unknown.exitCode,null);
});

test('Menu respeita prefixo, preferências e edição salva offline',async t=>{
  const {menuText}=await import('./menu.mjs');
  const state=fs.mkdtempSync(join(tmpdir(),'p7-menu-'));
  t.after(()=>fs.rmSync(state,{recursive:true,force:true}));
  const config=require('./config.cjs').openConfig(state);
  fs.writeFileSync(join(state,'painel.json'),JSON.stringify({name:'Meu bot',prefix:'#',disabled:['cortar']}));
  const old=config.read();
  assert.equal(old.config.hidePhoto,false);
  const base=menuText(old.config);
  assert.match(base,/Meu bot/);
  assert.match(base,/#amassar/);
  assert.doesNotMatch(base,/cortar/);
  assert.match(menuText(old.config,'+','menuadm'),/\+castigo/);
  assert.match(menuText(old.config,'!','menuconfig'),/!grupo a/);
  await config.save({patch:{menuText:'*{nome}* · !s',hidePhoto:true},revision:old.revision});
  const current=config.read();
  assert.equal(menuText(current.config),'*Meu bot* · #s');
  assert.equal(current.config.hidePhoto,true);
  await assert.rejects(config.save({patch:{menuText:'a'.repeat(901)},revision:current.revision}),/Confira/);
  await config.save({patch:{menuText:'',hidePhoto:false},revision:current.revision});
  assert.equal(menuText(config.read().config),base);
});
