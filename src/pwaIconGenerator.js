const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

// Precomputed CRC32 table for valid PNG chunks
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function pointToSegmentDist(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / lenSq;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function generateIconPng(size) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  const radius = size * 0.22;
  const stroke = Math.max(2, size * 0.042);

  // Envelope box coordinates
  const ex1 = size * 0.22;
  const ex2 = size * 0.78;
  const ey1 = size * 0.28;
  const ey2 = size * 0.68;
  const emx = size * 0.5;
  const emy = size * 0.51;

  // Check badge circle
  const bx = size * 0.72;
  const by = size * 0.70;
  const br = size * 0.145;

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // Filter type 0

    for (let x = 0; x < size; x += 1) {
      const idx = rowStart + 1 + x * 4;

      // Rounded-square alpha mask
      const cx = Math.max(radius, Math.min(size - radius, x + 0.5));
      const cy = Math.max(radius, Math.min(size - radius, y + 0.5));
      const cornerDist = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (cornerDist > radius) {
        raw[idx] = 0;
        raw[idx + 1] = 0;
        raw[idx + 2] = 0;
        raw[idx + 3] = 0;
        continue;
      }

      // Indigo (#4f46e5) -> Teal (#0ea5e9 / #10b981) gradient background
      const t = (x + y) / (2 * size);
      let r = Math.round(79 + (16 - 79) * t);
      let g = Math.round(70 + (185 - 70) * t);
      let b = Math.round(229 + (129 - 229) * t);

      // Envelope border & flap
      const inBoxX = x >= ex1 && x <= ex2;
      const inBoxY = y >= ey1 && y <= ey2;
      const onEnvBorder =
        (inBoxX && (Math.abs(y - ey1) <= stroke * 0.55 || Math.abs(y - ey2) <= stroke * 0.55)) ||
        (inBoxY && (Math.abs(x - ex1) <= stroke * 0.55 || Math.abs(x - ex2) <= stroke * 0.55));
      const flapDist = Math.min(
        pointToSegmentDist(x, y, ex1 + stroke * 0.3, ey1 + stroke * 0.3, emx, emy),
        pointToSegmentDist(x, y, ex2 - stroke * 0.3, ey1 + stroke * 0.3, emx, emy)
      );

      if (onEnvBorder || flapDist <= stroke * 0.55) {
        r = 255;
        g = 255;
        b = 255;
      }

      // Green status badge + checkmark
      const badgeDist = Math.hypot(x - bx, y - by);
      if (badgeDist <= br) {
        if (badgeDist >= br - stroke * 0.5) {
          r = 255;
          g = 255;
          b = 255;
        } else {
          r = 34;
          g = 197;
          b = 94;
          const ck1 = pointToSegmentDist(x, y, bx - br * 0.42, by, bx - br * 0.1, by + br * 0.32);
          const ck2 = pointToSegmentDist(x, y, bx - br * 0.1, by + br * 0.32, bx + br * 0.46, by - br * 0.32);
          if (Math.min(ck1, ck2) <= stroke * 0.5) {
            r = 255;
            g = 255;
            b = 255;
          }
        }
      }

      raw[idx] = r;
      raw[idx + 1] = g;
      raw[idx + 2] = b;
      raw[idx + 3] = 255;
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0))
  ]);
}

function ensurePwaIcons(publicDir) {
  const iconsDir = path.join(publicDir, 'icons');
  fs.mkdirSync(iconsDir, { recursive: true });

  for (const size of [192, 512]) {
    const outFile = path.join(iconsDir, `icon-${size}.png`);
    if (!fs.existsSync(outFile)) {
      fs.writeFileSync(outFile, generateIconPng(size));
    }
  }
}

module.exports = { ensurePwaIcons };
