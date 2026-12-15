// The browser page (web/): domainToUnicode, the one node:url call the app's code makes (src/core/domain.ts,
// to see look-alike domains written in punycode). The browser's own URL parser does the IDNA mapping and
// gives the ASCII form, as Node's does; each "xn--" label is then decoded (RFC 3492). An invalid domain
// gives "", as in Node. test/web.test.ts compares it with Node's on every sender domain of the tests and the bench.

const BASE = 36, T_MIN = 1, T_MAX = 26, SKEW = 38, DAMP = 700;

function adapt(delta: number, points: number, first: boolean): number {
  let k = 0;
  delta = first ? Math.floor(delta / DAMP) : delta >> 1;
  delta += Math.floor(delta / points);
  for (; delta > ((BASE - T_MIN) * T_MAX) >> 1; k += BASE) delta = Math.floor(delta / (BASE - T_MIN));
  return Math.floor(k + ((BASE - T_MIN + 1) * delta) / (delta + SKEW));
}

const digit = (c: number) => (c >= 48 && c <= 57 ? c - 22 : c >= 65 && c <= 90 ? c - 65 : c >= 97 && c <= 122 ? c - 97 : BASE);

/** RFC 3492 decoding of one label without its "xn--". Throws on a malformed label. */
export function punycodeDecode(input: string): string {
  const out: number[] = [];
  const basic = Math.max(input.lastIndexOf('-'), 0);
  for (let j = 0; j < basic; j++) {
    if (input.charCodeAt(j) >= 0x80) throw new Error('Not punycode');
    out.push(input.charCodeAt(j));
  }
  let n = 128, i = 0, bias = 72;
  for (let at = basic > 0 ? basic + 1 : 0; at < input.length;) {
    const old = i;
    for (let w = 1, k = BASE; ; k += BASE) {
      if (at >= input.length) throw new Error('Not punycode');
      const d = digit(input.charCodeAt(at++));
      if (d >= BASE) throw new Error('Not punycode');
      i += d * w;
      const t = k <= bias ? T_MIN : k >= bias + T_MAX ? T_MAX : k - bias;
      if (d < t) break;
      w *= BASE - t;
    }
    bias = adapt(i - old, out.length + 1, old === 0);
    n += Math.floor(i / (out.length + 1));
    i %= out.length + 1;
    if (n > 0x10ffff) throw new Error('Not punycode');
    out.splice(i++, 0, n);
  }
  return String.fromCodePoint(...out);
}

/** As in Node, a label that does not decode to a valid name stays as it is: the name must give back the same label. */
function labelToUnicode(label: string): string {
  if (!label.startsWith('xn--')) return label;
  try {
    const name = punycodeDecode(label.slice(4));
    return name && new URL(`http://${name}`).hostname === label ? name : label;
  } catch {
    return label;
  }
}

export function domainToUnicode(domain: string): string {
  if (!domain || /[\s/?#:@\\%]/.test(domain)) return '';
  try {
    return new URL(`http://${domain}`).hostname.split('.').map(labelToUnicode).join('.');
  } catch {
    return '';
  }
}
