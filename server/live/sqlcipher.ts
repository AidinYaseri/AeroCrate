/**
 * Read-only SQLCipher 4 reader in plain Node (no native module): decrypts a copy of an encrypted
 * SQLite file, plus any committed pages still in its write-ahead log, into an ordinary SQLite
 * image that node:sqlite can open. The original files are only ever read.
 *
 * SQLCipher 4 defaults (what Rekordbox uses): 4096-byte pages, AES-256-CBC, PBKDF2-HMAC-SHA512
 * with 256,000 iterations, HMAC-SHA512 per page. Each page ends with 80 reserved bytes:
 * a 16-byte IV, then a 64-byte HMAC. Page 1 starts with the 16-byte KDF salt instead of
 * "SQLite format 3".
 */
import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync } from 'node:crypto';

export const PAGE_SIZE = 4096;
const RESERVE = 80;
const IV_LEN = 16;
const HMAC_LEN = 64;
const KDF_ITER = 256_000;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

export interface CipherKeys {
  salt: Buffer;
  key: Buffer;
  hmacKey: Buffer;
}

const keyCache = new Map<string, CipherKeys>();

/** Derive the page and HMAC keys for a passphrase and file salt (cached: PBKDF2 is slow on purpose). */
export function deriveKeys(passphrase: string, salt: Buffer): CipherKeys {
  const id = `${passphrase}|${salt.toString('hex')}`;
  const hit = keyCache.get(id);
  if (hit) return hit;
  const key = pbkdf2Sync(passphrase, salt, KDF_ITER, 32, 'sha512');
  const hmacKey = pbkdf2Sync(key, Buffer.from(salt.map((b) => b ^ 0x3a)), 2, 32, 'sha512');
  const out = { salt: Buffer.from(salt), key, hmacKey };
  keyCache.set(id, out);
  return out;
}

function pageHmac(keys: CipherKeys, data: Buffer, pgno: number): Buffer {
  const n = Buffer.alloc(4);
  n.writeUInt32LE(pgno);
  return createHmac('sha512', keys.hmacKey).update(data).update(n).digest();
}

/** Decrypt one page. Throws when its HMAC doesn't match (wrong key, or a page caught mid-write). */
export function decryptPage(page: Buffer, pgno: number, keys: CipherKeys): Buffer {
  if (page.length !== PAGE_SIZE) throw new Error(`Unexpected page size ${page.length}`);
  const off = pgno === 1 ? 16 : 0;
  const end = PAGE_SIZE - RESERVE;
  const iv = page.subarray(end, end + IV_LEN);
  const mac = page.subarray(PAGE_SIZE - HMAC_LEN);
  if (!pageHmac(keys, page.subarray(off, PAGE_SIZE - HMAC_LEN), pgno).equals(mac)) throw new CipherError(`Page ${pgno} failed its integrity check`);
  const d = createDecipheriv('aes-256-cbc', keys.key, iv).setAutoPadding(false);
  const plain = Buffer.concat([d.update(page.subarray(off, end)), d.final()]);
  const out = Buffer.alloc(PAGE_SIZE);
  plain.copy(out, off);
  if (pgno === 1) SQLITE_HEADER.copy(out, 0);
  return out;
}

/** The inverse of decryptPage (used by the tests to build encrypted fixtures). */
export function encryptPage(plain: Buffer, pgno: number, keys: CipherKeys, iv: Buffer): Buffer {
  const off = pgno === 1 ? 16 : 0;
  const end = PAGE_SIZE - RESERVE;
  const c = createCipheriv('aes-256-cbc', keys.key, iv).setAutoPadding(false);
  const enc = Buffer.concat([c.update(plain.subarray(off, end)), c.final()]);
  const out = Buffer.alloc(PAGE_SIZE);
  if (pgno === 1) keys.salt.copy(out, 0);
  enc.copy(out, off);
  iv.copy(out, end);
  pageHmac(keys, out.subarray(off, PAGE_SIZE - HMAC_LEN), pgno).copy(out, PAGE_SIZE - HMAC_LEN);
  return out;
}

export class CipherError extends Error {}

/** SQLite's WAL checksum (two running 32-bit sums over 32-bit words). */
export function walChecksum(data: Buffer, s0: number, s1: number, bigEndian: boolean): [number, number] {
  for (let i = 0; i + 8 <= data.length; i += 8) {
    const a = bigEndian ? data.readUInt32BE(i) : data.readUInt32LE(i);
    const b = bigEndian ? data.readUInt32BE(i + 4) : data.readUInt32LE(i + 4);
    s0 = (s0 + a + s1) >>> 0;
    s1 = (s1 + b + s0) >>> 0;
  }
  return [s0, s1];
}

/**
 * The pages of the last committed transactions in a WAL file, newest copy of each page wins.
 * Frames after the last commit, or from an older WAL generation (salt/checksum mismatch), are ignored.
 */
export function walPages(wal: Buffer | null): { pages: Map<number, Buffer>; dbPages: number } {
  const pages = new Map<number, Buffer>();
  if (!wal || wal.length < 32) return { pages, dbPages: 0 };
  const magic = wal.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return { pages, dbPages: 0 };
  const bigEndian = magic === 0x377f0683;
  const pageSize = wal.readUInt32BE(8);
  if (pageSize !== PAGE_SIZE) return { pages, dbPages: 0 };
  const salt1 = wal.readUInt32BE(16);
  const salt2 = wal.readUInt32BE(20);
  let [s0, s1] = walChecksum(wal.subarray(0, 24), 0, 0, bigEndian);
  if (s0 !== wal.readUInt32BE(24) || s1 !== wal.readUInt32BE(28)) return { pages, dbPages: 0 };
  let pending = new Map<number, Buffer>();
  let dbPages = 0;
  for (let off = 32; off + 24 + PAGE_SIZE <= wal.length; off += 24 + PAGE_SIZE) {
    const pgno = wal.readUInt32BE(off);
    const commit = wal.readUInt32BE(off + 4);
    if (wal.readUInt32BE(off + 8) !== salt1 || wal.readUInt32BE(off + 12) !== salt2) break;
    [s0, s1] = walChecksum(wal.subarray(off, off + 8), s0, s1, bigEndian);
    [s0, s1] = walChecksum(wal.subarray(off + 24, off + 24 + PAGE_SIZE), s0, s1, bigEndian);
    if (s0 !== wal.readUInt32BE(off + 16) || s1 !== wal.readUInt32BE(off + 20)) break;
    pending.set(pgno, wal.subarray(off + 24, off + 24 + PAGE_SIZE));
    if (commit) {
      for (const [p, data] of pending) pages.set(p, data);
      pending = new Map();
      dbPages = commit;
    }
  }
  return { pages, dbPages };
}

/**
 * Decrypt an SQLCipher 4 database (and its WAL, if any) into a plain SQLite image.
 * The image uses the rollback journal (no WAL), so it can be opened read-only from a temp file.
 */
export function decryptDatabase(main: Buffer, wal: Buffer | null, passphrase: string): Buffer {
  if (main.length < PAGE_SIZE || main.length % PAGE_SIZE) throw new CipherError('The database file is incomplete (it may be mid-write).');
  if (main.subarray(0, 16).equals(SQLITE_HEADER)) throw new CipherError('This database isn’t encrypted.');
  const keys = deriveKeys(passphrase, main.subarray(0, 16));
  const { pages: walMap, dbPages } = walPages(wal);
  const count = dbPages || main.length / PAGE_SIZE;
  const out = Buffer.alloc(count * PAGE_SIZE);
  for (let p = 1; p <= count; p++) {
    const src = walMap.get(p) ?? (p * PAGE_SIZE <= main.length ? main.subarray((p - 1) * PAGE_SIZE, p * PAGE_SIZE) : null);
    if (!src) continue; // a page the WAL says exists but hasn't been written yet: leave it zeroed
    try {
      decryptPage(src, p, keys).copy(out, (p - 1) * PAGE_SIZE);
    } catch (e) {
      if (p === 1) throw new CipherError('Couldn’t unlock the database (the key didn’t match).');
      throw e;
    }
  }
  // Header bytes 18/19: 1 = rollback journal, so SQLite doesn't look for a -wal next to the copy
  out[18] = 1;
  out[19] = 1;
  return out;
}
