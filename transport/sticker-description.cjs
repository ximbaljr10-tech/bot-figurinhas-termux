'use strict';

const TITLE = 'Quer fig em vídeo? Acesse psevens.online';
const DESCRIPTION = '.';
const EXIF_HEADER = Buffer.from([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
  0x01, 0x00, 0x41, 0x57, 0x07, 0x00, 0x00, 0x00,
  0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
]);

function readStickerMetadata(exif) {
  if (!Buffer.isBuffer(exif)) return {};
  try {
    const start = exif.indexOf(0x7b, 20);
    return start < 0 ? {} : JSON.parse(exif.subarray(start).toString('utf8'));
  } catch {
    return {};
  }
}

async function setStickerDescription(webp, Image) {
  if (typeof Image !== 'function') throw new TypeError('Image constructor is required');
  const image = new Image();
  await image.load(webp);
  const metadata = readStickerMetadata(image.exif);
  if (metadata['sticker-pack-name'] === TITLE &&
      metadata['sticker-pack-publisher'] === DESCRIPTION) return webp;
  const body = Buffer.from(JSON.stringify({
    ...metadata,
    'sticker-pack-id': metadata['sticker-pack-id'] || 'psevens',
    'sticker-pack-name': TITLE,
    'sticker-pack-publisher': DESCRIPTION,
    emojis: metadata.emojis || [''],
  }), 'utf8');
  const header = Buffer.from(EXIF_HEADER);
  header.writeUInt32LE(body.length, 14);
  image.exif = Buffer.concat([header, body]);
  return image.save(null);
}

module.exports = { TITLE, DESCRIPTION, setStickerDescription };
