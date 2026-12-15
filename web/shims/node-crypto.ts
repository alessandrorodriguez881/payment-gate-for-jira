// The browser page (web/): the node:crypto calls the app's code makes, without Node. SHA-256 and SHA-512
// (FIPS 180-4) and Ed25519 (RFC 8032), written for this page with BigInt, plus the PEM keys Node writes.
// The app in Jira keeps using Node's own crypto; test/web.test.ts checks that this one gives the same
// hashes, the same keys and byte-for-byte the same signatures (Ed25519 is deterministic), and that each
// side verifies the other's signatures and refuses changed ones.
import { Buffer, bytes, type Bytes } from './buffer';

// ---- SHA-2. The constants are the fractional parts of square and cube roots of the first primes. ----
function primes(count: number): number[] {
  const out: number[] = [];
  for (let n = 2; out.length < count; n++) if (out.every((p) => n % p !== 0)) out.push(n);
  return out;
}
/** floor(x^(1/k)) for a BigInt, by Newton's method from above. */
function iroot(x: bigint, k: bigint): bigint {
  if (x < 2n) return x;
  let r = 1n << (BigInt(x.toString(2).length) / k + 1n);
  for (;;) {
    const next = ((k - 1n) * r + x / r ** (k - 1n)) / k;
    if (next >= r) return r;
    r = next;
  }
}
const frac = (p: number, root: bigint, bits: bigint) => iroot(BigInt(p) << (bits * root), root) & ((1n << bits) - 1n);

const P64 = primes(80);
const K256 = Uint32Array.from(P64.slice(0, 64), (p) => Number(frac(p, 3n, 32n)));
const H256 = Uint32Array.from(P64.slice(0, 8), (p) => Number(frac(p, 2n, 32n)));
const K512 = P64.map((p) => frac(p, 3n, 64n));
const H512 = P64.slice(0, 8).map((p) => frac(p, 2n, 64n));

const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

function padded(data: Uint8Array, block: number, lengthBytes: number): Uint8Array {
  const total = Math.ceil((data.length + 1 + lengthBytes) / block) * block;
  const m = new Uint8Array(total);
  m.set(data);
  m[data.length] = 0x80;
  let bits = BigInt(data.length) * 8n;
  for (let i = total - 1; bits > 0n; i--, bits >>= 8n) m[i] = Number(bits & 0xffn);
  return m;
}

export function sha256(data: Uint8Array): Uint8Array {
  const H = H256.slice();
  const m = padded(data, 64, 8);
  const view = new DataView(m.buffer);
  const W = new Uint32Array(64);
  for (let off = 0; off < m.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + 4 * i);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = W[i - 16] + s0 + W[i - 7] + s1;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) | 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
      h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] += v; });
  }
  const out = new Uint8Array(32);
  const ov = new DataView(out.buffer);
  H.forEach((v, i) => ov.setUint32(4 * i, v));
  return out;
}

const M64 = (1n << 64n) - 1n;
const rotr64 = (x: bigint, n: bigint) => ((x >> n) | (x << (64n - n))) & M64;

export function sha512(data: Uint8Array): Uint8Array {
  const H = H512.slice();
  const m = padded(data, 128, 16);
  const W: bigint[] = new Array(80);
  for (let off = 0; off < m.length; off += 128) {
    for (let i = 0; i < 16; i++) {
      let w = 0n;
      for (let j = 0; j < 8; j++) w = (w << 8n) | BigInt(m[off + 8 * i + j]);
      W[i] = w;
    }
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(W[i - 15], 1n) ^ rotr64(W[i - 15], 8n) ^ (W[i - 15] >> 7n);
      const s1 = rotr64(W[i - 2], 19n) ^ rotr64(W[i - 2], 61n) ^ (W[i - 2] >> 6n);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) & M64;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 80; i++) {
      const t1 = (h + (rotr64(e, 14n) ^ rotr64(e, 18n) ^ rotr64(e, 41n)) + ((e & f) ^ (~e & M64 & g)) + K512[i] + W[i]) & M64;
      const t2 = ((rotr64(a, 28n) ^ rotr64(a, 34n) ^ rotr64(a, 39n)) + ((a & b) ^ (a & c) ^ (b & c))) & M64;
      h = g; g = f; f = e; e = (d + t1) & M64; d = c; c = b; b = a; a = (t1 + t2) & M64;
    }
    [a, b, c, d, e, f, g, h].forEach((v, i) => { H[i] = (H[i] + v) & M64; });
  }
  const out = new Uint8Array(64);
  H.forEach((v, i) => { for (let j = 0; j < 8; j++) out[8 * i + j] = Number((v >> BigInt(56 - 8 * j)) & 0xffn); });
  return out;
}

// ---- Ed25519 (RFC 8032, section 5.1), on extended coordinates. ----
const P = 2n ** 255n - 19n;
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const mod = (a: bigint, m = P) => { const r = a % m; return r >= 0n ? r : r + m; };
function pow(b: bigint, e: bigint, m = P): bigint {
  let r = 1n;
  for (b = mod(b, m); e > 0n; e >>= 1n, b = (b * b) % m) if (e & 1n) r = (r * b) % m;
  return r;
}
const inv = (a: bigint) => pow(a, P - 2n);
const D = mod(-121665n * inv(121666n));
const SQRT_M1 = pow(2n, (P - 1n) / 4n);

type Point = { X: bigint; Y: bigint; Z: bigint; T: bigint };
const ZERO: Point = { X: 0n, Y: 1n, Z: 1n, T: 0n };

function add(p: Point, q: Point): Point {
  const A = mod((p.Y - p.X) * (q.Y - q.X));
  const B = mod((p.Y + p.X) * (q.Y + q.X));
  const C = mod(2n * D * p.T * q.T);
  const Dd = mod(2n * p.Z * q.Z);
  const E = B - A, F = Dd - C, G = Dd + C, H = B + A;
  return { X: mod(E * F), Y: mod(G * H), Z: mod(F * G), T: mod(E * H) };
}
function times(p: Point, n: bigint): Point {
  let q = ZERO;
  for (let r = p; n > 0n; n >>= 1n, r = add(r, r)) if (n & 1n) q = add(q, r);
  return q;
}
/** x from y and the sign bit; undefined when y is not on the curve. */
function recoverX(y: bigint, sign: number): bigint | undefined {
  if (y >= P) return undefined;
  const x2 = mod((y * y - 1n) * inv(D * y * y + 1n));
  if (x2 === 0n) return sign ? undefined : 0n;
  let x = pow(x2, (P + 3n) / 8n);
  if (mod(x * x - x2) !== 0n) x = mod(x * SQRT_M1);
  if (mod(x * x - x2) !== 0n) return undefined;
  if (Number(x & 1n) !== sign) x = P - x;
  return x;
}
const By = mod(4n * inv(5n));
const BASE: Point = (() => { const x = recoverX(By, 0)!; return { X: x, Y: By, Z: 1n, T: mod(x * By) }; })();

const le = (b: Uint8Array) => b.reduceRight((n, v) => (n << 8n) | BigInt(v), 0n);
const le32 = (n: bigint) => Uint8Array.from({ length: 32 }, (_, i) => Number((n >> BigInt(8 * i)) & 0xffn));
function encode(p: Point): Uint8Array {
  const zi = inv(p.Z);
  const x = mod(p.X * zi), y = mod(p.Y * zi);
  const out = le32(y);
  out[31] |= Number(x & 1n) << 7;
  return out;
}
function decode(b: Uint8Array): Point | undefined {
  if (b.length !== 32) return undefined;
  const y = le(b) & ((1n << 255n) - 1n);
  const x = recoverX(y, b[31] >> 7);
  return x === undefined ? undefined : { X: x, Y: y, Z: 1n, T: mod(x * y) };
}
const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
function expand(seed: Uint8Array) {
  const h = sha512(seed);
  const a = h.slice(0, 32);
  a[0] &= 248; a[31] &= 127; a[31] |= 64;
  return { a: le(a), prefix: h.slice(32) };
}
export const ed25519PublicKey = (seed: Uint8Array) => encode(times(BASE, expand(seed).a));

export function ed25519Sign(seed: Uint8Array, message: Uint8Array): Uint8Array {
  const { a, prefix } = expand(seed);
  const pub = encode(times(BASE, a));
  const r = mod(le(sha512(concat([prefix, message]))), L);
  const R = encode(times(BASE, r));
  const k = mod(le(sha512(concat([R, pub, message]))), L);
  return concat([R, le32(mod(r + k * a, L))]);
}

export function ed25519Verify(pub: Uint8Array, message: Uint8Array, signature: Uint8Array): boolean {
  if (signature.length !== 64) return false;
  const A = decode(pub), R = decode(signature.slice(0, 32));
  const S = le(signature.slice(32));
  if (!A || !R || S >= L) return false;
  const k = mod(le(sha512(concat([signature.slice(0, 32), pub, message]))), L);
  const left = encode(times(BASE, S));
  const right = encode(add(R, times(A, k)));
  return left.every((v, i) => v === right[i]);
}

// ---- What release.ts and site.ts call, with Node's names and Node's PEM formats. ----
const PKCS8 = Uint8Array.from([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);
const SPKI = Uint8Array.from([0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00]);
const pem = (label: string, der: Uint8Array) =>
  `-----BEGIN ${label}-----\n${Buffer.from(der).toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END ${label}-----\n`;
function der(text: string, label: string, prefix: Uint8Array): Uint8Array | undefined {
  const m = text.match(new RegExp(`-----BEGIN ${label}-----([^-]*)-----END ${label}-----`));
  const body = m ? Buffer.from(m[1], 'base64') : undefined;
  return body && body.length === prefix.length + 32 && prefix.every((v, i) => body[i] === v) ? body.slice(prefix.length) : undefined;
}

class KeyObject {
  readonly type: 'private' | 'public';
  readonly raw: Uint8Array;
  constructor(type: 'private' | 'public', raw: Uint8Array) { this.type = type; this.raw = raw; }
  export(o: { type: string; format: string }): Bytes | string {
    const [prefix, label] = this.type === 'public' ? [SPKI, 'PUBLIC KEY'] : [PKCS8, 'PRIVATE KEY'];
    if ((this.type === 'public' && o.type !== 'spki') || (this.type === 'private' && o.type !== 'pkcs8')) throw new Error('Key export not in the browser page');
    const body = concat([prefix, this.raw]);
    return o.format === 'der' ? bytes(body) : pem(label, body);
  }
}

export function createPrivateKey(text: string): KeyObject {
  const seed = der(text, 'PRIVATE KEY', PKCS8);
  if (!seed) throw new Error('Not an Ed25519 private key');
  return new KeyObject('private', seed);
}
export function createPublicKey(text: string): KeyObject {
  const seed = der(text, 'PRIVATE KEY', PKCS8);
  const pub = seed ? ed25519PublicKey(seed) : der(text, 'PUBLIC KEY', SPKI);
  if (!pub) throw new Error('Not an Ed25519 public key');
  return new KeyObject('public', pub);
}

const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export function generateKeyPairSync(type: string, _options?: unknown): { privateKey: string; publicKey: string } {
  if (type !== 'ed25519') throw new Error(`Key type "${type}" is not in the browser page`);
  const seed = random(32);
  return { privateKey: pem('PRIVATE KEY', concat([PKCS8, seed])), publicKey: pem('PUBLIC KEY', concat([SPKI, ed25519PublicKey(seed)])) };
}
export function sign(_algorithm: null, data: Uint8Array, key: KeyObject): Bytes {
  if (key.type !== 'private') throw new Error('Signing needs the private key');
  return bytes(ed25519Sign(key.raw, data));
}
export function verify(_algorithm: null, data: Uint8Array, key: KeyObject, signature: Uint8Array): boolean {
  return ed25519Verify(key.type === 'public' ? key.raw : ed25519PublicKey(key.raw), data, signature);
}

class Hash {
  private parts: Uint8Array[] = [];
  private readonly algorithm: string;
  constructor(algorithm: string) {
    if (algorithm !== 'sha256' && algorithm !== 'sha512') throw new Error(`Hash "${algorithm}" is not in the browser page`);
    this.algorithm = algorithm;
  }
  update(data: string | Uint8Array, encoding = 'utf8'): this {
    this.parts.push(typeof data === 'string' ? Buffer.from(data, encoding) : data);
    return this;
  }
  digest(encoding?: string): Bytes | string {
    const all = concat(this.parts);
    const out = bytes(this.algorithm === 'sha256' ? sha256(all) : sha512(all));
    return encoding ? out.toString(encoding) : out;
  }
}
export const createHash = (algorithm: string) => new Hash(algorithm);

export function randomUUID(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = random(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Buffer.from(b).toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
