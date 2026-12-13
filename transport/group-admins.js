'use strict'

function normalizeUserJid(value) {
  const jid = String(value || '').trim().replace(/:\d+(?=@)/, '')
  return /^\d+@(lid|s\.whatsapp\.net)$/.test(jid) ? jid : null
}

function participantJids(participant) {
  if (!participant || typeof participant !== 'object') return []
  return [...new Set([
    participant.id, participant.jid, participant.lid, participant.lidJid,
    participant.phoneJid, participant.phoneNumber,
  ].map(normalizeUserJid).filter(Boolean))]
}

module.exports = { normalizeUserJid, participantJids }
