// Draws the Aero Crate app icon (a glossy green glass orb on black) as a 256x256 PNG.
// No image libraries: pixels are computed directly and written with zlib.
import { mkdirSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

const S = 256;
const px = Buffer.alloc(S * S * 4);
const clamp = (v) => Math.max(0, Math.min(255, Math.round(v)));
const mix = (a, b, t) => a + (b - a) * t;
const smooth = (e0, e1, x) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    // rounded-square black tile with a soft green glow
    const cx = x - S / 2 + 0.5;
    const cy = y - S / 2 + 0.5;
    const r = 52;
    const qx = Math.max(Math.abs(cx) - (S / 2 - r - 4), 0);
    const qy = Math.max(Math.abs(cy) - (S / 2 - r - 4), 0);
    const tileD = Math.hypot(qx, qy) - r;
    const tileA = 1 - smooth(-1, 1, tileD);
    let R = 6, G = 10, B = 9;
    const glow = Math.exp(-((cx * cx + (cy - 20) * (cy - 20)) / (2 * 70 * 70)));
    G += 70 * glow;
    R += 10 * glow;
    B += 30 * glow;

    // the orb
    const d = Math.hypot(cx, cy);
    const orbR = 92;
    const orbA = 1 - smooth(orbR - 1.2, orbR + 1.2, d);
    if (orbA > 0) {
      const nx = cx / orbR;
      const ny = cy / orbR;
      // body: bright lime at top-left to deep emerald at the rim
      const lx = nx + 0.35;
      const ly = ny + 0.45;
      const t = Math.min(1, Math.hypot(lx, ly) / 1.6);
      let oR = mix(190, 6, t), oG = mix(255, 110, t), oB = mix(205, 40, t);
      // rim light (reflected green) at the bottom
      const rim = smooth(0.75, 1, d / orbR) * smooth(0.1, 0.9, ny);
      oR = mix(oR, 120, rim * 0.6);
      oG = mix(oG, 255, rim * 0.7);
      oB = mix(oB, 170, rim * 0.6);
      // specular highlight: an ellipse on the top half
      const hx = (cx + 4) / 62;
      const hy = (cy + 46) / 34;
      const h = 1 - smooth(0.6, 1, Math.hypot(hx, hy));
      const hFade = smooth(-0.2, 0.9, -(cy + 18) / 50);
      oR = mix(oR, 255, h * 0.85 * hFade);
      oG = mix(oG, 255, h * 0.85 * hFade);
      oB = mix(oB, 255, h * 0.85 * hFade);
      // play-forward chevron in the middle (dark)
      const ax = cx - 6;
      const ay = cy + 6;
      const arrow = Math.abs(ay) < 34 && ax > -22 && ax < 26 && Math.abs(ay) * 0.9 + ax * 0.75 < 22 && Math.abs(ay) * 0.9 + ax * 0.75 > 2;
      if (arrow) {
        oR = mix(oR, 3, 0.85);
        oG = mix(oG, 30, 0.85);
        oB = mix(oB, 12, 0.85);
      }
      R = mix(R, oR, orbA);
      G = mix(G, oG, orbA);
      B = mix(B, oB, orbA);
    }
    // thin silver rim around the orb
    const ring = Math.exp(-((d - orbR - 2) ** 2) / 3) * 0.55;
    R = mix(R, 210, ring);
    G = mix(G, 230, ring);
    B = mix(B, 220, ring);

    px[i] = clamp(R);
    px[i + 1] = clamp(G);
    px[i + 2] = clamp(B);
    px[i + 3] = clamp(255 * tileA);
  }
}

// PNG encoding
const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
};
const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(S, 0);
ihdr.writeUInt32BE(S, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
const raw = Buffer.alloc((S * 4 + 1) * S);
for (let y = 0; y < S; y++) {
  raw[y * (S * 4 + 1)] = 0;
  px.copy(raw, y * (S * 4 + 1) + 1, y * S * 4, (y + 1) * S * 4);
}
const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
mkdirSync('build', { recursive: true });
writeFileSync('build/icon.png', png);
console.log(`Wrote build/icon.png (${png.length} bytes)`);
