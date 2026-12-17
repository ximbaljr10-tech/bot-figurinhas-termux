import React, {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ArrowLeft,ArrowUpRight,Check,Camera,ChevronRight,Clock3,Heart,LogOut,MessageCircleMore,
  Pencil,RefreshCw,Search,SlidersHorizontal,UsersRound,MemoryStick,ShieldCheck,
  Sticker,LoaderCircle,UserRoundCog,Power} from 'lucide-react';
import {Connection} from './connection.jsx';
import {defaultMenu,menuText} from '../menu.mjs';
import './style.css';

const key=location.hash.slice(1) || sessionStorage.getItem('session');
if (key) sessionStorage.setItem('session',key);
history.replaceState(null,'','/');
window.addEventListener('hashchange',()=>{ if(location.hash) location.reload() });
const ended='Abra o painel de novo pelo Termux.';
async function api(action,data={}) {
  if(!key) throw Error(ended);
  const r=await fetch('/api/'+action,{method:'POST',headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},
    body:JSON.stringify(data),signal:AbortSignal.timeout(34000)}).catch(()=>{throw Error(ended)});
  if(r.status===403) throw Error(ended);
  const value=await r.json();
  if(!r.ok) throw Error(value.error || 'Não consegui salvar. Confira os campos.');
  return value;
}
const items=[
  ['identity','Meu bot','Nome, foto e menu',UserRoundCog],
  ['groups','Grupos','Boas-vindas',UsersRound],
  ['messages','Mensagens','Respostas do bot',MessageCircleMore],
  ['commands','Comandos','O que fica ligado',SlidersHorizontal]
];
const commands=[
  ['s','Criar figurinhas','s, st, sticker, figurinha e tofig'],['amassar','Amassar','Deixar a figurinha quadrada'],
  ['cortar','Cortar','Recortar o centro da figurinha'],['dublar','Dublar','Usar um áudio na figurinha'],
  ['toimg','Criar imagem','Transformar figurinha em imagem'],['perfil','Perfil','Mostrar o perfil de alguém'],
  ['alteradores','Efeitos','Alterar o áudio ou o vídeo']
];
const protection=[
 ['antilink','Bloquear links','Apaga o link e dá uma advertência.'],
 ['antistatus','Bloquear menções no status','Remove quem marcar o grupo no status.'],
 ['anticall2','Bloquear chamadas','Remove quem iniciar uma chamada.'],
 ['antichatvoice','Bloquear chat de voz','Remove quem iniciar um chat de voz.']
];
function Mascot(){
 return <svg className="bot" aria-hidden="true" viewBox="0 0 160 148">
  <defs>
   <linearGradient id="shell" x2=".45" y2="1"><stop stopColor="#fff"/><stop offset=".55" stopColor="#e2ece4"/><stop offset=".84" stopColor="#98aaa0"/><stop offset="1" stopColor="#648371"/></linearGradient>
   <linearGradient id="ear" x2=".2" y2="1"><stop stopColor="#a9b5b3"/><stop offset=".48" stopColor="#41584f"/><stop offset="1" stopColor="#12281e"/></linearGradient>
   <linearGradient id="face" x2=".5" y2="1"><stop stopColor="#344740"/><stop offset=".5" stopColor="#0d1816"/><stop offset="1" stopColor="#020d07"/></linearGradient>
  </defs>
  <g transform="rotate(10 84 80)">
   <rect x="44" y="106" width="82" height="70" rx="33" fill="url(#shell)"/>
   <rect x="58" y="99" width="57" height="23" rx="10" fill="#15241c"/>
   <path d="M75 41V19" stroke="#99bca3" strokeWidth="5"/><circle cx="75" cy="16" r="7" fill="#c8ff94"/>
   <rect x="9" y="54" width="148" height="48" rx="21" fill="url(#ear)" stroke="#d2dfd4" strokeWidth="2"/>
   <path d="M13 68v21m140-23v20" stroke="#baff70" strokeWidth="4" strokeLinecap="round"/>
   <rect x="20" y="28" width="125" height="89" rx="40" fill="url(#shell)" stroke="#eef8eb" strokeWidth="1.5"/>
   <rect x="28" y="38" width="105" height="66" rx="29" fill="url(#face)" stroke="#3b5347" strokeWidth="3"/>
   <path d="M46 74q8-20 19 0m27 0q8-20 19 0" stroke="#a9ff75" strokeWidth="7" fill="none" strokeLinecap="round" className="eyes"/>
   <path d="M79 130c-6-8-16 2-1 10 16-8 7-18 1-10" fill="#335b46"/>
  </g><path d="M19 11l2 9 9 3-9 2-2 10-3-10-9-2 9-3z" fill="#d2ff9b"/>
 </svg>
}
function Switch({label,detail,value,change,disabled}) {
 return <button type="button" className="switch" role="switch" aria-checked={!!value} disabled={disabled}
   onClick={()=>change(!value)}><span>{label}{detail&&<small>{detail}</small>}</span><i/></button>
}
function Field({label,hint,children}){
 return <label className="field">{label}{children}{hint&&<small>{hint}</small>}</label>
}
async function reducePhoto(file){
 if(!file || !/^image\/(jpeg|webp|png)$/.test(file.type)||file.size>10*1024*1024) throw Error('Escolha uma foto JPG, PNG ou WebP de até 10 MB.');
 const img=await createImageBitmap(file,{resizeWidth:640,resizeQuality:'medium'}).catch(()=>{throw Error('Não consegui abrir essa foto.')});
 const canvas=document.createElement('canvas'),scale=Math.min(1,640/Math.max(img.width,img.height));
 canvas.width=Math.max(1,Math.round(img.width*scale));
 canvas.height=Math.max(1,Math.round(img.height*scale));
 const context=canvas.getContext('2d');
 context.fillStyle='#102118';
 context.fillRect(0,0,canvas.width,canvas.height);
 context.drawImage(img,0,0,canvas.width,canvas.height);
 img.close();
 return canvas.toDataURL('image/jpeg',.84);
}
function Duration({value}) {
 const min=Math.floor(value/60);
 return min?Math.floor(min/60)+'h '+(min%60)+'min':'< 1 min';
}
function MenuEditor({draft, change, run, busy}) {
 const photo=draft.hidePhoto ? '' : draft.photo || '/menu.jpg';
 const template=defaultMenu(draft.disabled);
 function setPhoto(value,hidden=false) {
   change('photo',value);
   change('hidePhoto',hidden);
 }
 return <>
  <h3>Foto do menu</h3>
  <div className="menu-cover">
   {photo ? <img src={photo} alt="Foto do menu"/> : <small>O menu será enviado só com texto.</small>}
   <div>
    <label className="photo"><Camera/>{photo?'Trocar foto':'Escolher foto'}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={busy}
      onChange={e=>{const f=e.target.files[0];if(f)run(async()=>setPhoto(await reducePhoto(f)));e.target.value=''}}/></label>
    {photo && <button className="plain" disabled={busy} onClick={()=>setPhoto('',true)}>Remover foto</button>}
    {(draft.photo || draft.hidePhoto) && <button className="plain" disabled={busy} onClick={()=>setPhoto('')}>Usar foto original</button>}
   </div>
  </div>
  <Field label="Nome no menu" hint="Seu perfil do WhatsApp continua igual."><input value={draft.name} maxLength={38} onChange={e=>change('name',e.target.value)}/></Field>
  <details className="menu-edit">
    <summary>Editar texto do {draft.prefix}menu</summary>
    <Field label="Mensagem do menu" hint="Use {nome} para mostrar o nome do bot e ! antes de cada comando. O bot troca pelo símbolo do grupo.">
      <textarea rows={9} maxLength={900} value={draft.menuText ?? template}
        onChange={e=>change('menuText',e.target.value)}/>
    </Field>
    <button className="plain" onClick={()=>change('menuText',null)}>Restaurar texto original</button>
    <small>O texto original acompanha os comandos que você liga e desliga. No personalizado, você escolhe o que aparece.</small>
  </details>
  <details className="menu-edit">
    <summary>Ver como fica no grupo</summary>
    <div className="bubble">{photo&&<img src={photo} alt=""/>}{menuText({...draft,menuText:draft.menuText?.trim()}).split('\n').map((line,i)=>
      <div key={i} className={line.startsWith('> ')?'menu-note':''}>{!line?'\u00a0':line.replace(/^> /,'').split(/(\*[^*]+\*)/).map((part,k)=>k%2?<strong key={k}>{part.slice(1,-1)}</strong>:part)}</div>)}</div>
  </details>
 </>
}
function App(){
 const [info,setInfo]=useState(null), [page,setPage]=useState('home'), [busy,setBusy]=useState(false);
 const [draft,setDraft]=useState({}), [err,error]=useState(''), [notice,toast]=useState('');
 const [groups,setGroups]=useState(null),[group,select]=useState(null),[initial,setInitial]=useState({}),[query,search]=useState('');
 const [confirm,ask]=useState(false);
 const mergeStatus=value=>setInfo(current=>({config:current.config,revision:current.revision,...value}));
 const change=(k,v)=>{setDraft(c=>({...c,[k]:v}));error('');ask(false)};
 async function run(fn){
   if(busy)return;
   setBusy(true);error('');
   try{await fn()}catch(e){if(e.message===ended)setPage('closed');else error(e.message)}
   finally{setBusy(false)}
 }
 useEffect(()=>{run(async()=>setInfo(await api('info')))},[]);
 useEffect(()=>{
   if(!info || page==='closed' || busy) return;
   let current=true;
   async function refresh(){
     if(document.hidden)return;
     try {const value=await api('status');if(current)mergeStatus(value)}
     catch(e){if(current&&e.message===ended)setPage('closed')}
   }
   const id=setInterval(refresh,2000);
   return ()=>{current=false;clearInterval(id)}
 },[!!info,page,busy]);
 useEffect(()=>{window.scrollTo(0,0)},[page]);
 useEffect(()=>{if(!notice)return;const id=setTimeout(()=>toast(''),3000);return()=>clearTimeout(id)},[notice]);
 function move(next,base=info.config){
   const fields=next==='identity' ? {...base,menuText:base.menuText || null} : base;
   setDraft(fields); setInitial(fields);setPage(next);error('');toast('');ask(false);
 }
 function open(next){
   move(next);
   if(next==='groups' && !groups) loadGroups();
 }
 function loadGroups(){if(info.online)run(async()=>setGroups(await api('groups')))}
 function control(action, data){
   run(async()=>{
     mergeStatus(await api(action,data));
     if(action!=='start')setGroups(null);
   });
 }
 function edit(g){run(async()=>{const v=await api('group',{id:g.id});select(g);move('edit',v)})}
 const patch=Object.fromEntries(Object.entries(draft).filter(([k,v])=>v!==initial[k]));
 const dirty=Object.keys(patch).length>0;
 const home=page==='home',inGroup=page==='edit',form=['identity','messages','commands','edit'].includes(page);
 const high=inGroup?protection.some(([k])=>patch[k]):!!patch.owner;
 const back=()=>move(inGroup?'groups':'home');
 function save(){
   if(high&&!confirm){ask(true);return}
   run(async()=>{
     if(inGroup)await api('group',{id:group.id,patch});
     else {
       if('menuText' in patch) {
         patch.menuText=(patch.menuText || '').trim();
         if(patch.menuText===defaultMenu(draft.disabled))patch.menuText='';
       }
       const updated=await api('save',{patch,revision:info.revision});
       setInfo(updated);
       back();toast(updated.live===false?'Salvo para quando o bot ligar.':'Alterações salvas no bot');
       return;
     }
     back();toast('Alterações salvas no bot');
   })
 }
 const filtered=groups?.filter(g=>g.name.toLowerCase().includes(query.toLowerCase()));
 const online=info?.online;
 const status=online?'Conectado':{starting:'Ligando', connecting:'Conectando', pairing:info?.waitingPhone?'Falta o número':'Pareando', updating:'Atualizando', unavailable:'Sem resposta'}[info?.status] || 'Desligado';
 if(page==='closed')return <section className="closed"><Heart/><h1>Painel fechado</h1><p>Para abrir de novo, use este comando no Termux.</p><pre>./painel.sh</pre></section>;
 if(!info)return <section className="closed">{err?<p>{err}</p>:<LoaderCircle className="spin"/>}</section>;
 return <>
 <header>{home?<strong><b>P7</b> PSevens</strong>:<button className="back" onClick={back} disabled={busy}><ArrowLeft/>Voltar</button>}
 <span className={'status '+(online?'on':'')}><i/>{status}</span></header>
 {notice&&<div className="toast" role="status"><Check/>{notice}</div>}
 {home?<><section className="hero">
   <div><small>MEU BOT</small><h1>{info.config.name}</h1>
   <button onClick={()=>open('identity')}><Pencil size={15}/>Editar perfil</button></div>
   {info.config.photo?<img alt="Foto do menu" src={info.config.photo}/>:<Mascot/>}
 </section>
 <button className="connection-entry" onClick={()=>move('connection')}>
   <Power/><span>{online?'Gerenciar conexão':info.status==='updating'?'Atualização em andamento':info.status==='unavailable'?'Verificar conexão':info.status==='pairing'?'Continuar conexão':info.running?'Ver conexão':info.paired?'Ligar bot':'Conectar WhatsApp'}</span><ChevronRight/>
 </button>
 {info.running&&info.ram>0&&<div className="stats">
   <span><Clock3/> <span>{online?'Ligado há':'Aberto há'}<strong><Duration value={info.uptime}/></strong></span></span>
   <span><MemoryStick/> <span>{info.partial?'RAM da conexão':'Memória em uso'}<strong>{info.ram} MB</strong></span></span>
   <button aria-label="Atualizar dados" onClick={()=>run(async()=>{setInfo(await api('info'));toast('Dados atualizados')})} disabled={busy}><RefreshCw className={busy?'spin':''}/></button>
 </div>}
 <h2>O que quer mudar?</h2>
 <nav>{items.map(([id,label,desc,Icon])=><button key={id} onClick={()=>open(id)} disabled={busy}>
   <span className="tile"><Icon/><ArrowUpRight/></span>{label}<small>{desc}</small></button>)}</nav>
 <button className="exit" onClick={()=>run(async()=>{await api('close');sessionStorage.clear();setPage('closed')})}><LogOut/>Fechar painel</button>
 <small className="center">Fechar o painel mantém o bot como está.</small>
 </>:<h1>{inGroup?group.name:page==='connection'?'Conexão do WhatsApp':items.find(i=>i[0]===page)?.[1]}</h1>}
 {page==='connection'&&<Connection info={info} busy={busy}
   onStart={(method,phone)=>control('start',{method,phone})} onStop={()=>control('stop')} onUnlink={()=>control('unlink')} onRefresh={()=>control('status')}/>}
 {page==='identity'&&<>
  <MenuEditor draft={draft} change={change} run={run} busy={busy}/>
  <h3>Símbolo dos comandos</h3>
  <div className="symbols">{[...new Set(['!','#','.','/','+',initial.prefix])].map(p=><button key={p} aria-pressed={draft.prefix===p} onClick={()=>change('prefix',p)}>{p}</button>)}</div>
  <small>Exemplo de uso <b>{draft.prefix}s</b> e <b>{draft.prefix}menu</b>. Grupos com vários símbolos mantêm a própria lista.</small>
  <Field label="Outro dono (opcional)" hint="Esse número poderá administrar o bot. Use o código do país e o DDD.">
  <input type="tel" inputMode="numeric" placeholder="5511999999999" autoComplete="off" maxLength={15} value={draft.owner} onChange={e=>change('owner',e.target.value.replace(/\D/g,''))}/></Field>
 </>}
 {page==='messages'&&<>
  <p>Escreva do seu jeito. Deixe em branco para o bot ficar em silêncio.</p>
  <Field label="Ao fazer uma figurinha"><textarea rows={3} maxLength={200} value={draft.waiting} onChange={e=>change('waiting',e.target.value)}/></Field>
  <Field label="Quando errarem um comando" hint={'Escreva {prefixo}menu para mostrar '+draft.prefix+'menu.'}><textarea rows={4} maxLength={200} value={draft.unknown} onChange={e=>change('unknown',e.target.value)}/></Field>
  <h3>Como aparece no grupo</h3><div className="bubble">{draft.waiting||'Sem mensagem de espera'}</div>
 </>}
 {page==='commands'&&<>
 <p>Escolha o que o bot responde em todos os grupos.</p>
 <div className="list">{commands.map(([id,label,hint])=><Switch key={id} label={label} detail={id==='s'?hint:draft.prefix+id+' · '+hint}
 value={!draft.disabled.includes(id)} change={on=>change('disabled',on?draft.disabled.filter(x=>x!==id):[...draft.disabled,id])}/>)}</div>
 <small>As figurinhas automáticas são configuradas em Grupos.</small>
 </>}
 {page==='groups'&&<>
 <p>Escolha um grupo para mudar as regras dele.</p>
 {!online?<button className="plain" onClick={()=>move('connection')}>Conectar para ver grupos<ChevronRight/></button>:
 busy?<div className="loading"><LoaderCircle className="spin"/>Carregando…</div>:!groups?<button className="plain" onClick={loadGroups}>Carregar grupos</button>:<>
 <div className="search"><Search/><input placeholder="Buscar grupo" aria-label="Buscar grupo" value={query} onChange={e=>search(e.target.value)}/></div>
 <div className="list">{filtered.map(g=><button className="group" key={g.id} onClick={()=>edit(g)}><UsersRound/><span>{g.name}<small>{g.admin?'Bot é administrador':'Bot é participante'}</small></span><ChevronRight/></button>)}</div>
 {!filtered.length&&<p>Nenhum grupo encontrado.</p>}</>}
 </>}
 {inGroup&&<>
  <h3><Sticker/>No grupo</h3>
  <div className="list">
   <Switch label="Figurinhas automáticas" detail="Converte fotos e vídeos sem pedir." value={draft.autosticker} change={v=>change('autosticker',v)}/>
   <Switch label="Brincadeiras" value={draft.brincadeiras} change={v=>change('brincadeiras',v)}/>
   <Switch label="Boas-vindas" value={draft.bemvindo} change={v=>change('bemvindo',v)}/>
  </div>
  {draft.bemvindo&&<Field label="Mensagem para quem entrar" hint="Use @usuario para marcar quem chegou."><textarea rows={3} maxLength={450} placeholder="Bem-vindo, @usuario! 👋" value={draft.legendabv} onChange={e=>change('legendabv',e.target.value)}/></Field>}
  <h3><ShieldCheck/>Proteção</h3>
  {!group.admin&&<p>O bot precisa ser administrador para ativar essas regras.</p>}
  <div className="list">{protection.map(([id,label,detail])=><Switch key={id} label={label} detail={detail} value={draft[id]}
   disabled={!group.admin&&!draft[id]} change={v=>change(id,v)}/>)}</div>
 </>}
 {form?<footer>{err&&<p role="alert">{err}</p>}
 {confirm&&<p>{inGroup?'Ativar essas regras de moderação em '+group.name+'?':'Permitir que +'+draft.owner+' administre o bot?'}</p>}
 <button className="save" disabled={busy||!dirty} onClick={save}>{busy?<LoaderCircle className="spin"/>:<Check/>}{confirm?'Confirmar e salvar':'Salvar alterações'}</button>
 {confirm&&<button className="plain" onClick={()=>ask(false)}>Cancelar</button>}</footer>:err&&<p role="alert">{err}</p>}
 </>
}
createRoot(document.getElementById('root')).render(<App/>);
