// 生成应用图标与托盘图标（纯 Node 手写 PNG 编码，无外部依赖）
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// 圆角矩形覆盖率（SDF + 平滑过渡，实现抗锯齿）
function roundRectCov(px, py, x, y, w, h, r) {
  const cx = x + w / 2;
  const cy = y + h / 2;
  const dx = Math.abs(px - cx) - (w / 2 - r);
  const dy = Math.abs(py - cy) - (h / 2 - r);
  const outX = Math.max(dx, 0);
  const outY = Math.max(dy, 0);
  const dist = Math.sqrt(outX * outX + outY * outY) + Math.min(Math.max(dx, dy), 0) - r;
  return Math.min(Math.max(0.5 - dist, 0), 1);
}

function drawIcon(size) {
  const S = size / 256;
  const buf = Buffer.alloc(size * size * 4);
  const paint = (x, y, w, h, r, col, alpha) => {
    const ccx = x + w / 2, ccy = y + h / 2;
    const rr = Math.max(0, r);
    const x0 = Math.max(0, Math.floor((ccx - w / 2 - rr - 2) * S));
    const x1 = Math.min(size - 1, Math.ceil((ccx + w / 2 + rr + 2) * S));
    const y0 = Math.max(0, Math.floor((ccy - h / 2 - rr - 2) * S));
    const y1 = Math.min(size - 1, Math.ceil((ccy + h / 2 + rr + 2) * S));
    for (let py = y0; py <= y1; py++) {
      for (let pxi = x0; pxi <= x1; pxi++) {
        const ux = (pxi + 0.5) / S, uy = (py + 0.5) / S;
        const c = roundRectCov(ux, uy, x, y, w, h, rr);
        if (c <= 0.001) continue;
        const a = c * alpha;
        const i = (py * size + pxi) * 4;
        const sa = buf[i + 3] / 255;
        const na = a + sa * (1 - a);
        for (let k = 0; k < 3; k++) {
          const dst = buf[i + k];
          const src = col[k];
          buf[i + k] = na > 0 ? Math.round((src * a + dst * sa * (1 - a)) / na) : 0;
        }
        buf[i + 3] = Math.round(na * 255);
      }
    }
  };

  // 主体：紫蓝渐变圆角方块
  const bgFrom = [124, 108, 255];
  const bgTo = [86, 168, 255];
  const pad = 8, radius = 56;
  for (let py = 0; py < size; py++) {
    for (let pxi = 0; pxi < size; pxi++) {
      const ux = (pxi + 0.5) / S, uy = (py + 0.5) / S;
      const c = roundRectCov(ux, uy, pad, pad, 256 - pad * 2, 256 - pad * 2, radius);
      if (c <= 0.001) continue;
      const t = Math.min(1, Math.max(0, ((ux - pad) / (256 - pad * 2) * 0.55 + (uy - pad) / (256 - pad * 2) * 0.45)));
      const i = (py * size + pxi) * 4;
      for (let k = 0; k < 3; k++) buf[i + k] = Math.round(bgFrom[k] + (bgTo[k] - bgFrom[k]) * t);
      buf[i + 3] = Math.round(c * 255);
    }
  }

  // 内部：三块“白板块”
  const W = [255, 255, 255];
  paint(58, 62, 58, 132, 14, W, 0.92);   // 左长块
  paint(128, 62, 70, 58, 14, W, 0.72);   // 右上方块
  paint(128, 132, 70, 62, 14, W, 0.5);   // 右下方块

  return encodePNG(size, size, buf);
}

const outDir = path.join(__dirname, '..', 'assets');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), drawIcon(256));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512));
fs.writeFileSync(path.join(outDir, 'tray.png'), drawIcon(32));
fs.writeFileSync(path.join(outDir, 'tray@2x.png'), drawIcon(64));
console.log('icons generated');
