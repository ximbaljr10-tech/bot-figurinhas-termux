'use strict';

const { spawn } = require('node:child_process');
const { mkdtempSync, mkdirSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { readFile, stat, unlink, writeFile, rename } = require('node:fs/promises');
const { dirname, join, resolve, sep } = require('node:path');
const readline = require('node:readline');
const { createHash, randomBytes } = require('node:crypto');
const createConn = require('./connection');
const { normalizeUserJid, participantJids } = require('./group-admins');
const { proto, unwrapMessage } = require('zapo-js');
const { downloadToDisk } = require('./media-download.cjs');
const { hasPlaybackMetadata, recoverPlaybackMetadata } = require('./sticker-original-audio.cjs');
const createAntibot = require('./antibot-filter.cjs');
const { createDubFlow } = require('./sticker-dub.cjs');
const reportPoll = require('./report-poll.cjs');
const qrcode = require('qrcode-terminal');
const terminal = require('./terminal.cjs');

const root = resolve(__dirname, '..');
const state = resolve(process.env.YESTE_CPP_STATE || 'state');
const authPath = join(state, 'wa.sqlite');
const limit = 32 * 1024 * 1024;
const streamMediaToDisk = process.env.YESTE_STREAM_MEDIA_TO_DISK === '1';
const groupId = /^\d+(?:-\d+)?@g\.us$/;
const groupLinkCommands = new Set(['linkgp','linkgrupo','linkgroup','linkgc','grupolink','link']);
const groupInviteCodes = new Map();
async function groupInviteCode(chat) {
  const cached = groupInviteCodes.get(chat);
  if (cached && cached.until > Date.now()) return cached.value;
  const value = conn.groupInviteCode(chat);
  groupInviteCodes.set(chat,{value,until:Date.now()+30_000});
  try {
    const code = await value;
    if (!code) throw new Error('Código do grupo indisponível.');
    if (groupInviteCodes.get(chat)?.value === value)
      groupInviteCodes.set(chat,{value:code,until:Date.now()+30_000});
    return code;
  } catch (error) {
    if (groupInviteCodes.get(chat)?.value === value) groupInviteCodes.delete(chat);
    throw error;
  }
}

if (process.argv.includes('--check')) {
  if (typeof proto.Message.StickerMessage.prototype.audioMessage === 'undefined')
    throw new Error('Zapo sem campo audioMessage.');
  if (proto.Message.prototype.audioStickerMessage === undefined)
    throw new Error('Zapo sem suporte a figurinha com som.');
  const temporary = mkdtempSync(join(tmpdir(), 'yeste-check-'));
  const probe = createConn({ authPath: join(temporary, 'check.sqlite') });
  probe.end().finally(() => rmSync(temporary, { recursive: true, force: true })).then(() => {
    console.info('Transporte Zapo e SQLite OK.');
  }).catch((error) => { console.error(error.message); process.exitCode = 1; });
  return;
}

mkdirSync(state, { recursive: true, mode: 0o700 });
if (streamMediaToDisk) console.info('[YESTE_CPP_MEDIA] Download em disco ativo.');
const conn = createConn({ authPath });
conn.ev.on('groups.update', updates => {
  for (const update of updates || []) groupInviteCodes.delete(update?.id || update?.jid);
});
const antibot = createAntibot({ conn, state, normalizeUserJid, participantJids,
  saveFilter:(chat,antibot)=>requestReportEvent('local_panel',{chat,antibot}),
  prefix: process.env.YESTE_PREFIX || '!' });
function groupOnly(send) {
  return async (chat, ...args) => {
    if (!groupId.test(chat)) throw new Error('O bot só envia mensagens em grupos.');
    return send.call(conn, chat, ...args);
  };
}
conn.sendMessage = groupOnly(conn.sendMessage);
conn.relayMessage = groupOnly(conn.relayMessage);
conn.__psevensPollSyntax = 'zapo';
const updateGroupMutes = require('./group-mutes.cjs').installGroupMutes(conn, state);
reportPoll.installReportPoll(conn, state, proto, {
  warningStatePath: state,
  onFalseReport: result => requestReportEvent('report_false', result),
  onApprovedReport: result => requestReportEvent('report_approved', result),
  onAnnulReport: result => requestReportEvent('report_annul', result),
});
require('./repeated-message-flood.cjs').installRepeatedMessageFlood(conn, state, {
  onStrike: event => requestReportEvent('flood_strike', event),
});
const core = spawn(join(root, 'build/yeste-cpp'), [], { cwd: root,
  env: { ...process.env, YESTE_CPP_STATE: state, YESTE_CONNECTOR_PID:String(process.pid) }, stdio: ['pipe', 'pipe', 'inherit'] });
core.stdin.on('error', () => {});
core.on('error', error => { console.error(error.message); void stop(1); });
const cache = new Map();
const sentByBot = new Map();
const stickerSources = new Map();
const calls = new Map();
const recentWelcomes = new Map();
let shuttingDown = false;
const pairing = process.env.PSEVENS_CONN_METHOD === 'pairing';
const fromPanel=process.env.P7_PANEL_START === '1';
let phone = process.env.PSEVENS_PHONE || '';
let phonePrompt;
let pairingReady = false;
let pairingEpoch = 0;
let attemptedEpoch;
let codeRequest;
let pairingCode;
let pairingError;
let lastQr;
let wasConnected = false;
let unlinking = false;
const needsPairing = () => !shuttingDown && !conn.authState.creds.registered;
let waitTimer;
function watchPairing() {
  clearTimeout(waitTimer);
  waitTimer=setTimeout(()=>{
    if (!wasConnected && !pairingCode && !lastQr && !phonePrompt && !pairingError)
      pairingError='O WhatsApp demorou para responder. Cancele a conexão e tente novamente.';
  },30000);
  waitTimer.unref();
}

function submitPhone(number) {
  if (!pairing || !needsPairing() || phone || !/^[1-9]\d{6,14}$/.test(number || '')) return false;
  phone=number;
  phonePrompt?.close();
  requestCode();
  return true;
}

function askPhone() {
  if (phonePrompt) return;
  if (process.env.P7_BACKGROUND === '1') {
    console.error('Abra ./ligar.sh no Termux para conectar o WhatsApp. Depois, use Ctrl+C e bash bot.sh manter.');
    void stop(75);
    return;
  }
  const input = readline.createInterface({input:process.stdin, output:process.stdout});
  phonePrompt = input;
  clearTimeout(waitTimer);
  pairingError=undefined;
  terminal.phone();
  input.setPrompt(terminal.phonePrompt());
  input.on('line', line => {
    const number = line.trim();
    if (!/^[1-9][0-9]{6,14}$/.test(number)) {
      terminal.invalidPhone();
      input.prompt();
      return;
    }
    submitPhone(number);
  });
  input.on('SIGINT', () => void stop(0));
  input.on('close', () => { phonePrompt = undefined; });
  input.prompt();
}

function requestCode() {
  if (!pairing || !needsPairing() || !pairingReady || pairingCode ||
      codeRequest || attemptedEpoch === pairingEpoch) return;
  if (!phone) {
    askPhone();
    return;
  }
  const epoch = pairingEpoch;
  attemptedEpoch = epoch;
  pairingError = undefined;
  watchPairing();
  terminal.requesting();
  codeRequest = conn.requestPairingCode(phone).then(code => {
    if (epoch !== pairingEpoch || !needsPairing()) return;
    const compact = typeof code === 'string' ? code.replace(/[- ]/g, '') : '';
    if (!/^[A-Z0-9]{8}$/i.test(compact)) throw new Error('PAIRING_CODE_INVALID_RESPONSE');
    pairingCode = compact.slice(0, 4) + '-' + compact.slice(4);
    pairingError=undefined;
    clearTimeout(waitTimer);
    terminal.code(pairingCode);
  }).catch(error => {
    if (epoch !== pairingEpoch || !needsPairing()) return;
    pairingError = 'O WhatsApp não gerou o código. Confira o número e tente novamente.';
    console.warn('[PAREAMENTO]', error?.code || error?.name || 'Error');
    console.error('O WhatsApp não aceitou o pedido. Confira o número e rode ./ligar.sh de novo.');
  }).finally(() => {
    codeRequest = undefined;
    if (epoch !== pairingEpoch) requestCode();
  });
}

function pairingAvailable(forceManual = false) {
  pairingReady = true;
  if (forceManual && pairingCode && needsPairing()) {
    console.info('O WhatsApp pediu outro código. Aguarde o novo antes de confirmar.');
    pairingCode = undefined;
    ++pairingEpoch;
  }
  requestCode();
}

function emit(value) {
  if (!shuttingDown && core.stdin.writable) core.stdin.write(JSON.stringify(value) + '\n');
}
const reportReplies = new Map();
let reportSequence = 0;
function requestReportEvent(event,payload) {
  return new Promise((resolvePromise,rejectPromise) => {
    if (shuttingDown || !core.stdin.writable) return rejectPromise(new Error('Núcleo C++ indisponível.'));
    const callbackId = `${process.pid}:${++reportSequence}`;
    const timer = setTimeout(() => {
      reportReplies.delete(callbackId);
      rejectPromise(new Error('O núcleo C++ não confirmou a atualização da denúncia.'));
    },event==='local_panel'?8000:60000);
    timer.unref();
    reportReplies.set(callbackId,{resolve:resolvePromise,reject:rejectPromise,timer});
    try { core.stdin.write(JSON.stringify({ ...payload,event,callbackId }) + '\n'); }
    catch (error) {
      clearTimeout(timer);
      reportReplies.delete(callbackId);
      rejectPromise(error);
    }
  });
}
const panel = require('./panel.cjs').installPanel({
  state, conn, core, request:requestReportEvent, changed:settings=>antibot.configure(settings),
  submitPhone,
  pairing:() => conn.authState.creds.registered ? {error:pairingError} : {
    source:fromPanel ? 'panel' : 'terminal',
    waitingPhone:pairing && pairingReady && !phone,
    requesting:!!codeRequest && pairingReady && !pairingCode,
    method:pairing ? 'code' : 'qr', code:pairingReady ? pairingCode : undefined, qr:lastQr, error:pairingError,
  },
  async terminate(action) {
    if (action==='unlink') {
      unlinking=true;
      try { await conn.unlink(); }
      catch {
        throw Object.assign(new Error('Não consegui desvincular. Remova o aparelho em Aparelhos conectados no WhatsApp.'),{public:true});
      } finally { unlinking=false; }
    }
    const exitCode = process.env.P7_BACKGROUND === '1' ? 75 : 0;
    setTimeout(() => void stop(exitCode), 80);
    return {};
  },
});
function keep(map, key, value, max = 4096) {
  map.delete(key);
  map.set(key, value);
  if (map.size > max) map.delete(map.keys().next().value);
}
function getKey(chat, id) { return chat + ':' + id; }
conn.ev.on('outgoing.message', ({chat,id}) => {
  if (chat && id) keep(sentByBot,getKey(chat,id),Date.now(),4096);
});
function sticker(content) {
  return content?.audioStickerMessage?.message?.stickerMessage ?? content?.stickerMessage;
}
function fingerprint(media) {
  if (media?.fileSha256?.length !== 32 || media?.fileEncSha256?.length !== 32) return undefined;
  return createHash('sha256').update(media.fileSha256).update(media.fileEncSha256).digest('hex');
}
function shape(message) {
  const opening = unwrapMessage(message || {});
  const once = !!(message?.viewOnceMessage || message?.viewOnceMessageV2 ||
    message?.viewOnceMessageV2Extension || message?.ephemeralMessage?.message?.viewOnceMessage ||
    message?.ephemeralMessage?.message?.viewOnceMessageV2 ||
    message?.ephemeralMessage?.message?.viewOnceMessageV2Extension);
  const visual = sticker(opening);
  if (visual) return { kind: 'sticker', mime: 'image/webp', content: opening, once };
  for (const [field, kind] of Object.entries({
    imageMessage: 'image', videoMessage: 'video', audioMessage: 'audio',
    documentMessage: 'document', ptvMessage: 'ptv',
  })) {
    const media = opening[field];
    if (media) return { kind, mime: media.mimetype || '', content: opening, once };
  }
  return { kind: 'text', mime: '', content: opening };
}
function context(content) {
  return content.extendedTextMessage?.contextInfo || content.videoMessage?.contextInfo ||
    content.imageMessage?.contextInfo || content.documentMessage?.contextInfo;
}
function messageText(content) {
  return content.conversation || content.extendedTextMessage?.text || content.imageMessage?.caption ||
    content.videoMessage?.caption || content.documentMessage?.caption || '';
}
function safeFile(path) {
  const target = resolve(path);
  const local = target.slice(state.length + 1);
  if (!target.startsWith(state + sep) || !/^job-[a-zA-Z0-9]+\/[a-zA-Z0-9.-]+$/.test(local))
    throw new Error('Caminho de mídia inválido.');
  return target;
}
function saveSource(chat, id, parsed) {
  keep(cache, getKey(chat,id), parsed);
  const media = sticker(parsed.content);
  const sha = fingerprint(media);
  if (sha && media.audioMessage) {
    keep(stickerSources, getKey(chat,sha), { media, deadline: Date.now() + 30 * 60_000 });
  }
}
function messageActor(info) {
  const parsed = normalizeUserJid(info.key?.participant || info.key?.remoteJid);
  return parsed || '';
}
const dubFlow = createDubFlow({
  parse(info) {
    const parsed = shape(info.message);
    const ctx = context(parsed.content);
    const sameGroup = !ctx?.remoteJid || ctx.remoteJid === info.key?.remoteJid;
    const quoted = sameGroup && ctx?.quotedMessage ? shape(ctx.quotedMessage) : null;
    const stored = sameGroup && ctx?.stanzaId ? cache.get(getKey(info.key?.remoteJid, ctx.stanzaId)) : null;
    const source = stored?.content || quoted?.content || {};
    return {
      group: info.key?.remoteJid,
      ids: [info.key?.participant, info.key?.participantAlt,
        info.key?.participantPn, info.key?.participantLid, info.participantAlt,
        ...(info.key?.fromMe ? [conn.user?.lid, conn.user?.id] : [])]
        .map(normalizeUserJid).filter(Boolean),
      fromMe: info.key?.fromMe,
      text: messageText(parsed.content),
      quotedSticker: sticker(source),
      quotedAudio: source.audioMessage,
      directAudio: parsed.content.audioMessage,
      info,
    };
  },
  downloadSticker: media => conn.downloadMedia({ stickerMessage: media },
    { timeoutMs: 20000, maxBytes: 2 * 1024 * 1024 }),
  downloadAudio: media => conn.downloadMedia({ audioMessage: media },
    { timeoutMs: 20000, maxBytes: 16 * 1024 * 1024 }),
  async send({ msg, webp, audio, seconds }) {
    const dir = join(state, `job-${randomBytes(8).toString('hex')}`);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      const path = join(dir, 'sticker.webp');
      const sound = join(dir, 'audio.ogg');
      await Promise.all([
        writeFile(path, webp, { mode: 0o600 }),
        writeFile(sound, audio, { mode: 0o600 }),
      ]);
      await sendSticker({ chat: msg.group, id: msg.info.key.id, path,
        audio: sound, seconds });
    } finally { await require('node:fs/promises').rm(dir, { recursive: true, force: true }).catch(() => {}); }
  },
  reply: (msg, text) => conn.sendMessage(msg.group, { text }, { quoted: msg.info }),
});
conn.ev.on('messages.upsert', async ({ type, messages }) => {
  if (type !== 'notify') return;
  for (const info of messages) {
    const { remoteJid: chat, id, fromMe } = info.key || {};
    if (!groupId.test(chat) || !id) continue;
    const sender = fromMe
      ? normalizeUserJid(info.key?.participant) || normalizeUserJid(conn.user?.lid) || normalizeUserJid(conn.user?.id)
      : messageActor(info);
    if (!sender) continue;
    if (fromMe && sentByBot.has(getKey(chat,id))) continue;
    const statusKey = info.message?.groupStatusMentionMessage?.message?.protocolMessage?.key;
    if (!fromMe && statusKey?.remoteJid === 'status@broadcast' &&
        typeof statusKey.id === 'string' && statusKey.id.trim()) {
      emit({ event:'status_mention', chat, id, sender,
        senderAlt:normalizeUserJid(info.key?.participantAlt || info.participantAlt) || '',
        statusId:statusKey.id });
      continue;
    }
    const parsed = shape(info.message);
    const { content, kind, mime } = parsed;
    if (content.reactionMessage) continue;
    const text = messageText(content);
    const commandPrefix = panel.config.prefix;
    const linkCommand = text.trim().startsWith(commandPrefix)
      ? text.trim().slice(commandPrefix.length).trim().toLowerCase() : '';
    if (groupLinkCommands.has(linkCommand)) {
      try {
        const code = await groupInviteCode(chat);
        await conn.sendMessage(chat,{text:`https://chat.whatsapp.com/${code}`},{quoted:info});
      } catch (error) {
        console.warn('[YESTE_CPP_LINKGP]',error?.code || error?.message || String(error));
        await conn.sendMessage(chat,{text:'Não consegui obter o link deste grupo agora.'},{quoted:info}).catch(() => {});
      }
      continue;
    }
    if (!fromMe) {
      try {
        if (await antibot.handle({ info, text, sender })) continue;
      } catch (error) {
        console.error('[YESTE_ANTIBOT] Falha no filtro:', error.message);
      }
    }
    saveSource(chat,id,{ ...parsed, key:info.key, original:info });
    if (panel.config.disabled.includes('dublar') && /^[!+#./]\s*(dublar|usar)\s*$/i.test(text.trim())) continue;
    try { if (!panel.config.disabled.includes('dublar') && await dubFlow.handle(info)) continue; }
    catch (error) { console.warn('[STICKER_DUB]', error?.code || error?.message || error); }
    if (reportPoll?.isReportControlCommand(text)) continue;
    const ctx = context(content);
    let quote;
    if (ctx?.quotedMessage && ctx.stanzaId && (!ctx.remoteJid || ctx.remoteJid === chat)) {
      const q = shape(ctx.quotedMessage);
      const old = cache.get(getKey(chat,ctx.stanzaId));
      if (!old || (!sticker(old.content)?.audioMessage && sticker(q.content)?.audioMessage))
        saveSource(chat,ctx.stanzaId,q);
      quote = { id:ctx.stanzaId, kind:q.kind, mime:q.mime,
        seconds:Number(q.content.videoMessage?.seconds) || 0 };
      if (messageText(q.content).startsWith('🎯 *Forca*')) quote.forca = true;
    }
    const viewOnce = parsed.once || !!(content.imageMessage?.viewOnce || content.videoMessage?.viewOnce);
    const seconds = Number(content.videoMessage?.seconds) || 0;
    const mentions = Array.isArray(ctx?.mentionedJid) ? ctx.mentionedJid.map(normalizeUserJid).filter(Boolean).slice(0,20) : [];
    const senderAlt = normalizeUserJid(info.key?.participantAlt || info.key?.remoteJidAlt ||
      (fromMe ? (sender.endsWith('@lid') ? conn.user?.id : conn.user?.lid) : '')) || '';
    const quotedSender = quote ? normalizeUserJid(ctx.participant) || '' : '';
    const quotedSenderAlt = quote ? normalizeUserJid(ctx.participantAlt || ctx.participantPn || ctx.remoteJidAlt) || '' : '';
    const quotedBot = quote ? sentByBot.has(getKey(chat,quote.id)) : false;
    const timestampSeconds = Number(info.timestampSeconds ?? info.messageTimestamp) || 0;
    const pushName = typeof info.pushName === 'string' ? info.pushName.slice(0,100) : '';
    const botIds = [conn.user?.id,conn.user?.lid].map(normalizeUserJid).filter(Boolean);
    if (quote?.forca) quote.forca = quotedBot || botIds.includes(quotedSender);
    emit({ event:'message', chat, id, sender, senderAlt, fromMe:!!fromMe, mentions, quotedSender, quotedSenderAlt, quotedBot, pushName, botIds,
      kind, mime, text:text.slice(0,6000), quote, viewOnce, seconds, timestampSeconds });
  }
});

conn.ev.on('call', event => {
  const call = event?.call || event;
  const chat = call?.groupJid;
  const sender = normalizeUserJid(call?.callCreatorJid || call?.senderLidJid || call?.callerPnJid);
  if (!sender || !groupId.test(chat || '') || !['offer','offer_notice'].includes(call?.type)) return;
  const key = getKey(chat,call.callId || sender);
  if (calls.get(key) > Date.now()) return;
  keep(calls,key,Date.now() + 30_000,256);
  const voice = call.payloadTag === 'offer_notice' && !call.isVideo;
  emit({ event:'call', id:call.callId || '', chat, sender, voice });
});

conn.ev.on('group-participants.update', update => {
  if (update?.action !== 'add' || !groupId.test(update.id || '')) return;
  const botIds = [conn.user?.id,conn.user?.lid].map(normalizeUserJid).filter(Boolean);
  const participants = (update.participants || []).map(normalizeUserJid)
    .filter(id => id && !botIds.includes(id)).slice(0,30);
  const fresh = participants.filter(id => {
    const key = getKey(update.id,id);
    if ((recentWelcomes.get(key) || 0) > Date.now()) return false;
    keep(recentWelcomes,key,Date.now() + 60_000,2048);
    return true;
  });
  if (fresh.length) emit({event:'group_join',chat:update.id,participants:fresh});
});

async function role(chat, who) {
  if (!groupId.test(chat)) throw new Error('Grupo inválido.');
  const metadata = await conn.getGroupMetadataV2(chat);
  const actor = metadata.participants.find(p => participantJids(p).includes(normalizeUserJid(who)));
  const botIds = [normalizeUserJid(conn.user?.id), normalizeUserJid(conn.user?.lid)].filter(Boolean);
  const bot = metadata.participants.find(p => participantJids(p).some(id => botIds.includes(id)));
  return { ids:[...new Set([who, ...participantJids(actor)])], participantId:actor?.id || '',
    known:!!actor, admin:!!actor?.admin, botAdmin:!!bot?.admin };
}
function quote(chat,id) {
  const entry = cache.get(getKey(chat,id));
  return entry?.original ? { quoted: entry.original } : {};
}

function sourceSticker(chat, id, row) {
  let visual = sticker(row.content);
  const sha = fingerprint(visual);
  const known = sha && stickerSources.get(getKey(chat,sha));
  let audio = visual?.audioMessage || (known?.deadline > Date.now() ? known.media.audioMessage : null);

  return { visual, audio };
}

async function download(input) {
  const row = cache.get(getKey(input.chat,input.id));
  if (!row || !['image','video','sticker','audio'].includes(row.kind)) throw new Error('Mídia não encontrada.');
  if (row.once ||
      row.content.imageMessage?.viewOnce || row.content.videoMessage?.viewOnce ||
      row.original?.message?.viewOnceMessageV2Extension) throw new Error('Escolha uma mídia comum.');
  const original = sticker(row.content);
  if (input.visualOnly === true) {
    if (!original) throw new Error('Figurinha não encontrada.');
    await downloadToDisk(conn,[{message:{stickerMessage:original},path:safeFile(input.path)}],
      {timeoutMs:20000,maxBytes:limit});
    return;
  }
  const { visual, audio } = original ? sourceSticker(input.chat,input.id,row) : {};
  // No celular, o download de um vídeo pode passar de 20 s na rede móvel.
  // A chamada C++ aguarda até 90 s; mantenha o prazo de mídia abaixo dele.
  const options = { timeoutMs: 75000, maxBytes: limit };
  const source = visual ? { stickerMessage:visual } : row.content;
  if (streamMediaToDisk) {
    const files = [{ message:source, path:safeFile(input.path) }];
    if (audio) files.push({ message:{ audioMessage:audio }, path:safeFile(input.audio) });
    await downloadToDisk(conn,files,options);
    return;
  }
  const [media, sound] = await Promise.all([
    conn.downloadMedia(source,options),
    audio && conn.downloadMedia({ audioMessage:audio },options),
  ]);
  await writeFile(safeFile(input.path),media,{ mode:0o600, flag:'wx' });
  if (sound) await writeFile(safeFile(input.audio),sound,{ mode:0o600, flag:'wx' });
}

function webpFrame(bytes) {
  if (bytes.length < 20 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP') throw new Error('Arquivo WebP inválido.');
  let width, height, firstFrameLength;
  for (let offset=12; offset+8<=bytes.length;) {
    const size = bytes.readUInt32LE(offset+4);
    const kind = bytes.toString('ascii',offset,offset+4);
    if (offset+8+size > bytes.length) throw new Error('Quadro WebP inválido.');
    if (kind === 'VP8X' && size >= 10) {
      width = 1 + bytes.readUIntLE(offset+12,3);
      height = 1 + bytes.readUIntLE(offset+15,3);
    } else if (kind === 'VP8 ' && size >= 10 && width === undefined) {
      width = bytes.readUInt16LE(offset+14) & 0x3fff;
      height = bytes.readUInt16LE(offset+16) & 0x3fff;
    } else if (kind === 'VP8L' && size >= 5 && width === undefined) {
      const packed = bytes.readUInt32LE(offset+9);
      width = 1 + (packed & 0x3fff);
      height = 1 + ((packed >>> 14) & 0x3fff);
    }
    if (kind === 'ANMF' && firstFrameLength === undefined) firstFrameLength = offset+8+size+(size&1);
    offset += 8+size+(size&1);
  }
  if (!width || !height || width > 512 || height > 512) throw new Error('Dimensões WebP inválidas.');
  return { width, height, firstFrameLength, isAnimated: firstFrameLength !== undefined };
}
async function sendSticker(input) {
  const path = safeFile(input.path);
  if (!input.audio) return conn.sendMessage(input.chat,{ sticker:{url:path} },quote(input.chat,input.id));
  const bytes = await readFile(path);
  const { firstFrameLength, ...properties } = webpFrame(bytes);
  const [visual,audio] = await Promise.all([
    conn.uploadStickerMedia(path,'sticker','image/webp',{firstFrameLength}),
    conn.uploadStickerMedia(safeFile(input.audio),'audio','audio/ogg; codecs=opus'),
  ]);
  if (firstFrameLength && !visual.firstFrameSidecar?.length) throw new Error('Sidecar WebP ausente.');
  const mediaContext = media => ({ mediaDomainInfo: { mediaKeyDomain:1, e2EeMediaKey:media.mediaKey }});
  const audioMessage = { ...audio, seconds:Math.max(1,Math.round(input.seconds)), contextInfo:mediaContext(audio) };
  const stickerMessage = { ...visual, ...properties, firstFrameLength, audioMessage, stickerSentTs:Date.now(),
    contextInfo:{ ...mediaContext(visual), experienceIds:[13001] }};
  const message = { audioStickerMessage:{message:{stickerMessage}},
    messageContextInfo:{ messageSecret:randomBytes(32) }};
  const { id } = await conn.sendMessage(input.chat,message,quote(input.chat,input.id));
  saveSource(input.chat,id,{ kind:'sticker', mime:'image/webp', content:message });
  return {id};
}

function squareSource(chat, sourceId) {
  const row = cache.get(getKey(chat,sourceId));
  if (!row || row.once || row.kind !== 'sticker') {
    throw new Error('Responda a uma figurinha recente neste grupo.');
  }
  return sourceSticker(chat,sourceId,row);
}

async function downloadSquareSticker({ chat, sourceId, path }) {
  const { visual, audio } = squareSource(chat,sourceId);
  const local = safeFile(path);
  const files = [{message:{stickerMessage:visual},path:local}];
  const audioBytes = Number(audio?.fileLength ?? 0);
  const audioPath = audio && (!Number.isSafeInteger(audioBytes) || audioBytes <= 0)
    ? squareAudioPath(local) : null;
  if (audioPath) files.push({ message:{audioMessage:audio},path:audioPath });
  await downloadToDisk(conn,files,{ timeoutMs:20000, maxBytes:limit });
  const size = audioPath ? (await stat(audioPath)).size : audioBytes;
  if (audio && size <= 0) throw new Error('O tamanho do áudio original está indisponível.');
  return { audioBytes:size };
}

const squareAudioPath = stickerPath => join(dirname(stickerPath), 'square-original-audio');

async function squareAudioMetadata(audio, stickerPath) {
  const path = squareAudioPath(stickerPath);
  const saved = await stat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!saved && hasPlaybackMetadata(audio)) return audio;
  if (!saved) await downloadToDisk(conn, [{ message: { audioMessage: audio }, path }],
    { timeoutMs: 20000, maxBytes: limit });
  try {
    return await recoverPlaybackMetadata(saved ? { ...audio, fileLength: saved.size } : audio, path);
  } finally { await unlink(path).catch(() => {}); }
}

async function sendSquareSticker({ chat, id, sourceId, path }) {
  const { audio } = squareSource(chat,sourceId);
  const local = safeFile(path);
  if (!audio) return sendSticker({ chat,id,path });
  const original = await squareAudioMetadata(audio, local);
  const { firstFrameLength, ...properties } = webpFrame(await readFile(local));
  const visual = await conn.uploadStickerMedia(local,'sticker','image/webp',{firstFrameLength});
  if (firstFrameLength && !visual.firstFrameSidecar?.length) throw new Error('Sidecar WebP ausente.');
  const mediaContext = media => ({ mediaDomainInfo: { mediaKeyDomain:1, e2EeMediaKey:media.mediaKey }});
  const stickerMessage = { ...visual, ...properties, firstFrameLength,
    audioMessage:{ ...original, contextInfo:mediaContext(original) }, stickerSentTs:Date.now(),
    contextInfo:{ ...mediaContext(visual), experienceIds:[13001] }};
  const message = { audioStickerMessage:{message:{stickerMessage}},
    messageContextInfo:{ messageSecret:randomBytes(32) }};
  const sent = await conn.sendMessage(chat,message,quote(chat,id));
  saveSource(chat,sent.id,{ kind:'sticker', mime:'image/webp', content:message });
  console.info('[AMASSAR_AUDIO] Som original anexado (%ds).', Number(original.seconds));
  return sent;
}

async function gameMembers(chat) {
  if (!groupId.test(chat)) throw new Error('Grupo inválido.');
  const metadata = await conn.getGroupMetadataV2(chat);
  const own = [conn.user?.id,conn.user?.lid].map(normalizeUserJid).filter(Boolean);
  return { groupName: typeof metadata.subject === 'string' ? metadata.subject.slice(0,128) : '', members:metadata.participants
    .filter(participant => !participantJids(participant).some(id => own.includes(id)))
    .map(participant => normalizeUserJid(participant.id)).filter(Boolean) };
}
async function listAdmins(chat) {
  if (!groupId.test(chat)) throw new Error('Grupo inválido.');
  const metadata = await conn.getGroupMetadataV2(chat);
  const own = [conn.user?.id,conn.user?.lid].map(normalizeUserJid).filter(Boolean);
  return { admins: [...new Set(metadata.participants.filter(p => p.admin)
    .map(p => participantJids(p))
    .filter(ids => !ids.some(id => own.includes(id)))
    .map(ids => ids[0]).filter(Boolean))] };
}
async function gameStatus(actor) {
  const who = normalizeUserJid(actor);
  if (!who) return {status:''};
  try {
    const [result] = await conn.fetchStatus(who);
    return {status:typeof result?.status?.status === 'string' ? result.status.status.slice(0,512) : ''};
  } catch { return {status:''}; }
}
const gameClips = new Set(['beijo','tapa','chute','matar']);
const gameData = resolve(process.env.YESTE_GAMES_DATA || join(root,'games','data'));
const mentionsOf = x => Array.isArray(x.mentions) ?
  [...new Set(x.mentions.map(normalizeUserJid).filter(Boolean))] : undefined;
const welcomeDir = join(state,'welcome-media');
const welcomeBase = chat => join(welcomeDir,createHash('sha256').update(chat).digest('hex'));
const welcomeKinds = { image:'jpg', video:'mp4', sticker:'webp' };
async function welcomeMediaSet(chat, sourceId) {
  if (!groupId.test(chat)) throw new Error('Grupo inválido.');
  const row = cache.get(getKey(chat,sourceId));
  if (!row || row.once || !Object.hasOwn(welcomeKinds,row.kind))
    throw new Error('Responda a uma imagem, vídeo ou figurinha recente com o comando setbv.');
  const source = row.kind === 'sticker' ? {stickerMessage:sourceSticker(chat,sourceId,row).visual} : row.content;
  const data = await conn.downloadMedia(source,{timeoutMs:20000,maxBytes:limit});
  if (!Buffer.isBuffer(data) || !data.length) throw new Error('Não consegui baixar essa mídia.');
  mkdirSync(welcomeDir,{recursive:true,mode:0o700});
  const base = welcomeBase(chat);
  const path = `${base}.${welcomeKinds[row.kind]}`;
  const pending = `${path}.${randomBytes(6).toString('hex')}.pending`;
  try { await writeFile(pending,data,{mode:0o600,flag:'wx'}); await rename(pending,path); }
  finally { await unlink(pending).catch(() => {}); }
  for (const ext of Object.values(welcomeKinds)) if (`${base}.${ext}` !== path)
    await unlink(`${base}.${ext}`).catch(error => { if (error.code !== 'ENOENT') throw error; });
  return {kind:row.kind};
}
async function welcomeMediaClear(chat) {
  if (!groupId.test(chat)) throw new Error('Grupo inválido.');
  const base = welcomeBase(chat);
  for (const ext of Object.values(welcomeKinds))
    await unlink(`${base}.${ext}`).catch(error => { if (error.code !== 'ENOENT') throw error; });
}
async function welcomeSend(x) {
  if (!groupId.test(x.chat)) throw new Error('Grupo inválido.');
  const base = welcomeBase(x.chat);
  for (const [kind,ext] of Object.entries(welcomeKinds)) {
    const path = `${base}.${ext}`;
    if (!(await stat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error; }))) continue;
    const payload = kind === 'sticker'
      ? {sticker:{url:path}}
      : {[kind]:{url:path},caption:x.text,mentions:mentionsOf(x)};
    const sent = await conn.sendMessage(x.chat,payload);
    if (kind === 'sticker') await conn.sendMessage(x.chat,{text:x.text,mentions:mentionsOf(x)});
    return sent;
  }
  return conn.sendMessage(x.chat,{text:x.text,mentions:mentionsOf(x)});
}
const dataActions = new Set(['role','game_members','game_status','list_admins','download_square_sticker','welcome_media_set']);
const actions = {
  mute_state: x => updateGroupMutes(x.chat, x.mutes),
  profile: async x => {
    if (!groupId.test(x.chat)) throw new Error('Use perfil em um grupo.');
    const actors=[...new Set((Array.isArray(x.actors) ? x.actors : [])
      .map(normalizeUserJid).filter(Boolean))].slice(0,2);
    if (!actors.length) throw new Error('Marque uma pessoa com perfil @pessoa.');
    const target=actors[0];
    const label='@'+target.split('@')[0];
    const name=typeof x.name==='string' && x.name.trim() ? x.name.trim().slice(0,80) : label;
    const caption=`👤 *PERFIL*\n${name === label ? label : `*${name}* (${label})`}`;
    let photo;
    for (const jid of actors) {
      try { photo=await conn.profilePictureUrl(jid,'image'); if (photo) break; }
      catch (_) {}
    }
    if (!photo && target.endsWith('@lid')) {
      try {
        const metadata=await conn.getGroupMetadataV2(x.chat);
        const member=metadata?.participants?.find(person=>participantJids(person).includes(target));
        for (const jid of participantJids(member).filter(value=>value.endsWith('@s.whatsapp.net'))) {
          try { photo=await conn.profilePictureUrl(jid,'image'); if (photo) break; }
          catch (_) {}
        }
      } catch (_) {}
    }
    const content=photo ? {image:{url:photo},caption,mentions:[target]}
      : {text:caption+'\nFoto de perfil indisponível.',mentions:[target]};
    return conn.sendMessage(x.chat,content,quote(x.chat,x.id));
  },
  welcome_media_set: x => welcomeMediaSet(x.chat,x.sourceId),
  welcome_media_clear: x => welcomeMediaClear(x.chat),
  welcome_send: welcomeSend,

  role: x => role(x.chat,x.actor),
  game_members: x => gameMembers(x.chat),
  list_admins: x => listAdmins(x.chat),
  game_status: x => gameStatus(x.actor),
  setting: x => conn.groupSettingUpdate(x.chat,x.closed ? 'announcement' : 'not_announcement'),
  menu: async x => {
    const {menuText}=await import('../painel/menu.mjs');
    const config=panel.config;
    const caption=menuText(config,x.prefix,x.page);
    let image;
    if(!config.hidePhoto && (!x.page || x.page==='menu')) {
      image=config.photo ? Buffer.from(config.photo.split(',')[1],'base64')
        : await readFile(join(root,'games/data/menu.jpg')).catch(()=>null);
    }
    const message=image ? {image,mimetype:'image/jpeg',caption} : {text:caption};
    return conn.sendMessage(x.chat,message,quote(x.chat,x.id));
  },
  waiting: x => panel.config.waiting && conn.sendMessage(x.chat,{text:panel.config.waiting},quote(x.chat,x.id)),
  unknown: x => panel.config.unknown && conn.sendMessage(x.chat,
    {text:panel.config.unknown.replaceAll('{prefixo}',()=>x.prefix)},quote(x.chat,x.id)),
  text: async x => {
    const result=await conn.sendMessage(x.chat,{text:x.text,mentions:mentionsOf(x)},quote(x.chat,x.id));
    return {id:result?.key?.id || result?.id || ''};
  },
  reaction: x => {
    const key=cache.get(getKey(x.chat,x.id))?.key;
    if (!key) throw new Error('Mensagem do comando indisponível para reação.');
    return conn.sendMessage(x.chat,{react:{text:x.emoji,key}});
  },
  game_card: x => {
    if (typeof x.name !== 'string' || !/^[a-z]+$/.test(x.name)) throw new Error('Imagem de brincadeira inválida.');
    return conn.sendMessage(x.chat,{image:{url:join(gameData,x.name+'.jpg')},mimetype:'image/jpeg',
      caption:x.text,mentions:mentionsOf(x)},quote(x.chat,x.id));
  },
  game_clip: x => {
    if (!gameClips.has(x.name)) throw new Error('Animação de brincadeira inválida.');
    return conn.sendMessage(x.chat,{video:{url:join(gameData,x.name+'.mp4')},mimetype:'video/mp4',
      caption:x.text,gifPlayback:true,mentions:mentionsOf(x)},quote(x.chat,x.id));
  },
  delete: x => {
    const key = cache.get(getKey(x.chat,x.id))?.key;
    if (!key) throw new Error('Mensagem não está mais disponível.');
    return conn.sendMessage(x.chat,{delete:key});
  },
  participant_admin: async x => {
    const candidates = [...new Set((Array.isArray(x.actors) ? x.actors : [])
      .filter(id => typeof id === 'string' && id.includes('@')))].slice(0,4);
    if (!groupId.test(x.chat) || !candidates.length || !['promote','demote'].includes(x.action))
      throw new Error('Ação de administrador inválida.');
    const result = await conn.groupParticipantsUpdate(x.chat,[{
      jid:candidates[0],alternate:candidates.find(id => id !== candidates[0])
    }],x.action);
    if (!Array.isArray(result) || !result.some(item => Number(item.status) >= 200 && Number(item.status) < 300))
      throw new Error('O WhatsApp não confirmou a alteração de administrador.');
  },
  remove: async x => {
    const candidates = [...new Set((Array.isArray(x.actors) ? x.actors : [x.actor])
      .filter(id => typeof id === 'string' && id.includes('@')))].slice(0,4);
    if (!candidates.length) throw new Error('Participante sem identificador válido.');
    const result = await conn.groupParticipantsUpdate(x.chat,[{
      jid:candidates[0], alternate:candidates.find(id => id !== candidates[0])
    }],'remove');
    if (!result.some(item => Number(item.status) >= 200 && Number(item.status) < 300))
      throw new Error('O WhatsApp não confirmou a remoção.');
  },
  download,
  send_sticker: sendSticker,
  download_square_sticker: downloadSquareSticker,
  send_square_sticker: sendSquareSticker,
  send_file: x => conn.sendMessage(x.chat,{ type:x.kind, media:safeFile(x.path),
    caption:x.caption, mimetype:x.mime, fileName:x.kind === 'document' ? 'audio.mp3' : undefined,
    ...(x.ptt===true && x.kind==='audio' ? {ptt:true} : {}),
    ...(x.gifPlayback===true && x.kind==='video' ? {gifPlayback:true} : {}) },quote(x.chat,x.id)),
};
readline.createInterface({input:core.stdout}).on('line', async line => {
  let input;
  try {
    input = JSON.parse(line);
    if (typeof input.callbackId === 'string') {
      const callback=reportReplies.get(input.callbackId);
      if (!callback) return;
      reportReplies.delete(input.callbackId);
      clearTimeout(callback.timer);
      if (input.ok) callback.resolve(input.data || {});
      else callback.reject(new Error(String(input.error || 'Não foi possível aplicar o resultado da denúncia.')));
      return;
    }
    if (!Number.isSafeInteger(input.request) || !Object.hasOwn(actions,input.op)) return;
    if (!conn.connected) throw new Error('WhatsApp desconectado.');
    const result = await actions[input.op](input);
    emit({response:input.request,ok:true,data:result?.id ? {id:result.id} : dataActions.has(input.op) ? result : {}});
  } catch (error) {
    if (input?.request) emit({response:input.request,ok:false,error:String(error.message).slice(0,300)});
  }
});

conn.ev.on('connection.update', update => {
  if (update.connection === 'open' && conn.user?.id) {
    clearTimeout(waitTimer);
    ++pairingEpoch;
    pairingReady = false;
    pairingCode = undefined;
    pairingError = undefined;
    lastQr = undefined;
    phonePrompt?.close();
    if (wasConnected) console.info('WhatsApp reconectado.');
    else terminal.connected();
    wasConnected = true;
  } else if (update.connection === 'close') {
    ++pairingEpoch;
    pairingReady = false;
    lastQr = undefined;
    if (!wasConnected) watchPairing();
    if (update.isLogout) {
      console.error('Sessão desconectada pelo WhatsApp.');
      if (!unlinking) void stop(process.env.P7_BACKGROUND === '1' ? 75 : 1);
    } else if (pairingCode && needsPairing()) {
      console.info('O WhatsApp caiu. Reconectando e tentando manter o código.');
    }
  }
  if (update.qr && needsPairing()) {
    if (pairing) pairingAvailable();
    else if (lastQr !== update.qr) {
      lastQr = update.qr;
      pairingError = undefined;
      terminal.qr();
      qrcode.generate(update.qr, { small: true });
    }
  }
});
conn.ws.on('pairing.ready', pairingAvailable);

async function stop(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  phonePrompt?.close();
  panel.stop();
  core.stdin.end();
  const timeout = setTimeout(() => { core.kill('SIGTERM'); process.exit(code); },5000);
  timeout.unref();
  await conn.end().catch(() => {});
  core.kill('SIGTERM');
  process.exit(code);
}
core.on('exit',code => void stop(code || 0));
process.once('SIGINT',() => void stop(0));
process.once('SIGTERM',() => void stop(0));
watchPairing();
if (fromPanel) setTimeout(() => {
  if (!wasConnected && needsPairing()) void stop(75);
},300000).unref();
terminal.connecting();
conn.connect().catch(error => {
  if (needsPairing()) pairingError='Não consegui conectar ao WhatsApp. Cancele e tente novamente.';
  console.error('WhatsApp:',error.message);
});
