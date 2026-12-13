'use strict';

const { randomBytes, createHash, createHmac, createDecipheriv } = require('node:crypto');
const { mkdirSync, readFileSync, writeFileSync, renameSync } = require('node:fs');
const { open } = require('node:fs/promises');
const { join } = require('node:path');

const POLL_MINUTES = 15;
const REQUIRED_VOTES = 4;
const FALSE_REQUIRED_VOTES = 4;
const REMOVAL_GRACE_MS = 15 * 60_000;
const LEGACY_YES = '✅ Sim, denúncia válida';
const LEGACY_NO = '❌ Não';
const YES = '✅ Denúncia verdadeira';
const NO = '❌ Denúncia falsa';
const YES_HASHES = new Set([YES, LEGACY_YES].map(value => createHash('sha256').update(value).digest('hex')));
const NO_HASHES = new Set([NO, LEGACY_NO].map(value => createHash('sha256').update(value).digest('hex')));
const installed = new WeakSet();
const jid = value => String(value || '').toLowerCase().replace(/:\d+(?=@)/, '');
const aliases = value => [value?.id, value?.lid, value?.phoneNumber, value?.jid,
  value?.participant, value?.participantAlt, value?.remoteJidAlt]
  .map(jid).filter(x => x.endsWith('@lid') || x.endsWith('@s.whatsapp.net'));
const same = (left, right) => left.some(x => right.includes(x));
function nickname(value) {
  if (typeof value !== 'string') return '';
  const name = value.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/gu, ' ')
    .trim().replace(/^@+\s*/, '');
  if (/^[+\d ().-]+$|@(?:lid|s\.whatsapp\.net)$/iu.test(name)) return '';
  return Array.from(name).slice(0, 35).join('');
}

async function auditedNickname(root, chat, targetAliases) {
  const audit = join(root, 'dados', 'auditoria_mensagens', 'recebidas.ndjson');
  for (const path of [audit, audit + '.1']) {
    let file;
    try {
      file = await open(path, 'r');
      const { size } = await file.stat();
      const buffer = Buffer.alloc(Math.min(size, 2 * 1024 * 1024));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, size - buffer.length);
      const lines = buffer.subarray(0, bytesRead).toString('utf8').split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (!line.includes(chat) || !targetAliases.some(id => line.includes(id))) continue;
        try {
          const entry = JSON.parse(line);
          if (entry.chatJid !== chat || entry.fromMe || !same(aliases(entry), targetAliases)) continue;
          const name = nickname(entry.pushName);
          if (name) return name;
        } catch { /* The first or last line may be incomplete. */ }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[DENUNCIA] Histórico de apelidos:', error.code || error.name);
    } finally { await file?.close().catch(() => {}); }
  }
  return '';
}
const group = value => typeof value === 'string' && value.endsWith('@g.us');
const unwrap = message => {
  let value = message || {};
  for (let i = 0; i < 5; i++) {
    value = value.ephemeralMessage?.message || value.viewOnceMessage?.message ||
      value.viewOnceMessageV2?.message || value.documentWithCaptionMessage?.message || value;
  }
  return value;
};
const context = message => message.extendedTextMessage?.contextInfo ||
  message.imageMessage?.contextInfo || message.videoMessage?.contextInfo || {};
const textOf = message => message.conversation || message.extendedTextMessage?.text ||
  message.imageMessage?.caption || message.videoMessage?.caption || '';
const reportNames = 'denunciar|den[uú]ncia|denuciar|den[uú]cia';
const reportWithoutPrefix = new RegExp(`^(?:${reportNames})$`, 'iu');
const reportWithPrefix = new RegExp(`^[!+.#/-]\\s*(?:${reportNames})(?:\\s|$)`, 'iu');
const annulWithoutPrefix = /^(?:anulardenuncia|cancelardenuncia)$/iu;
const annulWithPrefix = /^[!+.#/-]\s*(?:anulardenuncia|cancelardenuncia|reverterdn|reverterdenuncia)(?:\s|$)/iu;
const annulWithoutPrefixAliases = /^(?:reverterdn|reverterdenuncia)$/iu;
const resetWithoutPrefix = /^resetardn$/iu;
const resetWithPrefix = /^[!+.#/-]\s*resetardn(?:\s|$)/iu;
function isReportCommand(text) {
  const command = text.trim();
  return reportWithoutPrefix.test(command) || reportWithPrefix.test(command);
}
function isAnnulCommand(text) {
  const command = text.trim();
  return annulWithoutPrefix.test(command) || annulWithoutPrefixAliases.test(command) || annulWithPrefix.test(command);
}
function isResetCommand(text) {
  const command = text.trim();
  return resetWithoutPrefix.test(command) || resetWithPrefix.test(command);
}
function isReportControlCommand(text) { return isReportCommand(text) || isAnnulCommand(text) || isResetCommand(text); }
function isReportControlMessage(message) { return isReportControlCommand(textOf(unwrap(message?.message)).trim()); }
function filterReportControlUpsert(upsert) {
  const messages = (upsert?.messages || []).filter(message => !isReportControlMessage(message));
  return { ...upsert, messages };
}

const warningStore = require('./report-warning-store.cjs');

function uniqueActors(actors, excluded = []) {
  const result = [];
  for (const actor of actors || []) {
    const ids = [...new Set((actor?.ids || []).map(jid).filter(id => id.endsWith('@lid') || id.endsWith('@s.whatsapp.net')))];
    if (!ids.length || same(ids, excluded) || result.some(item => same(item.ids, ids))) continue;
    result.push({ ...actor, ids, mention:actor.mention || ids.find(id => id.endsWith('@s.whatsapp.net')) || ids[0],
      name:actor.name || ids[0].split('@')[0] });
  }
  return result;
}

function actorLabel(actor) {
  const name = nickname(actor?.name) || 'Membro';
  const mention = actor?.mention || actor?.ids?.[0] || '';
  return { name, mention, tag:mention ? `@${mention.split('@')[0]}` : name };
}

async function sendReportPages(socket, chat, heading, entries, extraMentions = []) {
  const pages = [];
  for (let offset = 0; offset < entries.length; offset += 20) pages.push(entries.slice(offset, offset + 20));
  if (!pages.length) pages.push([]);
  let firstMessageId = '';
  for (let page = 0; page < pages.length; page++) {
    const chunk = pages[page];
    const lines = chunk.map(item => {
      const label = actorLabel(item);
      return `• ${label.tag} — *${label.name}*: +${item.added} advertência(s), total *${item.count}/${item.limit}*${item.removed ? ' · removido ao atingir o limite' : ''}.`;
    });
    const text = `${page === 0 ? heading : `${heading} (continuação)`}${lines.length ? `\n${lines.join('\n')}` : '\nNão houve advertências adicionais.'}`;
    const mentions = [...new Set([...extraMentions, ...chunk.map(item => item.mention).filter(Boolean)])];
    const sent = await socket.sendMessage(chat, { text, ...(mentions.length ? { mentions } : {}) });
    firstMessageId ||= sent?.key?.id || sent?.id || '';
  }
  return firstMessageId;
}

async function applyNodeApprovedReport(socket, root, payload) {
  const target = payload.target || {};
  const saved = warningStore.addWarnings(root, payload.chat, payload.targetAliases, 2,
    `${payload.pollId}:denuncia-aprovada:${warningStore.stableId(payload.targetAliases)}`);
  const label = actorLabel(target);
  const pending = saved.count >= saved.limit;
  const text = `*⚠️ DENÚNCIA CONFIRMADA*\n${label.tag} — *${label.name}* recebeu *+${saved.added} advertências*; total *${saved.count}/${saved.limit}*.\nMensagens apagadas: *${payload.deletedCount || 0}*.\n${pending ? '*Limite atingido:* a pessoa fica mutada e será removida em *15 minutos*.' : 'A pessoa permanece no grupo.'}\n\nUm admin pode reverter respondendo a esta mensagem com *!reverterdn*${pending ? ' antes da remoção' : ''}.`;
  const sent = await socket.sendMessage(payload.chat, { text, mentions:label.mention ? [label.mention] : [] });
  return { messageId:sent?.key?.id || sent?.id || '', warningsAdded:saved.added,
    warningCount:saved.count, warningLimit:saved.limit };
}

async function applyNodeFalseReport(socket, root, payload, isProtectedTarget = () => false) {
  const recipients = uniqueActors([payload.reporter, ...(payload.actors || [])], payload.botIds || [])
    .filter(actor => !isProtectedTarget(payload.chat, actor.ids));
  const outcomes = [];
  for (const actor of recipients) {
    const stable = warningStore.stableId(actor.ids);
    const saved = warningStore.addWarnings(root, payload.chat, actor.ids, 2,
      `${payload.pollId}:denuncia-falsa:${stable}`);
    let removed = false;
    if (saved.count >= saved.limit && !actor.admin && !warningStore.ownerMatches(root, actor.ids) && payload.botAdmin) {
      try {
        const result = await socket.groupParticipantsUpdate(payload.chat, [actor.mention || actor.ids[0]], 'remove');
        if (Array.isArray(result) && result.some(item => item?.status && String(item.status) !== '200'))
          throw new Error('WhatsApp recusou a remoção');
        warningStore.removeWarnings(root, payload.chat, actor.ids);
        removed = true;
      } catch (error) {
        console.warn('[DENUNCIA] Remoção por limite de advertências falhou:', error?.message || error);
      }
    }
    outcomes.push({ ...actor, added:saved.added, count:saved.count, limit:saved.limit, removed });
  }
  const messageId = await sendReportPages(socket, payload.chat,
    '*🚨 DENÚNCIA FALSA — advertências registradas:*', outcomes);
  return { messageId, recorded:outcomes.length };
}

async function applyNodeAnnulReport(socket, root, payload, isProtectedTarget = () => false) {
  const actors = uniqueActors(payload.actors || [], payload.botIds || [])
    .filter(actor => !isProtectedTarget(payload.chat, actor.ids));
  const result = warningStore.reverseReport(root, payload.chat, payload.pollId,
    payload.targetAliases, payload.targetWarningsToRemove, actors);
  if (!result.applied) {
    const text = result.already ? '*Esta denúncia já foi revertida pela administração.*'
      : '*Não encontrei as advertências originais desta denúncia; nada foi alterado.*';
    const sent = await socket.sendMessage(payload.chat, { text });
    return { applied:false, messageId:sent?.key?.id || sent?.id || '' };
  }
  const outcomes = [];
  for (const item of result.outcomes) {
    let removed = false;
    if (item.count >= item.limit && !item.admin && !warningStore.ownerMatches(root, item.ids) && payload.botAdmin) {
      try {
        const response = await socket.groupParticipantsUpdate(payload.chat, [item.mention || item.ids[0]], 'remove');
        if (Array.isArray(response) && response.some(row => row?.status && String(row.status) !== '200'))
          throw new Error('WhatsApp recusou a remoção');
        warningStore.removeWarnings(root, payload.chat, item.ids);
        removed = true;
      } catch (error) {
        console.warn('[DENUNCIA] Remoção ao reverter denúncia falhou:', error?.message || error);
      }
    }
    outcomes.push({ ...item, mention:item.mention || item.ids[0], added:item.added, removed });
  }
  const target = actorLabel(payload.target || { ids:payload.targetAliases });
  const heading = `*🚨 DENÚNCIA REVERTIDA PELA ADMINISTRAÇÃO*\n${target.tag} — *${target.name}*: ${result.removedFromTarget} advertência(s) retirada(s); total *${result.targetRemaining}*.\nDenunciante e quem votou *verdadeira* receberam 2 advertências cada. Mensagens apagadas não podem ser restauradas.`;
  const messageId = await sendReportPages(socket, payload.chat, heading, outcomes, target.mention ? [target.mention] : []);
  return { applied:true, messageId, outcomes };
}

function installReportPoll(socket, root, proto, options = {}) {
  if (!socket?.ev?.on || installed.has(socket)) return;
  if (!proto?.Message?.PollVoteMessage) throw new Error('protobuf de enquete indisponível');
  installed.add(socket);
  const warningPolicyEnabled = options.warningPolicyEnabled === true ||
    (options.warningPolicyEnabled !== false &&
      typeof options.onFalseReport === 'function' &&
      typeof options.onApprovedReport === 'function');
  const falseVoteWarnings = warningPolicyEnabled;
  const approvedWarnings = warningPolicyEnabled;
  const isProtectedTarget = typeof options.isProtectedTarget === 'function'
    ? options.isProtectedTarget : () => false;
  const onFalseReport = options.onFalseReport || (payload => applyNodeFalseReport(socket,root,payload,isProtectedTarget));
  const onApprovedReport = options.onApprovedReport || (payload => applyNodeApprovedReport(socket,root,payload));
  const onAnnulReport = options.onAnnulReport || (payload => applyNodeAnnulReport(socket,root,payload,isProtectedTarget));
  const file = join(root, 'dados', 'denuncias_pendentes.json');
  const reports = new Map();
  const opening = new Set();
  const annulling = new Set();
  const resetting = new Set();
  const removing = new Set();
  const recent = [];
  try {
    for (const row of JSON.parse(readFileSync(file, 'utf8'))) {
      if (((row?.deadline > Date.now()) || (row?.resolution === 'approved' && row?.annulDeadline > Date.now())) &&
          row.id && row.chat && row.secret)
        reports.set(row.chat + ':' + row.id, row);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[DENUNCIA] Estado anterior indisponível:', error.message);
  }
  function decryptVote(vote, creator, voter, report) {
    const secret = Buffer.from(report.secret, 'base64');
    const sign = Buffer.concat([Buffer.from(report.id), Buffer.from(creator), Buffer.from(voter),
      Buffer.from('Poll Vote'), Buffer.from([1])]);
    const key0 = createHmac('sha256', Buffer.alloc(32)).update(secret).digest();
    const key = createHmac('sha256', key0).update(sign).digest();
    const payload = Buffer.from(vote.encPayload);
    const decipher = createDecipheriv('aes-256-gcm', key, vote.encIv);
    decipher.setAAD(Buffer.from(`${report.id}\0${voter}`));
    decipher.setAuthTag(payload.subarray(-16));
    return proto.Message.PollVoteMessage.decode(Buffer.concat([
      decipher.update(payload.subarray(0, -16)), decipher.final()]));
  }
  function persist() {
    mkdirSync(join(root, 'dados'), { recursive: true });
    const temp = file + '.tmp-' + process.pid;
    writeFileSync(temp, JSON.stringify([...reports.values()]), { mode: 0o600 });
    renameSync(temp, file);
  }
  // Bloqueia mensagens durante os 15 minutos de revisão, antes dos demais
  // listeners de comandos. O estado da espera fica no arquivo de denúncias.
  const originalEmit = socket.ev.emit;
  socket.ev.emit = function (event, upsert, ...rest) {
    if (event !== 'messages.upsert' || upsert?.type !== 'notify')
      return originalEmit.call(this, event, upsert, ...rest);
    const pending = [...reports.values()].filter(row => row.resolution === 'approved' &&
      row.pendingRemoval && !row.annulled);
    if (!pending.length) return originalEmit.call(this, event, upsert, ...rest);
    const messages = (upsert.messages || []).filter(message => {
      const key = message?.key;
      if (!key || key.fromMe || !group(key.remoteJid) || !message.message) return true;
      const match = pending.some(row => row.chat === key.remoteJid &&
        same(aliases(key), row.targetAliases || []) &&
        !isProtectedTarget(row.chat, row.targetAliases || []));
      if (!match) return true;
      if (!message.message.reactionMessage && !message.message.pollUpdateMessage)
        void socket.sendMessage(key.remoteJid, { delete:key })
          .catch(error => console.warn('[DENUNCIA] Falha ao apagar mensagem de pessoa mutada:', error?.message));
      return false;
    });
    return messages.length ? originalEmit.call(this, event, { ...upsert, messages }, ...rest) : false;
  };
  async function applyPendingRemovals() {
    const now = Date.now();
    for (const [key, row] of reports) {
      if (row.resolution !== 'approved' || !row.pendingRemoval || row.annulled ||
          row.removalAt > now || row.removalRetryAt > now || removing.has(key)) continue;
      removing.add(key);
      try {
        const info = await metadata(row.chat);
        const members = Array.isArray(info.participants) ? info.participants : [];
        const target = members.find(member => same(aliases(member), row.targetAliases || []));
        const bot = members.find(member => same(aliases(member),
          aliases({ id:socket.user?.id, lid:socket.user?.lid })));
        if (!target || target.admin || isProtectedTarget(row.chat, aliases(target))) {
          row.pendingRemoval = false;
          persist();
          continue;
        }
        if (!bot?.admin) throw new Error('O bot precisa ser admin para remover a pessoa.');
        const result = await socket.groupParticipantsUpdate(row.chat,[target.id],'remove');
        if (Array.isArray(result) && result.some(item => item?.status && String(item.status) !== '200'))
          throw new Error('WhatsApp recusou a remoção: ' + result.map(item => item.status).join(','));
        row.pendingRemoval = false;
        row.removedAt = Date.now();
        persist();
        console.info('[DENUNCIA] Remoção programada aplicada:', row.chat, row.id);
      } catch (error) {
        row.removalRetryAt = Date.now() + 60_000;
        persist();
        console.warn('[DENUNCIA] Remoção programada adiada:', row.chat, row.id, error?.message);
      } finally { removing.delete(key); }
    }
  }
  setInterval(() => { void applyPendingRemovals().catch(error =>
    console.warn('[DENUNCIA] Verificação das remoções:',error?.message)); }, 5_000).unref();
  function trim() {
    const now = Date.now();
    let dirty = false;
    for (const [key, report] of reports) if (report.resolution === 'approved'
      ? !report.pendingRemoval && report.annulDeadline <= now
      : !report.resolving && (report.deadline <= now || report.done)) {
      reports.delete(key); dirty = true;
    }
    while (recent.length && (recent.length > 10000 || recent[0].at < now - 24 * 60 * 60_000)) recent.shift();
    if (dirty) persist();
  }
  async function metadata(chat) {
    return typeof socket.getGroupMetadataV2 === 'function' ? socket.getGroupMetadataV2(chat) : socket.groupMetadata(chat);
  }
  async function announce(chat, text, mentions) {
    return socket.sendMessage(chat, { text, ...(mentions?.length ? { mentions } : {}) });
  }
  function targetWarningStatus(chat, ids) {
    if (!options.warningStatePath) {
      try { return warningStore.warningStatus(root, chat, ids); }
      catch (error) {
        if (error.code === 'ENOENT') return { count:0, limit:3 };
        throw error;
      }
    }
    let data;
    try { data = JSON.parse(readFileSync(join(options.warningStatePath, 'groups.json'), 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return { count:0, limit:3 };
      throw error;
    }
    const policy = data?.[chat] || {};
    const candidateIds = new Set(ids.map(jid));
    const records = Array.isArray(policy.warningRecords) ? policy.warningRecords : [];
    const counted = new Set();
    let count = 0;
    let found;
    do {
      found = false;
      records.forEach((record, index) => {
        if (counted.has(index) || !Array.isArray(record?.ids)) return;
        const recordIds = record.ids.map(jid);
        if (!recordIds.some(id => candidateIds.has(id))) return;
        counted.add(index);
        recordIds.forEach(id => candidateIds.add(id));
        count += Math.max(0, Number(record.quantity) || 0);
        found = true;
      });
    } while (found);
    const configuredLimit = Number(policy.warningLimit);
    return { count, limit:Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 3 };
  }
  async function create(message, ctx) {
    const chat = message.key.remoteJid;
    const requester = aliases(message.key);
    const targetIds = ctx.participant ? aliases({ id:ctx.participant }) :
      aliases({ id:ctx.mentionedJid?.[0] });
    if (!targetIds.length) {
      await announce(chat, 'Responda à mensagem da pessoa ou marque o @ dela para abrir a denúncia.');
      return;
    }
    const info = await metadata(chat);
    const members = Array.isArray(info.participants) ? info.participants : [];
    const target = members.find(row => same(aliases(row), targetIds));
    if (isProtectedTarget(chat, target ? aliases(target) : targetIds)) return;
    const actor = members.find(row => same(aliases(row), requester));
    const bot = members.find(row => same(aliases(row), aliases({ id:socket.user?.id, lid:socket.user?.lid })));
    if (!bot?.admin) {
      await announce(chat, '⚠️ *Preciso ser administrador deste grupo* para abrir uma denúncia e apagar as mensagens se ela for confirmada.');
      return;
    }
    if (!actor || !target) {
      await announce(chat, '⚠️ Não consegui confirmar quem enviou a denúncia ou quem foi marcado. Responda à mensagem de alguém que ainda está no grupo.');
      return;
    }
    if (target.admin || same(aliases(target), aliases(bot))) {
      await announce(chat, 'Não é possível abrir uma denúncia contra um administrador nem contra o próprio bot.');
      return;
    }
    const targetAliases = [...new Set(aliases(target))];
    if ([...reports.values()].some(row => row.chat === chat && row.resolution === 'approved' &&
        row.pendingRemoval && !row.annulled && same(row.targetAliases || [], targetAliases))) {
      await announce(chat, 'Essa pessoa já está aguardando remoção. Não é possível denunciá-la novamente.');
      return;
    }
    let warnings;
    try { warnings = targetWarningStatus(chat, targetAliases); }
    catch (error) {
      console.warn('[DENUNCIA] Falha ao consultar advertências:', error?.message);
      await announce(chat, 'Não consegui conferir as advertências dessa pessoa agora. Tente novamente em instantes.');
      return;
    }
    if (warnings.count >= warnings.limit) {
      await announce(chat, 'Essa pessoa já atingiu o limite de advertências. Não é possível denunciá-la novamente.');
      return;
    }
    if ([...reports.values()].some(row => row.chat === chat && !row.done && row.deadline > Date.now())) {
      await announce(chat, 'Já existe uma denúncia em votação neste grupo. Aguarde o resultado.');
      return;
    }
    const targetJid = target.id || targetIds[0];
    const recentTarget = recent.findLast(item => item.chat === chat && item.name && same(item.sender, targetAliases));
    const displayName = recentTarget?.name || nickname(target.notify) || nickname(target.name) ||
      nickname(target.username) || await auditedNickname(root, chat, targetAliases);
    if (!displayName) {
      await announce(chat, '⚠️ Não consegui identificar o apelido dessa pessoa. Responda à mensagem mais recente dela para abrir a denúncia.');
      return;
    }
    const secret = randomBytes(32);
    const pollName = [
      `🚨 DENÚNCIA CONTRA @${displayName}`,
      'Só marque verdadeira para foto ou vídeo +18 explícito.',
      'Gemidão não conta. Voto de má-fé: 2 advertências.',
    ].join('\n');
    const pollOptions = falseVoteWarnings && approvedWarnings ? [YES, NO] : [LEGACY_YES, LEGACY_NO];
    const pollPayload = socket.__psevensPollSyntax === 'zapo'
      ? { type:'poll', name:pollName, options:pollOptions, selectableCount:1, messageSecret:secret }
      : { poll:{ name:pollName, values:pollOptions, selectableCount:1, messageSecret:secret } };
    const result = await socket.sendMessage(chat, pollPayload,
      socket.__psevensPollSyntax === 'zapo' ? { messageSecret:secret } : {});
    const pollId = result?.key?.id || result?.id;
    if (!pollId) throw new Error('enquete sem ID');
    const actualSecret = result.message?.messageContextInfo?.messageSecret || secret;
    const reporterAliases = [...new Set(aliases(actor))];
    const reporterMention = actor.id || reporterAliases[0] || '';
    const reporterName = nickname(actor.notify) || nickname(actor.name) || nickname(message.pushName) || 'Denunciante';
    const row = { chat, id:pollId, target:targetJid,
      targetAliases, secret:Buffer.from(actualSecret).toString('base64'),
      falseVoteWarnings: falseVoteWarnings && approvedWarnings,
      approvedWarnings,
      reporterAliases,
      reporter:{ ids:reporterAliases, mention:reporterMention, name:reporterName, admin:!!actor.admin },
      creatorCandidates:[...new Set(aliases({id:result.key?.participant, lid:socket.user?.lid,
        phoneNumber:socket.user?.id}))],
      members:members.map(member => aliases(member)).filter(ids => ids.length),
      deadline:Date.now()+POLL_MINUTES*60_000, voters:{}, done:false };
    reports.set(chat + ':' + row.id, row); persist();
    const mentions = [...new Set(members.filter(member => member !== bot).map(member => aliases(member)[0]).filter(Boolean))];
    const notice = falseVoteWarnings && approvedWarnings
      ? '@todos, confiram antes de votar. Um admin pode *reverter* o resultado respondendo à mensagem final com !reverterdn. Para cancelar uma votação aberta, use !resetardn.'
      : '@todos, votem com justiça. Confiram a denúncia antes de votar.\n\n' +
        '> Se a denúncia for falsa, quem votar *Sim* será removido pela administração.';
    await announce(chat,notice,mentions)
      .catch(error => console.warn('[DENUNCIA] Aviso da enquete:', error?.message));
  }
  async function vote(message, content) {
    const update = content.pollUpdateMessage;
    const pollId = update.pollCreationMessageKey?.id;
    const chat = message.key.remoteJid;
    const row = reports.get(chat + ':' + pollId);
    if (!row || row.done || row.deadline <= Date.now() || resetting.has(chat)) return;
    const voterCandidates = [...new Set(aliases(message.key))];
    const botAliases = aliases({ id:socket.user?.id, lid:socket.user?.lid });
    if (!voterCandidates.length || same(voterCandidates,row.targetAliases) || same(voterCandidates,botAliases)) return;
    let decrypted;
    for (const creator of row.creatorCandidates) {
      for (const voter of voterCandidates) {
        try {
          decrypted = decryptVote(update.vote, creator, voter, row);
          break;
        } catch { /* LID and JID addressing can differ per group. */ }
      }
      if (decrypted) break;
    }
    if (!decrypted) {
      console.warn('[DENUNCIA] Voto recebido, mas a versão do WhatsApp não permitiu a leitura:', chat, pollId);
      return;
    }
    const voterMember = (row.members || []).find(ids => same(ids,voterCandidates));
    if (!voterMember) return;
    const voter = voterMember.find(x => x.endsWith('@lid')) || voterMember[0];
    if (!voter) return;
    const selected = (decrypted.selectedOptions || []).map(x => Buffer.from(x).toString('hex'));
    const choice = selected.some(hash => YES_HASHES.has(hash)) ? 'true'
      : selected.some(hash => NO_HASHES.has(hash)) ? 'false' : null;
    if (choice) row.voters[voter] = { choice, ids:voterMember };
    else delete row.voters[voter];
    persist();
    const votes = Object.values(row.voters);
    const trueVotes = votes.filter(value => value === true || value?.choice === 'true').length;
    const falseVotes = votes.filter(value => value === false || value?.choice === 'false').length;
    if (row.falseVoteWarnings && falseVotes >= FALSE_REQUIRED_VOTES) {
      row.done = true; persist();
      try {
        const info = await metadata(chat);
        const participants = Array.isArray(info.participants) ? info.participants : [];
        const botAliases = aliases({ id:socket.user?.id, lid:socket.user?.lid });
        const bot = participants.find(member => same(aliases(member),botAliases));
        const reporterMember = participants.find(member => same(aliases(member),row.reporterAliases || []));
        const reporter = reporterMember
          ? { ids:[...new Set(aliases(reporterMember))], mention:reporterMember.id || row.reporter?.mention || '',
            name:nickname(reporterMember.notify) || nickname(reporterMember.name) || row.reporter?.name || 'Denunciante',
            admin:!!reporterMember.admin }
          : (row.reporter || { ids:row.reporterAliases || [], name:'Denunciante', mention:'', admin:false });
        const actors = [];
        for (const [storedId, value] of Object.entries(row.voters)) {
          if (!(value === true || value?.choice === 'true')) continue;
          const ids = Array.isArray(value?.ids) ? value.ids :
            ((row.members || []).find(memberIds => memberIds.includes(jid(storedId))) || [storedId]);
          if (!Array.isArray(ids) || !ids.length) continue;
          const member = participants.find(candidate => same(aliases(candidate),ids));
          const memberIds = member ? [...new Set(aliases(member))] : ids;
          if (!memberIds.length || same(memberIds,botAliases)) continue;
          if (actors.some(actor => same(actor.ids,memberIds))) continue;
          actors.push({ ids:memberIds, admin:!!member?.admin,
            mention:member?.id || ids[0], name:nickname(member?.notify) || nickname(member?.name) ||
              nickname(member?.username) || ids[0].split('@')[0] });
        }
        await onFalseReport({ chat, pollId:row.id, reporter, actors,
          botIds:botAliases, botAdmin:!!bot?.admin });
      } catch (error) {
        console.error('[DENUNCIA] Falha ao registrar advertências da denúncia falsa:',error?.message);
      } finally {
        reports.delete(chat + ':' + row.id); persist();
      }
      return;
    }
    if (trueVotes < REQUIRED_VOTES) return;
    row.done = true;
    row.resolving = row.approvedWarnings;
    persist();
    try {
      const info = await metadata(chat);
      const target = (info.participants || []).find(x => same(aliases(x),row.targetAliases));
      if (isProtectedTarget(chat, target ? aliases(target) : row.targetAliases)) return;
      const bot = (info.participants || []).find(x => same(aliases(x),botAliases));
      if (!target || target.admin || !bot?.admin) {
        await announce(chat, 'A votação terminou, mas não consegui aplicar a decisão. Confira se a pessoa ainda está no grupo e se o bot é admin.');
        return;
      }
      const keys = recent.filter(item => item.chat === chat && same(item.sender,row.targetAliases))
        .map(item => item.key).filter((key,index,all) => all.findIndex(other => other.id === key.id) === index);
      let deleted = 0;
      for (const key of keys) {
        try { await socket.sendMessage(chat,{ delete:key }); deleted++; }
        catch (error) { console.warn('[DENUNCIA] Mensagem indisponível para apagar:', error?.message); }
        if (keys.length > 1) await new Promise(resolve => setTimeout(resolve,300));
      }
      if (row.approvedWarnings) {
        const yesVoters=[];
        for (const [storedId,value] of Object.entries(row.voters)) {
          const choice=value === true ? 'true' : value === false ? 'false' : value?.choice;
          if (choice !== 'true') continue;
          const ids=Array.isArray(value?.ids) ? value.ids :
            ((row.members || []).find(memberIds => memberIds.includes(jid(storedId))) || [storedId]);
          if (!ids.length || same(ids,botAliases) || yesVoters.some(actor => same(actor.ids,ids))) continue;
          const member=(info.participants || []).find(candidate => same(aliases(candidate),ids));
          const voterInfo={ ids:member ? [...new Set(aliases(member))] : ids,
            mention:member?.id || ids[0], admin:!!member?.admin,
            name:nickname(member?.notify) || nickname(member?.name) || nickname(member?.username) || ids[0].split('@')[0] };
          yesVoters.push(voterInfo);
        }
        const targetInfo={ ids:[...new Set(aliases(target))], mention:target.id,
          name:nickname(target.notify) || nickname(target.name) || nickname(target.username) || target.id.split('@')[0],
          admin:!!target.admin };
        row.yesVoters=yesVoters;
        const applied=await onApprovedReport({ chat, pollId:row.id, targetAliases:row.targetAliases,
          target:targetInfo, yesVoters, deletedCount:deleted, botIds:botAliases, botAdmin:!!bot.admin });
        if (!applied?.messageId) throw new Error('O bot não confirmou a mensagem de resultado.');
        row.resolution='approved';
        row.outcomeMessageId=applied.messageId;
        row.targetWarningsAdded=Number.isSafeInteger(applied.warningsAdded) ? applied.warningsAdded : 2;
        const count = Number(applied.warningCount);
        const limit = Number(applied.warningLimit);
        if (Number.isSafeInteger(count) && Number.isSafeInteger(limit) && limit > 0 && count >= limit) {
          row.pendingRemoval = true;
          row.removalAt = Date.now() + REMOVAL_GRACE_MS;
        }
        row.annulDeadline=Date.now()+30*24*60*60_000;
        row.resolving=false;
        row.done=true;
        persist();
      } else {
        const removal = await socket.groupParticipantsUpdate(chat,[target.id],'remove');
        if (Array.isArray(removal) && removal.some(item => item.status && String(item.status) !== '200'))
          throw new Error('WhatsApp recusou a remoção: ' + JSON.stringify(removal.map(item => item.status)));
        await announce(chat, `*${REQUIRED_VOTES} votos Sim.* Pessoa removida. Apaguei ${deleted} mensagem(ns) ainda disponíveis.`);
      }
    } finally {
      if (row.resolution !== 'approved') reports.delete(chat + ':' + row.id);
      row.resolving=false;
      persist();
    }
  }
  async function annul(message, ctx) {
    const chat=message.key.remoteJid;
    const requester=aliases(message.key);
    const info=await metadata(chat);
    const participants=Array.isArray(info.participants) ? info.participants : [];
    const admin=participants.find(member => same(aliases(member),requester));
    if (!admin?.admin) {
      await announce(chat,'⚠️ Só um administrador do grupo pode anular uma denúncia.');
      return;
    }
    const quotedId=ctx?.stanzaId;
    if (!quotedId) {
      await announce(chat,'Responda à mensagem final da denúncia com *!reverterdn* para desfazer as advertências.');
      return;
    }
    const row=[...reports.values()].find(item => item.chat===chat && item.resolution==='approved' &&
      item.outcomeMessageId===quotedId && item.annulDeadline>Date.now());
    if (!row) {
      await announce(chat,'Não achei uma decisão aprovada nesta mensagem. Responda ao resultado original do bot.');
      return;
    }
    if (row.annulled) {
      await announce(chat,'Esta denúncia já foi anulada pela administração.');
      return;
    }
    if (row.removedAt) {
      await announce(chat,'A remoção desta denúncia já aconteceu. Não é possível reverter por este comando.');
      return;
    }
    const botAliases=aliases({id:socket.user?.id,lid:socket.user?.lid});
    const bot=participants.find(member => same(aliases(member),botAliases));
    const targetMember=participants.find(member => same(aliases(member),row.targetAliases));
    const target={ ids:row.targetAliases, mention:targetMember?.id || row.targetAliases[0],
      name:nickname(targetMember?.notify) || nickname(targetMember?.name) || row.targetAliases[0]?.split('@')[0] || 'Membro',
      admin:!!targetMember?.admin };
    const actors=[];
    const savedActors=[
      { ids:row.reporterAliases || row.reporter?.ids || [], mention:row.reporter?.mention,
        name:row.reporter?.name || 'Denunciante' },
      ...(row.yesVoters || []),
    ];
    for (const saved of savedActors) {
      const savedIds=saved.ids || [];
      const member=participants.find(candidate => same(aliases(candidate),savedIds));
      const actor={ ids:member ? [...new Set(aliases(member))] : savedIds,
        mention:member?.id || saved.mention || savedIds[0],
        name:nickname(member?.notify) || nickname(member?.name) || saved.name || savedIds[0]?.split('@')[0] || 'Votante',
        admin:!!member?.admin };
      if (actor.ids.length && !same(actor.ids,botAliases) && !actors.some(item => same(item.ids,actor.ids))) actors.push(actor);
    }
    try {
      const result=await onAnnulReport({ chat,pollId:row.id,targetAliases:row.targetAliases,target,
        targetWarningsToRemove:Number.isSafeInteger(row.targetWarningsAdded) ? row.targetWarningsAdded : 1,
        actors,botIds:botAliases,botAdmin:!!bot?.admin,commandId:message.key.id });
      if (result?.applied) {
        row.annulled=true;
        row.annulledAt=Date.now();
        row.pendingRemoval=false;
        persist();
      }
    } catch (error) {
      console.error('[DENUNCIA] Falha ao anular decisão:',error?.message);
      await announce(chat,'Não consegui concluir a anulação. A decisão original continua registrada.');
    }
  }
  async function reset(message) {
    const chat=message.key.remoteJid;
    const info=await metadata(chat);
    const participants=Array.isArray(info.participants) ? info.participants : [];
    const requester=aliases(message.key);
    const admin=participants.find(member => same(aliases(member),requester));
    if (!admin?.admin) {
      await announce(chat,'⚠️ Só um administrador do grupo pode cancelar uma votação aberta.');
      return;
    }
    const row=[...reports.values()].find(item => item.chat===chat && !item.done &&
      !item.resolving && item.deadline>Date.now());
    if (!row) {
      await announce(chat,'Não há denúncia em votação neste grupo. *!resetardn* só cancela uma votação aberta; para desfazer um resultado, responda à mensagem final com *!reverterdn*.');
      return;
    }
    row.done=true;
    reports.delete(chat + ':' + row.id);
    persist();
    try { await socket.sendMessage(chat,{ delete:{ remoteJid:chat, id:row.id, fromMe:true } }); }
    catch (error) { console.warn('[DENUNCIA] Não consegui apagar a enquete cancelada:',error?.message); }
    await announce(chat,'*Votação cancelada pela administração.* Os votos desta denúncia não serão contados. Para reverter um resultado já aplicado, responda à mensagem final com *!reverterdn*.');
  }
  socket.ev.on('messages.upsert', upsert => {
    if (upsert?.type !== 'notify') return;
    for (const message of upsert.messages || []) {
      if (!message?.message || !group(message.key?.remoteJid)) continue;
      const content = unwrap(message.message);
      const chat = message.key.remoteJid;
      if (content.pollUpdateMessage) {
        void vote(message,content).catch(error => console.error('[DENUNCIA] Voto:',error?.message));
        continue;
      }
      if (!message.key.fromMe) recent.push({ chat, sender:aliases(message.key), key:message.key, at:Date.now(),
        name: nickname(message.pushName) });
      trim();
      const body = textOf(content).trim();
      const stamp = Number(message.messageTimestamp ?? message.timestampSeconds);
      const fresh = !Number.isFinite(stamp) || stamp <= 0 || Date.now() - stamp * 1000 <= 120_000;
      if (approvedWarnings && body && isAnnulCommand(body) && !message.key.fromMe && fresh && !annulling.has(chat)) {
        annulling.add(chat);
        void annul(message,context(content))
          .catch(error => console.error('[DENUNCIA] Anulação:',error?.message))
          .finally(() => annulling.delete(chat));
        continue;
      }
      if (approvedWarnings && body && isResetCommand(body) && !message.key.fromMe && fresh && !resetting.has(chat)) {
        resetting.add(chat);
        void reset(message)
          .catch(error => console.error('[DENUNCIA] Cancelamento:',error?.message))
          .finally(() => resetting.delete(chat));
        continue;
      }
      if (body && isReportCommand(body) && !message.key.fromMe && fresh && !opening.has(chat)) {
        opening.add(chat);
        void create(message, context(content))
          .catch(error => console.error('[DENUNCIA] Abertura:',error?.message))
          .finally(() => opening.delete(chat));
      }
    }
  });
  console.log('[DENUNCIA] Enquetes de moderação disponíveis.');
}

module.exports = { installReportPoll, isReportCommand, isReportControlCommand,
  isReportControlMessage, filterReportControlUpsert };
