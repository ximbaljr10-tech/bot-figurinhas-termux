'use strict';
// Run with node painel/test.cjs from the repository root.
const fs=require('node:fs');
const {join}=require('node:path');
const assert=require('node:assert/strict');
const {tmpdir}=require('node:os');
const {connect}=require('node:net');
const {test}=require('node:test');
const {installPanel}=require('../transport/panel.cjs');

test('Painel local, chave temporária, acesso aos grupos e tempo de uso',async t=>{
  const state=fs.mkdtempSync(join(tmpdir(),'panel-'));
  const conn={connected:true,user:{id:'123@s.whatsapp.net'},groupFetchAllParticipating:async()=>({
    '456@g.us':{subject:'Teste',participants:[]}
  })};
  const panel=installPanel({state,conn,core:{pid:process.pid},request:async()=>({}),changed:()=>{},timeout:900});
  t.after(()=>{panel.stop();fs.rmSync(state,{recursive:true,force:true})});
  const open=()=>new Promise((resolve,reject)=>{
    const socket=connect(join(state,'painel.sock'));
    let url='';
    socket.on('data',c=>url+=c).on('error',reject).on('end',()=>resolve(new URL(url)));
  });
  const first=await open();
  assert.equal(first.hostname,'127.0.0.1');
  const post=(path,data,origin=first.origin)=>fetch(first.origin+'/api/'+path,{
    method:'POST',headers:{Origin:origin,Authorization:'Bearer '+first.hash.slice(1),'Content-Type':'application/json'},
    body:JSON.stringify(data)
  }).then(r=>r.status);
  assert.equal(await post('info',{},'https://example.org'),403);
  assert.equal(await post('info',{}),200);
  assert.equal(await post('groups',{}),200);
  assert.equal(await post('group',{id:'456@g.us',patch:{antilink:true}}),400);
  assert.equal(await post('group',{id:'123@g.us'}),400);
  assert.equal(await post('save',{revision:0,patch:{owner:'invalid'}}),400);
  assert.equal(await post('save',{revision:0,patch:{name:'Meu bot'}}),200);
  assert.equal(panel.config.name,'Meu bot');
  assert.equal(await post('save',{revision:0,patch:{name:'Antigo'}}),400);
  const next=await open();
  assert.notEqual(first.hash,next.hash);
  assert.equal(await post('info',{}),403);
  await new Promise(resolve=>setTimeout(resolve,1100));
  await assert.rejects(fetch(next));
});
