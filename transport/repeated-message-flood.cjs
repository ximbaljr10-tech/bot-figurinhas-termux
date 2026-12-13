'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { addWarnings, removeWarnings } = require('./report-warning-store.cjs');

const GROUP = /^\d+(?:-\d+)?@g\.us$/u;
const USER = /^\d+@(lid|s\.whatsapp\.net)$/u;
const WINDOW_MS = 120_000;
const THRESHOLD = 6;
const normalizeJid = value => String(value || '').replace(/:\d+(?=@)/u, '');
const unique = values => [...new Set(values.map(normalizeJid).filter(value => USER.test(value)))];
const aliases = value => unique([value?.id, value?.jid, value?.lid, value?.phoneNumber,
  value?.participant, value?.participantAlt, value?.remoteJidAlt]);
const same = (left, right) => left.some(id => right.includes(id));

function unwrap(message) {
  let current = message || {};
  for (let index = 0; index < 5; index++) {
    const next = current.ephemeralMessage?.message || current.viewOnceMessage?.message ||
      current.viewOnceMessageV2?.message || current.documentWithCaptionMessage?.message;
    if (!next) break;
    current = next;
  }
  return current;
}

function fingerprint(message) {
  const body = unwrap(message);
  const sticker = body.stickerMessage || body.audioStickerMessage?.message?.stickerMessage;
  if (sticker) {
    const hash = sticker.fileSha256;
    if (!hash || Buffer.from(hash).length !== 32) return '';
    return `sticker:${Buffer.from(hash).toString('hex')}`;
  }
  const raw = body.conversation || body.extendedTextMessage?.text;
  if (typeof raw !== 'string') return '';
  const clean = raw.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/gu, '')
    .trim().replace(/\s+/gu, ' ').toLocaleLowerCase('pt-BR');
  return clean && clean.length <= 4096 ? `text:${clean}` : '';
}

function installRepeatedMessageFlood(socket, root, options = {}) {
  const streaks = new Map();
  const seen = new Map();
  const jobs = new Map();
  const roleCache = new Map();
  const protectedTarget = options.isProtectedTarget || (() => false);

  async function role(chat, senderIds) {
    const cached = roleCache.get(chat);
    if (cached && cached.until > Date.now()) {
      const person = cached.members.find(row => same(aliases(row), senderIds));
      return { person, members: cached.members, botAdmin: cached.botAdmin };
    }
    const metadata = typeof socket.getGroupMetadataV2 === 'function'
      ? await socket.getGroupMetadataV2(chat) : await socket.groupMetadata(chat);
    const members = Array.isArray(metadata?.participants) ? metadata.participants : [];
    const botIds = unique([socket.user?.id, socket.user?.lid]);
    const botAdmin = members.some(row => row.admin && same(aliases(row), botIds));
    roleCache.set(chat, { members, botAdmin, until: Date.now() + 30_000 });
    if (roleCache.size > 200) roleCache.delete(roleCache.keys().next().value);
    return { person: members.find(row => same(aliases(row), senderIds)), members, botAdmin };
  }

  function queue(chat, task) {
    const previous = jobs.get(chat) || Promise.resolve();
    const next = previous.catch(() => {}).then(task).catch(error =>
      console.warn('[ANTIFLOOD] Falha ao moderar:', error?.message || String(error)));
    jobs.set(chat, next);
    void next.finally(() => { if (jobs.get(chat) === next) jobs.delete(chat); });
  }

  async function moderate(info, count) {
    const chat = info.key.remoteJid;
    const senderIds = aliases(info.key);
    if (!senderIds.length) return;
    const { person, members, botAdmin } = await role(chat, senderIds);
    if (!person || person.admin || protectedTarget(chat, [...senderIds, ...aliases(person)], members)) return;
    const ids = unique([...senderIds, ...aliases(person)]);
    try {
      const settings = JSON.parse(readFileSync(join(root, 'dados', 'settings.json'), 'utf8'));
      const ownerIds = unique([
        settings.numerodono && `${String(settings.numerodono).replace(/\D/gu, '')}@s.whatsapp.net`,
        settings.numerodono_lid,
      ]);
      if (same(ids, ownerIds)) return;
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('[ANTIFLOOD] Dono:', error?.message || String(error));
    }
    const target = person.id || ids[0];
    if (botAdmin) {
      await socket.sendMessage(chat, { delete: info.key }).catch(error =>
        console.warn('[ANTIFLOOD] Não apagou mensagem:', error?.message || String(error)));
    }
    if (count % THRESHOLD !== 0) return;
    if (typeof options.onStrike === 'function') {
      await options.onStrike({ chat, target, targetAliases: ids, messageId: info.key.id,
        botAdmin, admin: false });
      return;
    }
    const result = addWarnings(root, chat, ids, 1, `antiflood:${info.key.id}`);
    if (!result.added) return;
    const at = `@${target.split('@')[0]}`;
    const remove = result.count >= result.limit && botAdmin;
    await socket.sendMessage(chat, { text: remove
      ? `🚫 ${at} repetiu mensagens ou figurinhas e atingiu ${result.count}/${result.limit} advertências. Removendo do grupo.`
      : `⚠️ ${at} repetiu ${THRESHOLD} mensagens ou figurinhas. Advertência ${result.count}/${result.limit}.`,
      mentions: [target] });
    if (remove) {
      const response = await socket.groupParticipantsUpdate(chat, [target], 'remove');
      if (Array.isArray(response) && response.some(row => Number(row.status) >= 200 && Number(row.status) < 300))
        removeWarnings(root, chat, ids);
    }
  }

  socket.ev.on('messages.upsert', upsert => {
    if (upsert?.type !== 'notify') return;
    for (const info of upsert.messages || []) {
      const chat = info?.key?.remoteJid;
      const id = info?.key?.id;
      if (!GROUP.test(chat || '') || !id || info.key.fromMe) continue;
      const senderIds = aliases(info.key);
      if (!senderIds.length) continue;
      const seenKey = `${chat}:${id}`;
      if (seen.has(seenKey)) continue;
      seen.set(seenKey, true);
      if (seen.size > 4000) seen.delete(seen.keys().next().value);
      const sentAt = Number(info.messageTimestamp?.low ?? info.messageTimestamp ?? info.timestampSeconds) * 1000;
      const now = Date.now();
      if (Number.isFinite(sentAt) && sentAt > 0 && (now - sentAt > WINDOW_MS || sentAt - now > 30_000)) continue;
      const print = fingerprint(info.message);
      const previous = streaks.get(chat);
      const continuing = print && previous?.print === print && same(previous.ids, senderIds) &&
        now - previous.lastAt <= WINDOW_MS;
      const count = continuing ? previous.count + 1 : 1;
      streaks.delete(chat);
      streaks.set(chat, { ids: senderIds, print, count, lastAt: now });
      if (streaks.size > 400) streaks.delete(streaks.keys().next().value);
      if (print && count >= THRESHOLD) queue(chat, () => moderate(info, count));
    }
  });
  return { fingerprint };
}

module.exports = { installRepeatedMessageFlood, fingerprint };
