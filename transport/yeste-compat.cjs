'use strict'

const { EventEmitter } = require('node:events')
const { AsyncLocalStorage } = require('node:async_hooks')
const { readFile } = require('node:fs/promises')
const { fileURLToPath } = require('node:url')
const { buildAckNode } = require('zapo-js/transport')
const { proto } = require('zapo-js')
const { normalizeUserJid } = require('./group-admins')
const { jpegForProfile } = require('./profile-image.cjs')
const audioStickerWire = Symbol.for('psevens.audio-sticker-wire')

function normalizeGroup(metadata) {
  const participants = metadata.participants.map(participant => ({
    ...participant,
    id: participant.jid,
    admin: participant.isSuperAdmin ? 'superadmin' : participant.isAdmin ? 'admin' : null
  }))
  return {
    ...metadata,
    id: metadata.jid,
    size: metadata.size ?? participants.length,
    participants
  }
}

function installYesteCompatibility(conn, client, { invalidateGroup }) {
  const ws = new EventEmitter()
  const outbound = new AsyncLocalStorage()
  Object.defineProperty(ws, 'isOpen', { get: () => conn.connected })

  client.on('message_send', event => {
    if (event.id && event.to) conn.ev.emit('outgoing.message', { chat:event.to, id:event.id })
    const result = outbound.getStore()
    if (result) result.message = event.message
  })
  const send = conn.sendMessage.bind(conn)
  conn.sendMessage = function sendMessage(jid, content, options = {}) {
    const message = content && typeof content === 'object' ? { ...content } : content
    const sendOptions = { ...options, id: options.id ?? options.messageId }
    if (message?.edit) {
      sendOptions.editKey = message.edit
      delete message.edit
    }
    if (options.quoted?.key?.id && !options.quoted.rawNode) {
      const { key, message: quotedMessage } = options.quoted
      sendOptions.quoted = {
        id: key.id, remoteJid: key.remoteJid,
        participant: key.participant ?? (key.fromMe ? conn.user?.id : key.remoteJid),
        message: quotedMessage
      }
    }
    const result = {}
    return outbound.run(result, async () => {
      const ack = await send(jid, message, sendOptions)
      if (!ack?.id) throw new Error('O Zapo não retornou o ID da mensagem.')
      return { ...ack, key: { remoteJid: jid, id: ack.id, fromMe: true }, message: result.message }
    })
  }

  client.on('debug_transport_node_in', ({ node }) => {
    const { tag, attrs = {} } = node
    if (tag === 'ack' && attrs.class === 'message') ws.emit('CB:ack,class:message', node)
    if (tag === 'receipt') ws.emit('CB:receipt', node)
    if (tag === 'call') ws.emit('CB:call', node)
    if (tag === 'message') ws.emit('CB:message', node)
    if (tag === 'iq' && attrs.type === 'error') ws.emit('CB:iq,type:error', node)
  })

  let pairingReady = false
  client.on('auth_pairing_required', ({ forceManual } = {}) => {
    pairingReady = true
    ws.emit('pairing.ready', forceManual === true)
  })
  client.on('auth_paired', () => {
    pairingReady = false
    ws.emit('CB:iq,,pair-success')
  })
  conn.ev.on('connection.update', ({ connection }) => {
    if (connection === 'close') {
      pairingReady = false
      ws.emit('pairing.closed')
    }
  })

  function awaitPairingReady() {
    if (pairingReady || client.getState().hasQr) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error('O WhatsApp não iniciou o pareamento a tempo.')), 20000)
      const ready = () => finish()
      const closed = () => finish(new Error('A conexão encerrou antes de gerar o código.'))
      function finish(error) {
        clearTimeout(timeout)
        ws.off('pairing.ready', ready)
        ws.off('pairing.closed', closed)
        if (error) reject(error)
        else resolve()
      }
      ws.on('pairing.ready', ready)
      ws.on('pairing.closed', closed)
    })
  }

  const authState = {
    get creds() {
      const { meJid, meLid } = client.getCredentials() ?? {}
      return {
        registered: client.getState().registered === true,
        me: meJid ? { id: meJid, lid: meLid } : undefined
      }
    }
  }

  return Object.assign(conn, {
    authState,
    ws,
    groupMetadata(jid) {
      return conn.getGroupMetadataV2(jid)
    },
    async groupFetchAllParticipating() {
      const groups = await client.group.queryAllGroups()
      return Object.fromEntries(groups.map(group => [group.jid, normalizeGroup(group)]))
    },
    async groupLeave(jid) {
      await client.group.leaveGroup([jid])
      invalidateGroup(jid)
    },
    groupRequestParticipantsList(jid) {
      return client.group.queryMembershipApprovalRequests(jid)
    },
    async groupRequestParticipantsUpdate(jid, participants, action) {
      const requests = [...new Set(participants)]
      if (action === 'approve') await client.group.approveMembershipRequests(jid, requests)
      else if (action === 'reject') await client.group.rejectMembershipRequests(jid, requests)
      else throw new Error('Ação inválida para solicitações de entrada.')
      invalidateGroup(jid)
      // O Zapo confirma o lote, sem retornar um status individual.
    },
    async profilePictureUrl(jid, type = 'preview') {
      const photo = await client.profile.getProfilePicture(jid, type)
      return photo.url ?? (photo.directPath ? new URL(photo.directPath, 'https://mmg.whatsapp.net').href : undefined)
    },
    async updateProfilePicture(jid, source) {
      const input = source?.url ?? source
      const file = input instanceof URL ? fileURLToPath(input) : input
      const bytes = typeof file === 'string' ? await readFile(file) : file
      if (!(bytes instanceof Uint8Array)) throw new TypeError('Formato inválido para foto de perfil.')
      const ownIds = [conn.user?.id, conn.user?.lid].map(normalizeUserJid).filter(Boolean)
      const target = ownIds.includes(normalizeUserJid(jid)) ? undefined : jid
      const photo = await jpegForProfile(bytes, true)
      await client.profile.setProfilePicture(photo, target)
    },
    async fetchStatus(...jids) {
      const users = [...new Set(jids.flat().filter(Boolean))]
      return Promise.all(users.map(async jid => {
        const { status } = await client.profile.getStatus(jid)
        return { id: jid, status: status == null ? undefined : { status } }
      }))
    },
    async relayMessage(jid, message, { messageId, ...options } = {}) {
      if (Object.keys(options).length || jid.endsWith('@broadcast')) {
        throw new Error('O modo de otimização não oferece este tipo de envio direcionado.')
      }
      if (!conn.connected) throw new Error('O WhatsApp está desconectado.')
      const wire = message?.[audioStickerWire]
      const payload = wire ? {
        messageContextInfo: message.messageContextInfo,
        audioStickerMessage: proto.Message.FutureProofMessage.decode(wire)
      } : message
      if (wire && !payload.audioStickerMessage?.message?.stickerMessage?.audioMessage) {
        throw new Error('A figurinha preparada está sem áudio.')
      }
      return (await client.message.send(jid, payload, { id: messageId })).id
    },
    async requestPairingCode(phoneNumber) {
      if (!/^[1-9][0-9]{6,14}$/.test(phoneNumber)) throw new Error('Número com DDI inválido para pareamento.')
      if (authState.creds.registered) throw new Error('O WhatsApp já está pareado.')
      await awaitPairingReady()
      const code = await client.auth.requestPairingCode(phoneNumber)
      ws.emit('CB:iq,type:set,pair-device')
      return code
    },
    sendMessageAck(node, error) {
      const { id, from } = node?.attrs ?? {}
      if (node?.tag !== 'message' || !id || !from) return Promise.resolve()
      return client.lowlevel.sendNode(buildAckNode({ kind: 'message', node, id, to: from, error }))
    },
    uploadStickerMedia(source, type, mimetype, options = {}) {
      if (!conn.connected) throw new Error('O WhatsApp está desconectado.')
      return client.message.upload(source, { type, mimetype, timeoutMs: 20000,
        firstFrameLength: options.firstFrameLength })
    },
    async chatModify(modification, jid) {
      const last = modification?.lastMessages?.[0]
      if (modification?.clear !== true || last?.key?.remoteJid !== jid ||
          !last.key.id || !Number.isSafeInteger(last.messageTimestamp)) {
        throw new Error('A limpeza precisa de uma mensagem recente do próprio grupo.')
      }
      await client.chat.set({
        schema: 'ClearChat', chatJid: jid, deleteStarred: '0', deleteMedia: '0',
        messageRange: {
          lastMessageTimestamp: last.messageTimestamp,
          messages: [{ key: last.key, timestamp: last.messageTimestamp }]
        }
      })
    }
  })
}

module.exports = { installYesteCompatibility, normalizeGroup }
