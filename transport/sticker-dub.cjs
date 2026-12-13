'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, readFile, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const { setStickerDescription } = require('./sticker-description.cjs');
const { Image: WebpImage } = require('node-webpmux');

const exec = promisify(execFile);
const TTL_MS = 120_000;
const MAX_STICKER = 2 * 1024 * 1024;
const MAX_AUDIO = 16 * 1024 * 1024;
const MAX_SESSIONS = 32;

function normalized(jid) { return String(jid || '').replace(/:\d+@/, '@'); }
async function transcodeDubAudio(source) {
  if (!Buffer.isBuffer(source) || source.length === 0 || source.length > MAX_AUDIO)
    throw new Error('AUDIO_INVALID');
  const dir = await mkdtemp(join(tmpdir(), 'p7-dub-audio-'));
  try {
    const input = join(dir, 'input');
    const output = join(dir, 'audio.ogg');
    await writeFile(input, source, { mode: 0o600 });
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      '-i', input, '-vn', '-t', '20', '-map', '0:a:0', '-ac', '1', '-ar', '48000',
      '-c:a', 'libopus', '-b:a', '24k', '-f', 'ogg', output],
    { timeout: 30_000, maxBuffer: 128 * 1024 });
    const [{ stdout }, audio] = await Promise.all([
      exec('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
        '-of', 'default=noprint_wrappers=1:nokey=1', output],
      { timeout: 5000, maxBuffer: 1024 }),
      readFile(output),
    ]);
    if (!audio.length) throw new Error('AUDIO_INVALID');
    return { audio, seconds: Math.max(1, Math.min(20, Number(stdout.trim()) || 1)) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

function createDubFlow({ parse, downloadSticker, downloadAudio, send, reply }) {
  const sessions = new Map();
  const seen = new Map();
  function match(group, ids) {
    const wanted = new Set(ids.map(normalized).filter(Boolean));
    for (const [key, session] of sessions) {
      if (session.expires <= Date.now()) {
        sessions.delete(key);
        continue;
      }
      if (session.group === group && session.ids.some(id => wanted.has(id))) return [key, session];
    }
    return [];
  }
  async function handle(info) {
    const msg = parse(info);
    if (!msg || !msg.group?.endsWith('@g.us') || !msg.ids?.length) return false;
    const command = /^(?:[!+#./])\s*(dublar|usar)\s*$/i.exec(String(msg.text || '').trim())?.[1]?.toLowerCase();
    const active = match(msg.group, msg.ids);
    if (command || (active.length && msg.directAudio)) {
      const id = msg.info?.key?.id;
      if (id) {
        const key = `${msg.group}:${id}`;
        if ((seen.get(key) || 0) > Date.now()) return true;
        if (seen.size >= 1024) seen.delete(seen.keys().next().value);
        seen.set(key, Date.now() + TTL_MS);
      }
    }
    if (command === 'dublar') {
      if (!msg.quotedSticker) {
        await reply(msg, 'Responda à figurinha com *!dublar*.');
        return true;
      }
      if (active.length) sessions.delete(active[0]);
      while (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
      const key = `${msg.group}:${normalized(msg.ids[0])}`;
      const session = { group: msg.group, ids: msg.ids.map(normalized), expires: Date.now() + TTL_MS };
      sessions.set(key, session);
      setTimeout(() => {
        if (sessions.get(key) === session) sessions.delete(key);
      }, TTL_MS).unref();
      session.webp = Promise.resolve().then(() => downloadSticker(msg.quotedSticker, msg))
        .then(webp => {
          if (!Buffer.isBuffer(webp) || webp.length > MAX_STICKER ||
              webp.toString('ascii', 0, 4) !== 'RIFF' || webp.toString('ascii', 8, 12) !== 'WEBP')
            throw new Error('STICKER_INVALID');
          return webp;
        }).catch(error => {
          session.downloadError = error;
          return null;
        });
      // The visual WebP is reused. Any audio on the quoted sticker is intentionally discarded.
      await reply(msg, '🎙️ Figurinha guardada por 2 min. Envie um áudio ou responda a um com *!usar*.');
      return true;
    }
    const [key, session] = active;
    if (command === 'usar' && !session) {
      await reply(msg, 'Responda primeiro à figurinha com *!dublar*.');
      return true;
    }
    if (!session) return false;
    const media = command === 'usar' ? msg.quotedAudio : msg.directAudio;
    if (command === 'usar' && !media) {
      await reply(msg, 'Responda a um áudio com *!usar*.');
      return true;
    }
    if (!media) return false;
    if (session.busy) return true;
    session.busy = true;
    try {
      const [webp, source] = await Promise.all([session.webp, downloadAudio(media, msg)]);
      if (!webp) throw session.downloadError || new Error('STICKER_INVALID');
      const [{ audio, seconds }, stampedWebp] = await Promise.all([
        transcodeDubAudio(source),
        setStickerDescription(webp, WebpImage),
      ]);
      await send({ msg, webp: stampedWebp, audio, seconds });
      sessions.delete(key);
    } catch (error) {
      console.warn('[STICKER_DUB]', error?.code || error?.message || error);
      sessions.delete(key);
      await reply(msg, 'Não consegui dublar essa figurinha. Responda à figurinha com *!dublar* e envie o áudio novamente.');
    } finally { session.busy = false; }
    return true;
  }
  return { handle };
}

module.exports = { createDubFlow };
