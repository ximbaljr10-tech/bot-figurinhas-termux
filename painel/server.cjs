'use strict';

const fs = require('node:fs');
const { join, resolve } = require('node:path');
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { listen, failure } = require('./socket.cjs');
const { openConfig } = require('./config.cjs');
const { openLifecycle } = require('./lifecycle.cjs');

const state = resolve(process.env.YESTE_CPP_STATE || 'state');
const root = resolve(__dirname, '..');
const preferences = openConfig(state);
const bot = openLifecycle(state,root);
const timeout = 600000;
let idle, key, saving = false;
let lastQR, imageQR;
function refresh() { clearTimeout(idle); idle = setTimeout(close,timeout); }
function close() { control.stop(); web.close(); web.closeAllConnections(); clearTimeout(idle); }
function qrImage(text) {
  if (!text) { lastQR = imageQR = undefined; return ''; }
  if (text === lastQR) return imageQR;
  const QRCode = require('../transport/node_modules/qrcode-terminal/vendor/QRCode');
  const { L } = require('../transport/node_modules/qrcode-terminal/vendor/QRCode/QRErrorCorrectLevel');
  const qr = new QRCode(-1,L);
  qr.addData(text);
  qr.make();
  const size=qr.getModuleCount();
  let path='';
  for(let y=0;y<size;y++) for(let x=0;x<size;x++) if(qr.isDark(y,x)) path+=`M${x+4} ${y+4}h1v1h-1z`;
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size+8} ${size+8}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="white"/><path d="${path}"/></svg>`;
  imageQR = 'data:image/svg+xml;base64,'+Buffer.from(svg).toString('base64');
  lastQR = text;
  return imageQR;
}
function withImage(status) {
  const {qr,...rest} = status;
  return {...rest, qr:qrImage(qr)};
}
async function route(action,data) {
  if (!data || typeof data!=='object' || Array.isArray(data)) throw failure('Confira os campos.');
  if (action==='status') return withImage(await bot.status());
  if (action==='info') return {...preferences.read(), ...withImage(await bot.status())};
  if (action==='start') return withImage(await bot.start(data));
  if (action==='stop' || action==='unlink') return withImage(await bot.stop(action));
  if (action==='save') {
    const saved=await preferences.save(data);
    const status=await bot.status();
    let live=status.status!=='unavailable' && status.status!=='updating';
    if(status.running) {
      try { await bot.request('settings',{},9000); }
      catch { live=false; }
    }
    return {...saved, ...withImage(status), live};
  }
  if (action==='groups' || action==='group') {
    if (!(await bot.status()).online) throw failure('Conecte o bot para ver seus grupos.');
    return bot.request(action,data,18000);
  }
  throw failure('Opção indisponível.');
}

const web=createServer({maxHeaderSize:4096,requestTimeout:12000}, async (req,res)=>{
  const host='127.0.0.1:'+req.socket.localPort;
  const origin='http://'+host;
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('Referrer-Policy','no-referrer');
  res.setHeader('Content-Security-Policy',"default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
  const send=(status,value)=>{res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(value));};
  try {
    if(!key || req.headers.host!==host || (req.headers.origin && req.headers.origin!==origin)) return send(403,{});
    if(req.method==='GET' && req.url==='/menu.jpg') {
      const photo=await fs.promises.readFile(join(root,'games','data','menu.jpg'));
      res.writeHead(200,{'Content-Type':'image/jpeg'});res.end(photo);return;
    }
    if(req.method==='GET' && (/^\/assets\/[a-zA-Z0-9_-]+\.(js|css)$/.test(req.url) || req.url==='/')) {
      const name=req.url==='/'?'index.html':req.url.slice(1);
      const mime=name.endsWith('.html')?'text/html':name.endsWith('.js')?'text/javascript':'text/css';
      const bytes=await fs.promises.readFile(join(__dirname,'dist',name));
      res.writeHead(200,{'Content-Type':mime+'; charset=utf-8'});res.end(bytes);return;
    }
    if(req.method!=='POST' || req.headers.origin!==origin || req.headers.authorization!=='Bearer '+key ||
        req.headers['content-type']!=='application/json' || !req.url.startsWith('/api/')) return send(403,{});
    const access=key, chunks=[];
    let size=0;
    for await(const part of req) {
      if((size+=part.length)>360000) return send(413,{error:'Escolha uma foto menor.'});
      chunks.push(part);
    }
    if(access!==key) return send(403,{});
    const data=JSON.parse(Buffer.concat(chunks).toString());
    const action=req.url.slice(5);
    if(action==='close') {res.once('finish',close); return send(200,{});}
    if (action!=='status') refresh();
    const write=['save','start','stop','unlink'].includes(action) || (action==='group' && data.patch);
    if(write && saving) throw failure('Aguarde a alteração anterior.');
    if(write) saving=true;
    try { send(200,await route(action,data)); }
    finally { if(write) saving=false; }
  } catch(error) {
    if (!res.headersSent) send(400,{error:error.public?error.message:'Não consegui concluir. Confira o bot no Termux.'});
  }
});

const control = listen(join(state,'controle-painel.sock'), action => {
  if(action!=='open') throw failure('Opção indisponível.');
  if(!web.listening) throw failure('O painel está abrindo.');
  key=randomBytes(32).toString('base64url');
  refresh();
  return `http://127.0.0.1:${web.address().port}/#${key}`;
});
control.ready.catch(error => { console.error(error.message); close(); process.exitCode=1; });
web.listen(0,'127.0.0.1',refresh);
web.on('error',error => { console.error(error.message); close(); process.exitCode=1; });
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,close);
