'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const exec = promisify(execFile);

function hasPlaybackMetadata(audio) {
  const seconds = Number(audio.seconds);
  return Number.isSafeInteger(seconds) && seconds > 0 && /^audio\//i.test(audio.mimetype || '');
}

async function recoverPlaybackMetadata(audio, path) {
  if (hasPlaybackMetadata(audio)) return audio;
  const { stdout } = await exec('ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe', '-format_whitelist', 'ogg,mp3,mov,aac,wav',
    '-select_streams', 'a:0', '-show_entries', 'stream=codec_name,duration:format=format_name,duration',
    '-of', 'json', path,
  ], { timeout: 5000, maxBuffer: 8 * 1024 });
  const { streams, format } = JSON.parse(stdout);
  const stream = streams?.[0];
  const duration = Number(stream?.duration) || Number(format?.duration);
  const detected = {
    ogg: stream?.codec_name === 'opus' ? 'audio/ogg; codecs=opus' : 'audio/ogg',
    mp3: 'audio/mpeg', mov: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav',
  }[format?.format_name?.split(',')[0]];
  const mimetype = /^audio\//i.test(audio.mimetype || '') ? audio.mimetype : detected;
  if (!stream || !(Number.isFinite(duration) && duration > 0) || !mimetype)
    throw new Error('Dados do som original indisponíveis.');
  return { ...audio, seconds: Math.max(1, Math.round(duration)), mimetype };
}

module.exports = { hasPlaybackMetadata, recoverPlaybackMetadata };
