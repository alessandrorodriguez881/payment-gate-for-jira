// The browser page (web/): the few Buffer calls the app's code makes, without Node. Buffer.from(text, 'utf8'),
// Buffer.from(text, 'base64') and Buffer.from(bytes); toString('utf8' | 'base64' | 'latin1' | 'hex').
// test/web.test.ts checks every one against Node's Buffer.

export interface Bytes extends Uint8Array { toString(encoding?: string): string }

const chars = (u: Uint8Array): string => {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return s;
};

function text(u: Uint8Array, encoding = 'utf8'): string {
  switch (encoding) {
    case 'utf8': case 'utf-8': return new TextDecoder().decode(u);
    case 'base64': return btoa(chars(u));
    case 'latin1': case 'binary': return chars(u);
    case 'hex': return Array.from(u, (b) => b.toString(16).padStart(2, '0')).join('');
    default: throw new Error(`Buffer encoding "${encoding}" is not in the browser page`);
  }
}

/** A Uint8Array whose toString takes an encoding, as Node's Buffer does. */
export function bytes(u: Uint8Array): Bytes {
  Object.defineProperty(u, 'toString', { value: (encoding?: string) => text(u, encoding), enumerable: false });
  return u as Bytes;
}

/** Like Node: characters outside base64 are skipped, URL-safe letters count, and so does missing padding. */
function fromBase64(s: string): Uint8Array {
  let clean = s.replace(/-/g, '+').replace(/_/g, '/').replace(/=.*$/s, '').replace(/[^A-Za-z0-9+/]/g, '');
  if (clean.length % 4 === 1) clean = clean.slice(0, -1);
  const bin = atob(clean + '='.repeat((4 - (clean.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export const Buffer = {
  from(value: string | ArrayLike<number>, encoding = 'utf8'): Bytes {
    if (typeof value !== 'string') return bytes(Uint8Array.from(value));
    switch (encoding) {
      case 'utf8': case 'utf-8': return bytes(new TextEncoder().encode(value));
      case 'base64': return bytes(fromBase64(value));
      case 'latin1': case 'binary': return bytes(Uint8Array.from(value, (c) => c.charCodeAt(0) & 0xff));
      default: throw new Error(`Buffer encoding "${encoding}" is not in the browser page`);
    }
  },
};
