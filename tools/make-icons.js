'use strict';
// Renders Tandem's icons (two interlocking rings) to PNG with no dependencies.
const fs = require('fs'), zlib = require('zlib'), path = require('path');
function png(w, h, rgba) {
  const crcT = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length, 0); b.write(t, 4); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sdRound = (x, y, h, r) => { const qx = Math.abs(x) - h + r, qy = Math.abs(y) - h + r; return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
const ring = (x, y, cx, R, t) => Math.abs(Math.hypot(x - cx, y) - R) - t / 2;

// mode 'app': gradient squircle + white rings. mode 'tray': black rings on transparent.
function render(N, mode) {
  const buf = Buffer.alloc(N * N * 4), SS = 3;
  for (let py = 0; py < N; py++) for (let px = 0; px < N; px++) {
    let r = 0, g = 0, b = 0, a = 0;
    for (let sy = 0; sy < SS; sy++) for (let sx = 0; sx < SS; sx++) {
      const x = ((px + (sx + .5) / SS) / N) * 2 - 1, y = ((py + (sy + .5) / SS) / N) * 2 - 1;
      let col = [0, 0, 0], al = 0;
      if (mode === 'app') {
        const d = sdRound(x, y, 0.82, 0.37);
        if (d < 0) {
          const t = (x + y + 2) / 4;
          col = [60 + 90 * t, 120 - 50 * t, 255 - 20 * t]; al = 1;
          col = [Math.round(79 + (150 - 79) * t), Math.round(140 + (80 - 140) * t), 255];
          const dl = ring(x, y, -0.2, 0.36, 0.17), dr = ring(x, y, 0.2, 0.36, 0.17);
          // right ring passes over left at top, under at bottom (interlock)
          const inL = dl < 0, inR = dr < 0;
          if (inL || inR) { const over = inL && inR ? (y < 0 ? 'R' : 'L') : (inL ? 'L' : 'R'); col = over === 'L' ? [255, 255, 255] : [235, 242, 255]; }
        }
      } else {
        const dl = ring(x, y, -0.34, 0.5, 0.26), dr = ring(x, y, 0.34, 0.5, 0.26);
        if (Math.min(dl, dr) < 0) al = 1;
      }
      r += col[0] * al; g += col[1] * al; b += col[2] * al; a += al;
    }
    const i = (py * N + px) * 4, n = SS * SS;
    buf[i] = a ? r / a : 0; buf[i + 1] = a ? g / a : 0; buf[i + 2] = a ? b / a : 0; buf[i + 3] = Math.round(255 * a / n);
  }
  return png(N, N, buf);
}
const out = path.join(__dirname, '..', 'build');
const iconset = path.join(out, 'icon.iconset'); fs.mkdirSync(iconset, { recursive: true });
for (const s of [16, 32, 128, 256, 512]) {
  fs.writeFileSync(path.join(iconset, `icon_${s}x${s}.png`), render(s, 'app'));
  fs.writeFileSync(path.join(iconset, `icon_${s}x${s}@2x.png`), render(s * 2, 'app'));
}
fs.writeFileSync(path.join(out, 'icon.png'), render(1024, 'app'));
fs.writeFileSync(path.join(out, 'trayTemplate.png'), render(18, 'tray'));
fs.writeFileSync(path.join(out, 'trayTemplate@2x.png'), render(36, 'tray'));
console.log('icons written');
