'use strict';

const { execFile } = require('node:child_process');
const { mkdtemp, writeFile, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { promisify } = require('node:util');
const exec = promisify(execFile);

async function jpegForProfile(bytes, square = false) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 10 * 1024 * 1024) throw new Error('Foto de perfil inválida.');
  const dir = await mkdtemp(join(tmpdir(), 'yeste-foto-'));
  try {
    const input = join(dir, 'foto');
    const output = join(dir, 'foto.jpg');
    await writeFile(input, bytes, { mode: 0o600 });
    const filter = square
      ? 'crop=min(iw\\,ih):min(iw\\,ih),scale=640:640'
      : 'scale=min(640\\,iw):min(640\\,ih):force_original_aspect_ratio=decrease';
    await exec('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe',
      '-format_whitelist', 'image2,jpeg_pipe,png_pipe,webp_pipe,gif', '-i', input,
      '-frames:v', '1', '-vf', filter, '-q:v', '3', output], { timeout: 8000, maxBuffer: 64 * 1024 });
    return await readFile(output);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

module.exports = { jpegForProfile };
