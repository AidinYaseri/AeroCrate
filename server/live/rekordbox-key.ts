/**
 * Rekordbox 6/7 encrypts master.db with SQLCipher 4. Every installation uses the same passphrase,
 * which the community found and publishes in pyrekordbox (MIT License, (c) 2022-2025 Dylan Jones,
 * https://github.com/dylanljones/pyrekordbox). It is stored the same way pyrekordbox stores it:
 * base85, XOR with a short key, zlib. Aero Crate only uses it to READ your own library.
 */
import { inflateSync } from 'node:zlib';

const BLOB = "PN_Pq^*N>(JYe*u^8;Yg76HuZ<mR13S?=>)b9;DpoTXV(6ItkU`}8*m6tx_I{Solh_N#dfe{v=";
const BLOB_KEY = "657f48f84c437cc1";
const B85 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz!#$%&()*+-;<=>?@^_`{|}~';

/** Python's base64.b85decode. */
export function b85decode(s: string): Buffer {
  const pad = (5 - (s.length % 5)) % 5;
  const text = s + '~'.repeat(pad);
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 5) {
    let v = 0;
    for (let j = 0; j < 5; j++) {
      const d = B85.indexOf(text[i + j]);
      if (d < 0) throw new Error('bad base85');
      v = v * 85 + d;
    }
    out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
  }
  return Buffer.from(out.slice(0, out.length - pad));
}

let cached = '';
/** The SQLCipher passphrase for Rekordbox 6/7 master.db (or AERO_RB_KEY if set). */
export function rekordboxKey(): string {
  const custom = process.env.AERO_RB_KEY?.trim();
  if (custom && /^[0-9a-f]{64}$/i.test(custom)) return custom;
  if (!cached) {
    const k = Buffer.from(BLOB_KEY);
    const data = b85decode(BLOB).map((b, i) => b ^ k[i % k.length]);
    cached = inflateSync(data).toString('utf8');
  }
  return cached;
}
