'use strict';
// Zero-dependency crisp synthetic PNG generator (Node built-in zlib) for zero-student-data vision & concurrency probes.
const fs = require('node:fs');
const zlib = require('node:zlib');

const FONT = {
  0: ['111', '101', '101', '101', '111'],
  1: ['010', '010', '010', '010', '010'],
  2: ['111', '001', '111', '100', '111'],
  3: ['111', '001', '111', '001', '111'],
  4: ['101', '101', '111', '001', '001'],
  5: ['111', '100', '111', '001', '111'],
  6: ['111', '100', '111', '101', '111'],
  7: ['111', '001', '001', '001', '001'],
  8: ['111', '101', '111', '101', '111'],
  9: ['111', '101', '111', '001', '111'],
};

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(tag, data) {
  const tagBuf = Buffer.from(tag, 'ascii');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([tagBuf, data])), 0);
  return Buffer.concat([len, tagBuf, data, crc]);
}

function makeSyntheticPng(outPath, digits) {
  const str = String(digits);
  const scale = 24;
  const margin = 24;
  const gap = 20;
  const charW = 3 * scale;
  const charH = 5 * scale;
  const width = margin * 2 + str.length * charW + Math.max(0, str.length - 1) * gap;
  const height = margin * 2 + charH;

  // 1 filter byte + width * 3 RGB bytes per scanline, initialized to white (255).
  const stride = 1 + width * 3;
  const raw = Buffer.alloc(height * stride, 255);
  for (let y = 0; y < height; y++) raw[y * stride] = 0;

  for (let idx = 0; idx < str.length; idx++) {
    const bmp = FONT[str[idx]] || FONT['0'];
    const ox = margin + idx * (charW + gap);
    for (let r = 0; r < bmp.length; r++) {
      const row = bmp[r];
      for (let c = 0; c < row.length; c++) {
        if (row[c] !== '1') continue;
        for (let y = margin + r * scale; y < margin + (r + 1) * scale; y++) {
          const base = y * stride + 1;
          for (let x = ox + c * scale; x < ox + (c + 1) * scale; x++) {
            const p = base + x * 3;
            raw[p] = 0;
            raw[p + 1] = 0;
            raw[p + 2] = 0;
          }
        }
      }
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  fs.writeFileSync(outPath, png);
}

module.exports = { makeSyntheticPng };
