'use strict';
const { join } = require('node:path');
const fs = require('node:fs');
const { randomBytes } = require('node:crypto');
const { normalizeUserJid, participantJids } = require('./group-admins');
const allowed = new Set(['s','cortar','amassar','toimg','perfil','alteradores','dublar']);
const adminFlags = new Set(['antilink','anticall2','antichatvoice','antistatus']);
const textKeys = { name: 38, waiting: 200, unknown: 200 };
const fail = message => { throw Object.assign(new Error(message), { public:true }); };

function installPanel({state,conn,core,request,changed,timeout=600000}) {
  const file = join(state,'painel.json');
  const path = join(state,'painel.sock');
  const base = { name:'P7BOT', prefix:process.env.YESTE_PREFIX || '!', owner:'', disabled:[],
    waiting:'Calma bb p7 já tá terminando...', unknown:'Comando não encontrado, bb. Digita certin ou confere no {prefixo}menu.', photo:'' };
  const owners = process.env.YESTE_OWNERS || '';
  let config = base;
  let revision = 0;
  let server, idle, secret, groups, loading, saving=false;
  const settings = c => ({prefix:c.prefix,disabled:c.disabled,
    owners:[owners,c.owner && c.owner+'@s.whatsapp.net'].filter(Boolean).join(',')});
  function validate(patch) {
    if (!patch || Array.isArray(patch) || typeof patch!=='object') fail('Confira os campos.');
    const next = {...config};
    for (const [k,v] of Object.entries(patch)) {
      if (Object.hasOwn(textKeys,k)) {
        if(typeof v!=='string' || v.trim().length>textKeys[k] || (k==='name' && (!v.trim() || /[\r\n]/.test(v)))) fail('Confira o texto informado.');
        next[k]=v.trim();
      } else if (k==='prefix' && typeof v==='string' && (/^[!+#./]$/.test(v) || v===base.prefix)) next[k]=v;
      else if(k==='owner' && typeof v==='string' && (v==='' || /^[1-9]\d{6,14}$/.test(v))) next[k]=v;
      else if(k==='disabled' && Array.isArray(v) && v.every(x=>allowed.has(x))) next[k]=[...new Set(v)];
      else if(k==='photo' && typeof v==='string' && (v==='' || (v.length<350000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(v)))) next[k]=v;
      else fail('Confira as opções e o número com DDI e DDD.');
    }
    return next;
  }
  function apply(next) {
    config=next;
    changed(settings(config));
  }
  if(fs.existsSync(file)) {
    try {
      apply(validate(JSON.parse(fs.readFileSync(file,'utf8'))));
      request('local_panel',{settings:settings(config)}).catch(()=>console.warn('Confira o painel do bot.'));
    } catch { console.warn('O painel não conseguiu ler painel.json. Configurações padrão em uso.'); }
  }
  function snapshot() {
    let extra=0;
    try {
      const fields=fs.readFileSync('/proc/'+core.pid+'/status','utf8').match(/^VmRSS:\s+(\d+)/m);
      extra=Number(fields?.[1]||0)*1024;
    } catch {}
    return {config,revision,online:!!conn.connected,uptime:Math.floor(process.uptime()),
      ram:Math.round((process.memoryUsage().rss+extra)/1048576),partial:!extra};
  }
  async function save(data) {
    if(data.revision!==revision) fail('O painel mudou. Atualize a página antes de salvar.');
    const next=validate(data.patch);
    if(data.patch.photo) {
      const input=Buffer.from(next.photo.split(',')[1],'base64');
      const jpg=await require('./profile-image.cjs').jpegForProfile(input,true).catch(()=>fail('Escolha outra foto.'));
      next.photo='data:image/jpeg;base64,'+jpg.toString('base64');
      if(next.photo.length>=350000) fail('Escolha uma foto menor.');
    }
    const tmp=file+'.'+randomBytes(8).toString('hex');
    try {
      fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
      await request('local_panel',{settings:settings(next)});
      try {fs.renameSync(tmp,file);}
      catch(error) {await request('local_panel',{settings:settings(config)});throw error;}
      apply(next);
      revision++;
      return snapshot();
    } finally {fs.rmSync(tmp,{force:true});}
  }
  async function list() {
    if(groups) return groups;
    if(!conn.connected) fail('Aguarde a conexão com o WhatsApp.');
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
    if(action==='info') return snapshot();
    if(action==='save') return save(data);
    if(action==='groups') return list();
    if(action==='group') {
      const g=groups?.find(g=>g.id===data.id);
      if(!g) fail('Abra a lista de grupos novamente.');
      const arg={chat:g.id};
      if(data.patch) {
        if(Object.entries(data.patch).some(([k,v])=>adminFlags.has(k) && v && !g.admin)) fail('O bot precisa ser administrador.');
        if(Buffer.byteLength(JSON.stringify(data.patch))>12000) fail('Diminua o texto de boas-vindas.');
        arg.patch=data.patch;
      }
      return request('local_panel',arg);
    }
    fail('Opção indisponível.');
  }
  function close() {
    clearTimeout(idle);
    const old=server;
    server=secret=groups=undefined;
    old?.close();
    old?.closeAllConnections();
  }
  function refresh() { clearTimeout(idle); idle=setTimeout(close,timeout); idle.unref(); }
  function open(socket) {
    socket.on('error',()=>{});
    if(server?.listening) return sendUrl(socket);
    if(server) return socket.end();
    server=require('node:http').createServer({maxHeaderSize:4096,requestTimeout:12000},handle);
    server.on('error',()=>{socket.end();close();});
    server.listen(0,'127.0.0.1',()=>sendUrl(socket));
  }
  function sendUrl(socket) {
    secret=randomBytes(32).toString('base64url');
    refresh();
    socket.end('http://127.0.0.1:'+server.address().port+'/#'+secret);
  }
  async function handle(req,res) {
    const host='127.0.0.1:'+req.socket.localPort;
    const origin='http://'+host;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(value));};
    try {
      if(!secret || req.headers.host!==host || (req.headers.origin && req.headers.origin!==origin)) return send(403,{});
      if(req.method==='GET' && (/^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(req.url) || req.url==='/')) {
        const name=req.url==='/'?'index.html':req.url.slice(1);
        const file=join(__dirname,'../painel/dist',name);
        const mime=name.endsWith('.html')?'text/html':name.endsWith('.js')?'text/javascript':'text/css';
        const bytes=await fs.promises.readFile(file);
        res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'});res.end(bytes);return;
      }
      if(req.method!=='POST' || req.headers.origin!==origin || req.headers.authorization!=='Bearer '+secret ||
          req.headers['content-type']!=='application/json' || !req.url.startsWith('/api/')) return send(403,{});
      const key=secret, chunks=[];
      let size=0;
      for await(const part of req) {
        if((size+=part.length)>360000) return send(413,{error:'Escolha uma foto menor.'});
        chunks.push(part);
      }
      if(key!==secret) return send(403,{});
      const data=JSON.parse(Buffer.concat(chunks).toString());
      const action=req.url.slice(5);
      if(action==='close') { res.once('finish',close); send(200,{}); return; }
      refresh();
      const write=action==='save'||(action==='group' && data.patch);
      if(write && saving) fail('Aguarde a alteração anterior.');
      if(write) saving=true;
      try { send(200,await route(action,data)); }
      finally {if(write) saving=false;}
    } catch(e) {send(400,{error:e.public?e.message:'Não consegui concluir. Confira o bot no Termux.'});}
  }
  // Termux keeps the control socket inside the app's private directory.
  try {
    if(fs.lstatSync(path,{throwIfNoEntry:false})?.isSocket()) fs.unlinkSync(path);
    const control=require('node:net').createServer(open);
    control.on('error',()=>console.warn('Painel indisponível. O bot continua ligado.'));
    control.listen(path,()=>{try{fs.chmodSync(path,0o600)}catch{control.close()}});
    control.unref();
    return {get config(){return config;},stop(){control.close();close();}};
  } catch {return {get config(){return config;},stop:close};}
}
module.exports={installPanel};
