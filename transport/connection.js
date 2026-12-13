const { EventEmitter, on } = require('node:events')
const { mkdirSync } = require('node:fs')
const { dirname, join } = require('node:path')
const { setTimeout: sleep } = require('node:timers/promises')
const { normalizeUserJid, participantJids } = require('./group-admins')
const { installYesteCompatibility, normalizeGroup } = require('./yeste-compat.cjs')
const { jpegForProfile } = require('./profile-image.cjs')

const mediaMimetypes = {
    image: 'image/jpeg', video: 'video/mp4', ptv: 'video/mp4', audio: 'audio/mpeg',
    document: 'application/octet-stream', sticker: 'image/webp'
}

async function prepareMedia(input, { type, mimetype, fileName, ptt }) {
    let media = input?.url ?? input
    if (media instanceof URL) media = media.href
    if (media instanceof ArrayBuffer) media = new Uint8Array(media)
    const category = type === 'ptv' ? 'video' : type
    const compatibleMime = (value) => {
        if (typeof value !== 'string') return
        if (type === 'document' || (type === 'sticker' ? value === 'image/webp' : value.startsWith(category + '/'))) return value
    }
    const mimeTypeFor = (path) => typeof path === 'string' ? compatibleMime(require('mime-types').lookup(path)) : undefined
    let response
    if (typeof media === 'string') {
        if (/^https?:\/\//i.test(media)) {
            const url = new URL(media)
            response = await require('node-fetch')(url, { timeout: 15_000 })
            if (!response.ok || !response.body) {
                response.body?.destroy()
                throw new Error(`Não foi possível obter a mídia (HTTP ${response.status}).`)
            }
            const contentType = response.headers.get('content-type')
            if (contentType && !/^application\/octet-stream(?:;|$)/i.test(contentType)) mimetype ??= compatibleMime(contentType)
            mimetype ??= mimeTypeFor(url.pathname)
            media = response.body
        } else {
            mimetype ??= mimeTypeFor(media)
        }
    } else if (!mimetype && media instanceof Uint8Array) {
        const detected = await require('file-type').fromBuffer(media).catch(() => undefined)
        mimetype = compatibleMime(detected?.mime)
    }
    mimetype ??= mimeTypeFor(fileName) ?? (type === 'audio' && ptt ? 'audio/ogg; codecs=opus' : mediaMimetypes[type])
    return { media, mimetype, release: () => response?.body?.destroy() }
}

function createConn({ authPath = join(__dirname, '..', '.auth-zapo', 'state.sqlite') } = {}) {
    globalThis.WebSocket ??= require('undici').WebSocket
    const { createNoopLogger, createStore, proto, unwrapMessage, WaClient, WA_DISCONNECT_REASONS } = require('zapo-js')
    const { createSqliteStore } = require('@zapo-js/store-sqlite')

    if (authPath !== ':memory:') mkdirSync(dirname(authPath), { recursive: true, mode: 0o700 })
    const store = createStore({
        backends: { sqlite: createSqliteStore({ path: authPath, driver: 'node' }) },
        providers: {
            auth: 'sqlite',
            signal: 'sqlite',
            preKey: 'sqlite',
            session: 'sqlite',
            identity: 'sqlite',
            senderKey: 'sqlite',
            appState: 'sqlite',
            privacyToken: 'sqlite',
            messages: 'none',
            threads: 'none',
            contacts: 'sqlite'
        }
    })

    const client = new WaClient({ store, sessionId: 'default' }, createNoopLogger())
    const ev = new EventEmitter({ captureRejections: true })
    const groupCache = new Map()
    ev.on('error', (error) => console.error('Erro na conexão do WhatsApp:', error.message))
    let connecting
    let closing
    let reconnectTimer
    let reconnectDelay = 1000
    let shouldReconnect = false
    let online = false
    let loggedOut = false
    let replaced = false
    const startedAtSeconds = Math.floor(Date.now() / 1000)
    const seenIncoming = new Map()

    function isConnected() {
        return online && !closing && client.getState().connected
    }

    function findGroupParticipant(groupJid, jid) {
        const primary = normalizeUserJid(jid)
        return groupCache.get(groupJid)?.metadata?.participants.find((participant) =>
            participantJids(participant).includes(primary)
        )
    }

    async function resolveModerationParticipant(groupJid, metadata, jid, alternate) {
        const received = [jid, alternate].map(normalizeUserJid).filter(Boolean)
        if (!received.length) throw new Error('O participante do grupo não tem um identificador válido.')
        const member = metadata.participants.find((participant) =>
            participantJids(participant).some((id) => received.includes(id))
        )
        const known = [...(member ? participantJids(member) : []), ...received]
        const mode = metadata.addressingMode
        if (!mode) return normalizeUserJid(member?.id) ?? received[0]

        const suffix = mode === 'lid' ? '@lid' : '@s.whatsapp.net'
        const address = known.find((id) => id.endsWith(suffix))
        if (address) return address

        const ids = await conn.resolveAccountJids(received[0], groupJid)
        const resolved = ids.find((id) => id.endsWith(suffix))
        if (!resolved) throw new Error(`O participante não tem um identificador confirmado para o modo ${mode} do grupo.`)
        return resolved
    }

    async function resolveMessageTarget(jid, target) {
        const key = target.key ?? target
        if (!jid.endsWith('@g.us')) return key
        if (key.remoteJid && key.remoteJid !== jid) throw new Error('A mensagem precisa pertencer a este grupo.')
        const metadata = await conn.getGroupMetadataV2(jid)
        const self = key.fromMe ? conn.user : undefined
        const participant = await resolveModerationParticipant(
            jid, metadata, key.participant ?? self?.id, key.participantAlt ?? self?.lid
        )
        return { ...key, participant }
    }

    async function uploadInteractiveMedia(message, type) {
        const { media, mimetype, release } = await prepareMedia(message[type], { ...message, type })
        try {
            return await client.message.upload(media, { type, mimetype })
        } finally {
            release()
        }
    }

    async function buildInteractiveMessage(message) {
        let content
        if (message.interactiveMessage) {
            const { interactiveMessage } = message
            const imageMessage = await uploadInteractiveMedia(message, 'image')
            content = {
                interactiveMessage: {
                    ...interactiveMessage,
                    header: { ...interactiveMessage.header, hasMediaAttachment: true, imageMessage }
                }
            }
        } else if (Array.isArray(message.sections)) {
            content = {
                listMessage: {
                    sections: message.sections,
                    buttonText: message.buttonText,
                    title: message.title,
                    footerText: message.footer ?? message.footerText,
                    description: message.text ?? message.description,
                    listType: proto.Message.ListMessage.ListType.SINGLE_SELECT
                }
            }
        } else {
            const { HeaderType, Button } = proto.Message.ButtonsMessage
            const buttonsMessage = {
                buttons: message.buttons.map((button) => ({ ...button, type: Button.Type.RESPONSE })),
                contentText: message.text ?? message.caption,
                footerText: message.footer ?? message.footerText,
                headerType: HeaderType.EMPTY
            }
            const media = ['image', 'video', 'document', 'location']
                .find((type) => message[type] != null || message[type + 'Message'] != null)
            if (media) {
                const field = media + 'Message'
                buttonsMessage.headerType = HeaderType[media.toUpperCase()]
                if (message[field] || media === 'location') {
                    buttonsMessage[field] = message[field] ?? message[media]
                } else {
                    const upload = await uploadInteractiveMedia(message, media)
                    buttonsMessage[field] = { ...upload, fileName: message.fileName, jpegThumbnail: message.jpegThumbnail }
                }
            }
            content = { buttonsMessage }
        }
        return message.viewOnce ? { viewOnceMessage: { message: content } } : content
    }

    function scheduleReconnect() {
        if (!shouldReconnect || connecting || closing || reconnectTimer) return

        reconnectTimer = setTimeout(() => {
            reconnectTimer = undefined
            connect().catch((error) => ev.emit('error', error))
        }, reconnectDelay)
        reconnectDelay = Math.min(reconnectDelay * 2, 30_000)
    }

    async function connect() {
        if (closing) throw new Error('A conexão do WhatsApp foi encerrada.')
        if (online) return
        if (connecting) return connecting

        clearTimeout(reconnectTimer)
        reconnectTimer = undefined
        shouldReconnect = false
        replaced = false
        connecting = Promise.resolve().then(() => {
            if (!closing) return client.connect()
        }).catch((error) => {
            shouldReconnect = !closing && !loggedOut && !replaced
            throw error
        }).finally(() => {
            connecting = undefined
            scheduleReconnect()
        })
        return connecting
    }

    client.on('connection', (event) => {
        if (closing && event.status === 'open') return
        online = event.status === 'open'
        if (!online) groupCache.clear()
        loggedOut = event.isLogout === true
        replaced = event.reason === WA_DISCONNECT_REASONS.STREAM_ERROR_REPLACED
        if (online || loggedOut || replaced) {
            clearTimeout(reconnectTimer)
            reconnectTimer = undefined
            reconnectDelay = 1000
        }

        shouldReconnect = !online && !loggedOut && !replaced && !closing
        scheduleReconnect()
        ev.emit('connection.update', {
            connection: event.status,
            reason: event.reason,
            isLogout: loggedOut
        })
    })

    client.on('auth_qr', ({ qr }) => ev.emit('connection.update', { qr }))
    client.on('error', (error) => ev.emit('error', error))
    client.on('call', (event) => ev.emit('call', event))
    client.on('group', ({ groupJid, action, participants }) => {
        groupCache.delete(groupJid)
        if (groupJid && participants?.length && (action === 'add' || action === 'remove')) {
            const members = new Map()
            for (const { jid, phoneJid, lidJid } of participants) {
                const aliases = [...new Set(participantJids({ jid, phoneNumber: phoneJid, lid: lidJid }))]
                const id = normalizeUserJid(jid) ?? aliases[0]
                if (id) members.set(id, aliases)
            }
            if (!members.size) return
            ev.emit('group-participants.update', {
                id: groupJid,
                action,
                participants: [...members.keys()],
                participantAliases: Object.fromEntries(members)
            })
        }
    })
    client.on('message', (event) => {
        if (!event.message || unwrapMessage(event.message).protocolMessage) return
        const content = unwrapMessage(event.message)
        if (Object.keys(content).every((key) =>
            key === 'senderKeyDistributionMessage' || key === 'messageContextInfo')) return
        const timestamp = Number(event.timestampSeconds)
        if (Number.isFinite(timestamp) && timestamp > 0 && timestamp < startedAtSeconds - 30) return
        const id = event.key?.id
        const chat = event.key?.remoteJid
        if (id && chat) {
            const key = chat + ':' + id
            if (seenIncoming.has(key)) return
            seenIncoming.set(key, Date.now())
            if (seenIncoming.size > 20_000) {
                for (const oldKey of seenIncoming.keys()) {
                    seenIncoming.delete(oldKey)
                    if (seenIncoming.size <= 15_000) break
                }
            }
        }
        ev.emit('messages.upsert', {
            type: 'notify',
            messages: [{ ...event, messageTimestamp: event.timestampSeconds }]
        })
    })

    const conn = {
        ev,
        connect,
        downloadMedia(message, options) { return client.message.downloadBytes(message, options) },
        downloadMediaStream(message, options) { return client.message.download(message, options) },
        get connected() {
            return isConnected()
        },
        get user() {
            const { meJid: id, meLid: lid } = client.getCredentials() ?? {}
            if (!id) return
            return lid ? { id, lid } : { id }
        },
        async getGroupMetadataV2(jid, senders = []) {
            if (!jid.endsWith('@g.us')) return ''

            const cached = groupCache.get(jid)
            if (cached?.pending) return cached.pending
            const senderJids = [].concat(senders).map(normalizeUserJid).filter(Boolean)
            const includesSenders = cached && senderJids.every((sender) =>
                cached.metadata.participants.some((participant) => participantJids(participant).includes(sender))
            )
            if (includesSenders) return cached.metadata

            const entry = {}
            entry.pending = client.group.queryGroupMetadata(jid).then((metadata) => {
                entry.metadata = normalizeGroup(metadata)
                entry.pending = undefined
                return entry.metadata
            }).catch((error) => {
                if (groupCache.get(jid) === entry) groupCache.delete(jid)
                throw error
            })
            groupCache.set(jid, entry)
            return entry.pending
        },
        async onWhatsApp(...numbers) {
            const resolved = await Promise.all(numbers.flat().map(async (number) => {
                const value = String(number).trim()
                if (/^\+?[\d .()-]+$/.test(value)) return value.replace(/\D/g, '')
                const jid = normalizeUserJid(value)
                if (!jid) return
                const phone = jid.endsWith('@s.whatsapp.net') ? jid :
                    (await conn.resolveAccountJids(jid)).find((id) => id.endsWith('@s.whatsapp.net'))
                return phone?.split('@')[0]
            }))
            const phones = [...new Set(resolved.filter(Boolean))]
            if (!phones.length) return []

            const results = await client.profile.getLidsByPhoneNumbers(phones)
            return results.map(({ phoneJid, lidJid, exists }) => ({
                jid: phoneJid,
                lid: lidJid ?? undefined,
                exists
            }))
        },
        resolveGroupMention(groupJid, jid, aliases = []) {
            const participant = [jid, ...aliases].map((id) => findGroupParticipant(groupJid, id)).find(Boolean)
            const mode = groupCache.get(groupJid)?.metadata?.addressingMode
            if (mode) {
                const suffix = mode === 'lid' ? '@lid' : '@s.whatsapp.net'
                const known = [...(participant ? participantJids(participant) : []), jid, ...aliases]
                const address = known.map(normalizeUserJid).find((id) => id?.endsWith(suffix))
                if (address) return address
            }
            return normalizeUserJid(participant?.id ?? jid)
        },
        async resolveAccountJids(jid, groupJid) {
            const primary = normalizeUserJid(jid)
            if (!primary) return []

            const participant = findGroupParticipant(groupJid, primary)
            const groupJids = participant ? [...new Set(participantJids(participant))] : []
            if (groupJids.some((id) => id.endsWith('@lid') !== primary.endsWith('@lid'))) return groupJids

            const session = store.session('default')
            const contact = await session.contacts.getByJid(primary)
            const contactJids = contact ? participantJids(contact) : []
            if (contactJids.includes(primary) && contactJids.some((id) => id.endsWith('@lid')) &&
                contactJids.some((id) => id.endsWith('@s.whatsapp.net'))) {
                return [...new Set(contactJids)]
            }

            const devices = await session.deviceList.findByAnyUserJid(primary)
            const deviceJids = [devices?.userJid, devices?.altUserJid].map(normalizeUserJid).filter(Boolean)
            if (deviceJids.includes(primary) && deviceJids.some((id) => id.endsWith('@lid') !== primary.endsWith('@lid'))) {
                return deviceJids
            }

            for (const { metadata } of groupCache.values()) {
                for (const participant of metadata?.participants ?? []) {
                    const jids = participantJids(participant)
                    if (jids.includes(primary) && jids.some((id) => id.endsWith('@lid') !== primary.endsWith('@lid'))) {
                        return [...new Set(jids)]
                    }
                }
            }
            return [primary]
        },
        async readMessages(keys) {
            const messages = keys.filter((key) => key.remoteJid && key.id && !key.fromMe)
                .map((key) => ({
                    key: {
                        ...key,
                        isGroup: key.remoteJid.endsWith('@g.us'),
                        isBroadcast: key.remoteJid.endsWith('@broadcast')
                    }
                }))
            if (!messages.length) return

            const privacy = await client.privacy.getPrivacySettings()
            const type = (privacy.readReceipts ?? privacy.readreceipts) === 'all' ? 'read' : 'read-self'
            await client.message.sendReceipt(messages, { type })
        },
        async groupParticipantsUpdate(jid, participants, action) {
            const operations = {
                add: 'addParticipants',
                remove: 'removeParticipants',
                promote: 'promoteParticipants',
                demote: 'demoteParticipants'
            }
            if (!Object.hasOwn(operations, action)) throw new Error('Ação de grupo não suportada: ' + action)
            const metadata = action === 'add' ? undefined : await conn.getGroupMetadataV2(jid)
            const addresses = await Promise.all(participants.map(async (participant) => {
                const target = typeof participant === 'string' ? { jid: participant } : participant
                if (metadata) {
                    return resolveModerationParticipant(jid, metadata, target.jid, target.alternate)
                }

                const primary = normalizeUserJid(target.jid) ?? normalizeUserJid(target.alternate)
                if (!primary) throw new Error('O participante do grupo não tem um identificador válido.')
                const member = findGroupParticipant(jid, primary)
                if (member) return member.id
                const ids = [primary, normalizeUserJid(target.alternate), ...await conn.resolveAccountJids(primary, jid)].filter(Boolean)
                const groupTarget = conn.resolveGroupMention(jid, primary, ids)
                if (groupTarget !== primary) return groupTarget
                return ids.find((id) => id.endsWith('@s.whatsapp.net')) ?? primary
            }))
            const results = await client.group[operations[action]](jid, [...new Set(addresses)])
            groupCache.delete(jid)
            return results.map(({ jid, code, raw }) => ({ jid, status: String(code), content: raw }))
        },
        groupInviteCode(jid) {
            return client.group.queryInviteCode(jid)
        },
        groupAcceptInvite(code) {
            return client.group.joinGroupViaLink(code)
        },
        updateBlockStatus(jid, action) {
            if (action === 'block') return client.privacy.blockUser(jid)
            if (action === 'unblock') return client.privacy.unblockUser(jid)
            throw new Error('Ação de bloqueio inválida.')
        },
        async groupUpdatePicture(jid, message) {
            const bytes = await client.message.downloadBytes(message)
            const image = bytes[0] === 0xff && bytes[1] === 0xd8 ? bytes : await jpegForProfile(bytes)
            await client.profile.setProfilePicture(image, jid)
        },
        async groupUpdateSubject(jid, subject) {
            await client.group.setSubject(jid, subject)
            groupCache.delete(jid)
        },
        async groupUpdateDescription(jid, description) {
            const { descId } = await conn.getGroupMetadataV2(jid)
            await client.group.setDescription(jid, description || null, descId)
            groupCache.delete(jid)
        },
        async groupSettingUpdate(jid, setting) {
            const settings = {
                announcement: ['announcement', true],
                not_announcement: ['announcement', false],
                locked: ['restrict', true],
                unlocked: ['restrict', false]
            }
            if (!Object.hasOwn(settings, setting)) throw new Error('Configuração de grupo inválida: ' + setting)
            const [name, enabled] = settings[setting]
            await client.group.setSetting(jid, name, enabled)
            groupCache.delete(jid)
        },
        async sendPresenceUpdate(type, jid) {
            if (type === 'available' || type === 'unavailable') {
                await client.presence.send(type)
                ev.emit('connection.update', { isOnline: type === 'available' })
                return
            }
            if (type === 'recording') {
                await client.presence.sendChatstate(jid, { state: 'composing', media: 'audio' })
                return
            }
            if (type === 'composing' || type === 'paused') {
                await client.presence.sendChatstate(jid, { state: type })
                return
            }
            throw new Error('Tipo de presença inválido: ' + type)
        },
        async sendMessage(jid, content, options = {}) {
            if (!isConnected()) throw new Error('O WhatsApp está desconectado.')

            const { quoted, ...sendOptions } = options
            sendOptions.quote ??= quoted
            if (typeof content === 'string') return client.message.send(jid, content, sendOptions)

            const { mentions, contextInfo, ...message } = content
            sendOptions.mentions ??= mentions
            if (contextInfo) {
                if (message.type) message.contextInfo = contextInfo
                else sendOptions.contextInfo = { ...sendOptions.contextInfo, raw: { ...contextInfo, ...sendOptions.contextInfo?.raw } }
            }

            if (message.type === 'revoke' || message.delete) {
                const target = await resolveMessageTarget(jid, message.target ?? message.delete)
                const revoke = message.type ? { ...message, target } : { type: 'revoke', target }
                return client.message.send(jid, revoke, sendOptions)
            }
            if (message.type === 'reaction' || message.react) {
                const target = await resolveMessageTarget(jid, message.target ?? message.react.key)
                const reaction = message.type ? { ...message, target } : { type: 'reaction', emoji: message.react.text, target }
                return client.message.send(jid, reaction, sendOptions)
            }

            if (message.listMessage || message.buttonsMessage ||
                (message.interactiveMessage && message.image == null)) {
                return client.message.send(jid, message, sendOptions)
            }
            if (message.interactiveMessage || Array.isArray(message.sections) || Array.isArray(message.buttons)) {
                const interactive = await buildInteractiveMessage(message)
                return client.message.send(jid, interactive, sendOptions)
            }

            const mediaType = message.type && Object.hasOwn(mediaMimetypes, message.type) ? message.type :
                Object.keys(mediaMimetypes).find((type) => message[type] != null)
            if (mediaType) {
                const { [mediaType]: source, ...fields } = message
                const { media, mimetype, release } = await prepareMedia(source ?? fields.media, { ...fields, type: mediaType })
                try {
                    return await client.message.send(jid, { ...fields, type: mediaType, media, mimetype }, sendOptions)
                } finally {
                    release()
                }
            }
            if (message.type) return client.message.send(jid, message, sendOptions)
            if (message.location) return client.message.send(jid, { locationMessage: message.location }, sendOptions)
            if (typeof message.text === 'string') {
                return client.message.send(jid, { ...message, type: 'text' }, sendOptions)
            }
            return client.message.send(jid, message, sendOptions)
        },
        async unlink() {
            if (!isConnected()) throw new Error('O WhatsApp está desconectado.')
            const abort = new AbortController()
            const timeout = setTimeout(() => abort.abort(), 15_000)
            try {
                const updates = on(ev, 'connection.update', { signal: abort.signal })
                const waitForLogout = (async () => {
                    for await (const [update] of updates) if (update.isLogout) return
                })()
                await Promise.race([waitForLogout, client.logout().then(() => waitForLogout)])
                while (await store.session('default').auth.load()) {
                    await sleep(50, undefined, { signal: abort.signal })
                }
            } finally {
                clearTimeout(timeout)
                abort.abort()
            }
        },
        end() {
            if (closing) return closing
            clearTimeout(reconnectTimer)
            reconnectTimer = undefined
            closing = Promise.resolve().then(async () => {
                try {
                    await client.disconnect()
                } finally {
                    await connecting?.catch(() => {})
                    await store.destroy()
                }
            })
            return closing
        }
    }
    return installYesteCompatibility(conn, client, { invalidateGroup: (jid) => groupCache.delete(jid) })
}

module.exports = createConn
