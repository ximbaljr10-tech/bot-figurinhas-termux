'use strict';

const { join } = require('node:path');
const fs = require('node:fs');
const { createHash, randomBytes } = require('node:crypto');
const { failure } = require('./socket.cjs');
const allowed = new Set(['s','cortar','amassar','toimg','perfil','alteradores','dublar']);
const textKeys = { name: 38, waiting: 200, unknown: 200, menuText: 900 };

function openConfig(state) {
  const file = join(state,'painel.json');
  const base = { name:'P7BOT', prefix:process.env.YESTE_PREFIX || '!', owner:'', disabled:[],
    menuText:'', hidePhoto:false,
    waiting:'Calma bb p7 já tá terminando...', unknown:'Comando não encontrado, bb. Digita certin ou confere no {prefixo}menu.', photo:'' };
  const owners = process.env.YESTE_OWNERS || '';
  const settings = c => ({prefix:c.prefix, disabled:c.disabled,
    owners:[owners,c.owner && c.owner+'@s.whatsapp.net'].filter(Boolean).join(',')});

  function validate(patch, current = base) {
    if (!patch || Array.isArray(patch) || typeof patch!=='object') throw failure('Confira os campos.');
    const next = {...current};
    for (const [k,v] of Object.entries(patch)) {
      if (Object.hasOwn(textKeys,k)) {
        if(typeof v!=='string' || v.trim().length>textKeys[k] || (k==='name' && (!v.trim() || /[\r\n]/.test(v)))) throw failure('Confira o texto informado.');
        next[k]=v.trim();
      } else if(k==='hidePhoto' && typeof v==='boolean') next[k]=v;
      else if (k==='prefix' && typeof v==='string' && (/^[!+#./]$/.test(v) || v===base.prefix)) next[k]=v;
      else if(k==='owner' && typeof v==='string' && (v==='' || /^[1-9]\d{6,14}$/.test(v))) next[k]=v;
      else if(k==='disabled' && Array.isArray(v) && v.every(x=>allowed.has(x))) next[k]=[...new Set(v)];
      else if(k==='photo' && typeof v==='string' && (v==='' || (v.length<350000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(v)))) next[k]=v;
      else throw failure('Confira as opções e o número com DDI e DDD.');
    }
    return next;
  }

  function read() {
    let raw = '';
    try { raw = fs.readFileSync(file,'utf8'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    let config = base;
    if (raw) {
      try { config = validate(JSON.parse(raw)); }
      catch { console.warn('O painel não conseguiu ler painel.json. Configurações padrão em uso.'); }
    }
    return {config, revision:createHash('sha256').update(raw).digest('hex')};
  }

  async function save({ patch, revision }) {
    const current = read();
    if (revision !== current.revision) throw failure('As configurações mudaram. Reabra a página antes de salvar.');
    const next = validate(patch, current.config);
    if(patch.photo) {
      const input=Buffer.from(next.photo.split(',')[1],'base64');
      const jpg=await require('../transport/profile-image.cjs').jpegForProfile(input).catch(()=>{throw failure('Escolha outra foto.');});
      next.photo='data:image/jpeg;base64,'+jpg.toString('base64');
      if(next.photo.length>=350000) throw failure('Escolha uma foto menor.');
    }
    const tmp=file+'.'+randomBytes(8).toString('hex');
    try {
      fs.writeFileSync(tmp,JSON.stringify(next),{mode:0o600,flag:'wx'});
      fs.renameSync(tmp,file);
    } finally { fs.rmSync(tmp,{force:true}); }
    return read();
  }
  return {read, save, settings};
}
module.exports = {openConfig};
