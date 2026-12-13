'use strict';

const { readFile, rename, stat, unlink, writeFile } = require('node:fs/promises');
const { join } = require('node:path');

function normalize(value) {
  return String(value || '').toLowerCase().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .replace(/\s+/g, ' ').trim();
}

function hasPhrase(text, phrases) {
  const haystack = ` ${normalize(text)} `;
  return Array.isArray(phrases) && phrases.some(phrase => {
    const needle = normalize(phrase);
    return needle && haystack.includes(` ${needle} `);
  });
}

function uniquePhrases(values) {
  const seen = new Set();
  return (Array.isArray(values) ? values : []).map(value => String(value || '').trim())
    .filter(value => {
      const key = normalize(value);
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

module.exports = function createAntibot({ conn, state, normalizeUserJid, participantJids, prefix = '!' }) {
  const file = join(state, 'groups.json');
  const owners = new Set(String(process.env.YESTE_OWNERS || '').split(',').map(normalizeUserJid).filter(Boolean));
  let cached = {};
  let cachedMtime = -1;
  let mutation = Promise.resolve();

  async function load(force = false) {
    const details = await stat(file).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    const mtime = details?.mtimeMs || 0;
    if (!force && mtime === cachedMtime) return cached;
    try {
      const parsed = JSON.parse(await readFile(file, 'utf8'));
      cached = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      cachedMtime = mtime;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      cached = {};
      cachedMtime = 0;
    }
    return cached;
  }

  function save(mutator) {
    mutation = mutation.catch(() => {}).then(async () => {
      const groups = await load(true);
      await mutator(groups);
      const pending = `${file}.${process.pid}.${Date.now()}.antibot-pending`;
      try {
        await writeFile(pending, `${JSON.stringify(groups, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
        await rename(pending, file);
      } finally {
        await unlink(pending).catch(() => {});
      }
      cached = groups;
      cachedMtime = (await stat(file)).mtimeMs;
    });
    return mutation;
  }

  function actorIds(metadata, sender, info) {
    const direct = [sender, info.key?.participant, info.key?.participantAlt, info.participantAlt]
      .map(normalizeUserJid).filter(Boolean);
    const actor = metadata.participants.find(participant =>
      participantJids(participant).some(id => direct.includes(id)));
    return { actor, ids: [...new Set([...direct, ...participantJids(actor)])] };
  }

  async function permissions(chat, sender, info) {
    const metadata = await conn.getGroupMetadataV2(chat);
    const identity = actorIds(metadata, sender, info);
    const botIds = [conn.user?.id, conn.user?.lid].map(normalizeUserJid).filter(Boolean);
    const bot = metadata.participants.find(participant =>
      participantJids(participant).some(id => botIds.includes(id)));
    return {
      ...identity,
      allowed: Boolean(identity.actor?.admin) || identity.ids.some(id => owners.has(id)),
      protected: Boolean(identity.actor?.admin) || identity.ids.some(id => owners.has(id) || botIds.includes(id)),
      botAdmin: Boolean(bot?.admin),
    };
  }

  async function send(chat, text) {
    await conn.sendMessage(chat, { text }).catch(error =>
      console.warn('[YESTE_ANTIBOT] Não foi possível responder:', error.message));
  }

  async function command(chat, text, sender, info) {
    if (!text.startsWith(prefix)) return false;
    const body = text.slice(prefix.length).trim();
    const space = body.indexOf(' ');
    const name = (space < 0 ? body : body.slice(0, space)).toLowerCase();
    const argument = (space < 0 ? '' : body.slice(space + 1)).trim();
    if (!['antibot', 'addantibot', 'delantibot', 'listaantibot'].includes(name)) return false;
    const access = await permissions(chat, sender, info);
    if (!access.allowed) {
      await send(chat, '*🤖 Apenas administradores podem configurar o antibot.*');
      return true;
    }
    const groups = await load();
    const current = groups[chat]?.antibot;
    const phrases = uniquePhrases(current?.frases);
    if (name === 'listaantibot') {
      await send(chat, `*🤖 Frases do antibot — ${phrases.length}*\n\n${phrases.length ? phrases.map(item => `➜ ${item}`).join('\n') : 'Lista vazia.'}`);
      return true;
    }
    if (name === 'antibot') {
      const enabled = /^(?:1|on|ativar)$/i.test(argument) ? true
        : /^(?:0|off|desativar)$/i.test(argument) ? false
        : !Boolean(current?.active);
      await save(data => {
        const group = data[chat] ||= {};
        group.antibot = { active: enabled, frases: uniquePhrases(group.antibot?.frases) };
      });
      await send(chat, `*🤖 Antibot ${enabled ? 'ativado ✅' : 'desativado ❌'}*`);
      return true;
    }
    if (!argument || normalize(argument).split(' ').length < 2 || argument.length > 100) {
      await send(chat, `*🤖 Use: ${prefix + name} zueira bot*`);
      return true;
    }
    let changed = false;
    await save(data => {
      const group = data[chat] ||= {};
      const old = uniquePhrases(group.antibot?.frases);
      if (name === 'addantibot') {
        if (!old.some(item => normalize(item) === normalize(argument))) {
          old.push(argument);
          changed = true;
        }
      } else {
        const kept = old.filter(item => normalize(item) !== normalize(argument));
        changed = kept.length !== old.length;
        old.splice(0, old.length, ...kept);
      }
      group.antibot = { active: Boolean(group.antibot?.active), frases: old };
    });
    await send(chat, changed
      ? `*🤖 Frase ${name === 'addantibot' ? 'adicionada' : 'removida'} ✅*\n➜ ${argument}`
      : '*🤖 Nenhuma alteração na lista do antibot.*');
    return true;
  }

  async function handle({ info, text, sender }) {
    const chat = info.key?.remoteJid;
    if (!chat || info.key?.fromMe) return false;
    if (await command(chat, String(text || ''), sender, info)) return true;
    const groups = await load();
    const config = groups[chat]?.antibot;
    if (!config?.active || !hasPhrase(text, config.frases)) return false;
    const access = await permissions(chat, sender, info);
    if (access.protected) return false;
    let deleted = false;
    let removed = false;
    try {
      await conn.sendMessage(chat, { delete: info.key });
      deleted = true;
    } catch (error) {
      console.warn('[YESTE_ANTIBOT] Falha ao apagar:', error.message);
    }
    if (access.botAdmin && access.ids.length) {
      try {
        const result = await conn.groupParticipantsUpdate(chat, [{
          jid: access.ids[0], alternate: access.ids.find(id => id !== access.ids[0]),
        }], 'remove');
        removed = Array.isArray(result) && result.some(item => Number(item.status) >= 200 && Number(item.status) < 300);
      } catch (error) {
        console.warn('[YESTE_ANTIBOT] Falha ao remover:', error.message);
      }
    }
    console.info('[YESTE_ANTIBOT] grupo=%s remetente=%s apagada=%s removido=%s',
      chat, sender, deleted, removed);
    return true;
  }

  return { handle, hasPhrase, normalize };
};

module.exports.normalize = normalize;
module.exports.hasPhrase = hasPhrase;
