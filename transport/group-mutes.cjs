'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { normalizeUserJid } = require('./group-admins');

function installGroupMutes(conn, state) {
  const muted = new Map();
  function update(chat, rows) {
    const now = Math.floor(Date.now() / 1000);
    const entries = new Map();
    for (const [jid, row] of Object.entries(rows || {})) {
      if (Number.isSafeInteger(row?.until) && (row.until === 0 || row.until > now))
        entries.set(jid, row.until);
    }
    if (entries.size) muted.set(chat, entries);
    else muted.delete(chat);
  }

  try {
    const groups = JSON.parse(readFileSync(join(state, 'groups.json'), 'utf8'));
    for (const [chat, policy] of Object.entries(groups)) {
      if (policy?.mutes) update(chat, policy.mutes);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[MUTE] Falha ao carregar o estado:', error.message);
  }

  const emit = conn.ev.emit;
  conn.ev.emit = function (event, upsert, ...rest) {
    if (event !== 'messages.upsert' || upsert?.type !== 'notify' || !muted.size)
      return emit.call(this, event, upsert, ...rest);
    const now = Math.floor(Date.now() / 1000);
    const messages = upsert.messages.filter(message => {
      const key = message.key;
      if (!message.message || !key || key.fromMe || !key.id) return true;
      const chat = key.remoteJid;
      const entries = muted.get(chat);
      if (!entries) return true;
      const matches = [key.participant, key.participantAlt || message.participantAlt]
        .map(normalizeUserJid).some(jid => {
          const until = entries.get(jid);
          if (until > 0 && until <= now) entries.delete(jid);
          return until === 0 || until > now;
        });
      if (!matches) return true;
      if (!message.message.reactionMessage && !message.message.pollUpdateMessage) {
        void conn.sendMessage(chat, { delete: key }).catch(error => {
          console.warn('[MUTE] Falha ao apagar mensagem:', error.message);
        });
      }
      return false;
    });
    if (messages.length) return emit.call(this, event, { ...upsert, messages }, ...rest);
    return false;
  };
  return update;
}

module.exports = { installGroupMutes };
