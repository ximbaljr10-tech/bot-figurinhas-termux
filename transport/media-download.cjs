'use strict';

const { open, unlink } = require('node:fs/promises');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');

async function downloadToDisk(conn, files, options) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(options.timeoutMs)]);
  const created = new Set();

  async function save({ message, path }) {
    const file = await open(path, 'wx', 0o600);
    created.add(path);
    try {
      signal.throwIfAborted();
      let size = 0;
      const limit = new Transform({ transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > options.maxBytes) callback(new Error(`stream exceeded max bytes limit (${options.maxBytes})`));
        else callback(null, chunk);
      } });
      const stream = await conn.downloadMediaStream(message, { ...options, signal });
      // Zapo only ends this stream after validating the media integrity.
      await pipeline(stream, limit, file.createWriteStream(), { signal });
    } finally {
      await file.close();
    }
  }

  let failure;
  await Promise.all(files.map(async file => {
    try { await save(file); }
    catch (error) {
      failure ??= error;
      controller.abort(failure);
    }
  }));
  if (failure) {
    await Promise.allSettled([...created].map(path => unlink(path)));
    throw failure;
  }
}

module.exports = { downloadToDisk };
