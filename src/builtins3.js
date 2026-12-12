// Builtin library, wider families (continued): hashes, HMAC, JWT, civil
// time, graphs, and JSON Patch.
import {
  Num, Obj, SetV, UNDEF, objOf, setOf, typeName, keyOf, equal,
  utf8Encode, utf8Decode, lookupValue, builtinErr,
} from './value.js';
import { def, need, needStr, needArr, needObj, needInt, numOf, parseJSONPath } from './builtins.js';
import { base64UrlDecodeBytes, b64Encode } from './builtins2.js';

// ---- hashes (pure JS) ------------------------------------------------------------
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;
const rotl = (x, n) => ((x << n) | (x >>> (32 - n))) >>> 0;
function padMessage(bytes, littleEndianLength) {
  const bitLen = BigInt(bytes.length) * 8n;
  const out = [...bytes, 0x80];
  while (out.length % 64 !== 56) out.push(0);
  for (let i = 0; i < 8; i++) {
    const shift = littleEndianLength ? BigInt(i * 8) : BigInt((7 - i) * 8);
    out.push(Number((bitLen >> shift) & 255n));
  }
  return out;
}
const wordsBE = (block) => {
  const w = [];
  for (let i = 0; i < 64; i += 4) w.push(((block[i] << 24) | (block[i + 1] << 16) | (block[i + 2] << 8) | block[i + 3]) >>> 0);
  return w;
};
export function sha1Bytes(bytes) {
  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const msg = padMessage(bytes, false);
  for (let off = 0; off < msg.length; off += 64) {
    const w = wordsBE(msg.slice(off, off + 64));
    for (let i = 16; i < 80; i++) w.push(rotl(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1));
    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) { f = (b & c) | (~b & d); k = 0x5a827999; }
      else if (i < 40) { f = b ^ c ^ d; k = 0x6ed9eba1; }
      else if (i < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc; }
      else { f = b ^ c ^ d; k = 0xca62c1d6; }
      const tmp = (rotl(a, 5) + f + e + k + w[i]) >>> 0;
      e = d; d = c; c = rotl(b, 30); b = a; a = tmp;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0; h4 = (h4 + e) >>> 0;
  }
  return [h0, h1, h2, h3, h4].flatMap((h) => [24, 16, 8, 0].map((s) => (h >>> s) & 255));
}
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
export function sha256Bytes(bytes) {
  let h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const msg = padMessage(bytes, false);
  for (let off = 0; off < msg.length; off += 64) {
    const w = wordsBE(msg.slice(off, off + 64));
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w.push((w[i - 16] + s0 + w[i - 7] + s1) >>> 0);
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const s1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const s0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]) >>> 0);
  }
  return h.flatMap((x) => [24, 16, 8, 0].map((s) => (x >>> s) & 255));
}
const MD5_S = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];
const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) >>> 0);
export function md5Bytes(bytes) {
  let [a0, b0, c0, d0] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  const msg = padMessage(bytes, true);
  for (let off = 0; off < msg.length; off += 64) {
    const block = msg.slice(off, off + 64);
    const m = [];
    for (let i = 0; i < 64; i += 4) {
      m.push((block[i] | (block[i + 1] << 8) | (block[i + 2] << 16) | (block[i + 3] << 24)) >>> 0);
    }
    let [a, b, c, d] = [a0, b0, c0, d0];
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) % 16; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) % 16; }
      else { f = c ^ (b | ~d); g = (7 * i) % 16; }
      const tmp = d;
      d = c;
      c = b;
      b = (b + rotl((a + f + MD5_K[i] + m[g]) >>> 0, MD5_S[i])) >>> 0;
      a = tmp;
    }
    a0 = (a0 + a) >>> 0; b0 = (b0 + b) >>> 0; c0 = (c0 + c) >>> 0; d0 = (d0 + d) >>> 0;
  }
  return [a0, b0, c0, d0].flatMap((h) => [0, 8, 16, 24].map((s) => (h >>> s) & 255));
}
// SHA-512 / SHA-384 over BigInt words (for HMAC and JWT HS384/HS512).
const SHA512_K = [
  '428a2f98d728ae22', '7137449123ef65cd', 'b5c0fbcfec4d3b2f', 'e9b5dba58189dbbc',
  '3956c25bf348b538', '59f111f1b605d019', '923f82a4af194f9b', 'ab1c5ed5da6d8118',
  'd807aa98a3030242', '12835b0145706fbe', '243185be4ee4b28c', '550c7dc3d5ffb4e2',
  '72be5d74f27b896f', '80deb1fe3b1696b1', '9bdc06a725c71235', 'c19bf174cf692694',
  'e49b69c19ef14ad2', 'efbe4786384f25e3', '0fc19dc68b8cd5b5', '240ca1cc77ac9c65',
  '2de92c6f592b0275', '4a7484aa6ea6e483', '5cb0a9dcbd41fbd4', '76f988da831153b5',
  '983e5152ee66dfab', 'a831c66d2db43210', 'b00327c898fb213f', 'bf597fc7beef0ee4',
  'c6e00bf33da88fc2', 'd5a79147930aa725', '06ca6351e003826f', '142929670a0e6e70',
  '27b70a8546d22ffc', '2e1b21385c26c926', '4d2c6dfc5ac42aed', '53380d139d95b3df',
  '650a73548baf63de', '766a0abb3c77b2a8', '81c2c92e47edaee6', '92722c851482353b',
  'a2bfe8a14cf10364', 'a81a664bbc423001', 'c24b8b70d0f89791', 'c76c51a30654be30',
  'd192e819d6ef5218', 'd69906245565a910', 'f40e35855771202a', '106aa07032bbd1b8',
  '19a4c116b8d2d0c8', '1e376c085141ab53', '2748774cdf8eeb99', '34b0bcb5e19b48a8',
  '391c0cb3c5c95a63', '4ed8aa4ae3418acb', '5b9cca4f7763e373', '682e6ff3d6b2b8a3',
  '748f82ee5defb2fc', '78a5636f43172f60', '84c87814a1f0ab72', '8cc702081a6439ec',
  '90befffa23631e28', 'a4506cebde82bde9', 'bef9a3f7b2c67915', 'c67178f2e372532b',
  'ca273eceea26619c', 'd186b8c721c0c207', 'eada7dd6cde0eb1e', 'f57d4f7fee6ed178',
  '06f067aa72176fba', '0a637dc5a2c898a6', '113f9804bef90dae', '1b710b35131c471b',
  '28db77f523047d84', '32caab7b40c72493', '3c9ebe0a15c9bebc', '431d67c49c100d4c',
  '4cc5d4becb3e42b6', '597f299cfc657e2a', '5fcb6fab3ad6faec', '6c44198c4a475817',
].map((h) => BigInt('0x' + h));
const M64 = (1n << 64n) - 1n;
const rotr64 = (x, n) => ((x >> BigInt(n)) | (x << BigInt(64 - n))) & M64;
export function sha512Bytes(bytes, truncate = 64) {
  let h = [
    '6a09e667f3bcc908', 'bb67ae8584caa73b', '3c6ef372fe94f82b', 'a54ff53a5f1d36f1',
    '510e527fade682d1', '9b05688c2b3e6c1f', '1f83d9abfb41bd6b', '5be0cd19137e2179',
  ].map((x) => BigInt('0x' + x));
  if (truncate === 48) {
    h = [
      'cbbb9d5dc1059ed8', '629a292a367cd507', '9159015a3070dd17', '152fecd8f70e5939',
      '67332667ffc00b31', '8eb44a8768581511', 'db0c2e0d64f98fa7', '47b5481dbefa4fa4',
    ].map((x) => BigInt('0x' + x));
  }
  const bitLen = BigInt(bytes.length) * 8n;
  const msg = [...bytes, 0x80];
  while (msg.length % 128 !== 112) msg.push(0);
  for (let i = 15; i >= 0; i--) msg.push(Number((bitLen >> BigInt(i * 8)) & 255n));
  for (let off = 0; off < msg.length; off += 128) {
    const w = [];
    for (let i = 0; i < 128; i += 8) {
      let word = 0n;
      for (let j = 0; j < 8; j++) word = (word << 8n) | BigInt(msg[off + i + j]);
      w.push(word);
    }
    for (let i = 16; i < 80; i++) {
      const s0 = rotr64(w[i - 15], 1) ^ rotr64(w[i - 15], 8) ^ (w[i - 15] >> 7n);
      const s1 = rotr64(w[i - 2], 19) ^ rotr64(w[i - 2], 61) ^ (w[i - 2] >> 6n);
      w.push((w[i - 16] + s0 + w[i - 7] + s1) & M64);
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 80; i++) {
      const s1 = rotr64(e, 14) ^ rotr64(e, 18) ^ rotr64(e, 41);
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + s1 + ch + SHA512_K[i] + w[i]) & M64;
      const s0 = rotr64(a, 28) ^ rotr64(a, 34) ^ rotr64(a, 39);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (s0 + maj) & M64;
      hh = g; g = f; f = e; e = (d + t1) & M64; d = c; c = b; b = a; a = (t1 + t2) & M64;
    }
    h = h.map((v, i) => (v + [a, b, c, d, e, f, g, hh][i]) & M64);
  }
  const out = [];
  for (const word of h) for (let i = 7; i >= 0; i--) out.push(Number((word >> BigInt(i * 8)) & 255n));
  return out.slice(0, truncate);
}
const hexOf = (bytes) => bytes.map((b) => b.toString(16).padStart(2, '0')).join('');
const DIGESTS = {
  md5: { fn: md5Bytes, block: 64 },
  sha1: { fn: sha1Bytes, block: 64 },
  sha256: { fn: sha256Bytes, block: 64 },
  sha384: { fn: (b) => sha512Bytes(b, 48), block: 128 },
  sha512: { fn: (b) => sha512Bytes(b, 64), block: 128 },
};
for (const algo of ['md5', 'sha1', 'sha256']) {
  def('crypto.' + algo, 1, (args) => hexOf(DIGESTS[algo].fn(utf8Encode(needStr('crypto.' + algo, args, 0)))));
}
function hmacBytes(algo, keyBytes, msgBytes) {
  const { fn, block } = DIGESTS[algo];
  let key = keyBytes.length > block ? fn(keyBytes) : keyBytes;
  key = [...key, ...Array(block - key.length).fill(0)];
  const inner = key.map((b) => b ^ 0x36);
  const outer = key.map((b) => b ^ 0x5c);
  return fn([...outer, ...fn([...inner, ...msgBytes])]);
}
for (const algo of ['md5', 'sha1', 'sha256', 'sha512']) {
  def('crypto.hmac.' + algo, 2, (args) => hexOf(hmacBytes(algo,
    utf8Encode(needStr('crypto.hmac.' + algo, args, 0)),
    utf8Encode(needStr('crypto.hmac.' + algo, args, 1)))));
}
def('crypto.hmac.equal', 2, (args) => needStr('crypto.hmac.equal', args, 0) === needStr('crypto.hmac.equal', args, 1));

// ---- JWT ---------------------------------------------------------------------------
function jwtParts(token, name) {
  const parts = token.split('.');
  if (parts.length !== 3) throw builtinErr(`${name}: token is malformed`);
  const decodeJSON = (part) => {
    try {
      const text = utf8Decode(base64UrlDecodeBytes(part));
      return JSON.parse(text);
    } catch { throw builtinErr(`${name}: could not decode token`); }
  };
  return { header: decodeJSON(parts[0]), payload: decodeJSON(parts[1]), signature: parts[2], signingInput: parts[0] + '.' + parts[1] };
}
function jsToValue(v) {
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v === 'number') return new Num(String(v));
  if (Array.isArray(v)) return v.map(jsToValue);
  return objOf(Object.entries(v).map(([k, val]) => [k, jsToValue(val)]));
}
def('io.jwt.decode', 1, (args) => {
  const { header, payload, signature } = jwtParts(needStr('io.jwt.decode', args, 0), 'io.jwt.decode');
  return [jsToValue(header), jsToValue(payload), signature];
});
for (const [name, algo] of [['io.jwt.verify_hs256', 'sha256'], ['io.jwt.verify_hs384', 'sha384'], ['io.jwt.verify_hs512', 'sha512']]) {
  def(name, 2, (args) => {
    const secret = needStr(name, args, 0);
    const token = needStr(name, args, 1);
    const { header, payload, signature, signingInput } = jwtParts(token, name);
    const expected = b64Encode(hmacBytes(algo, utf8Encode(secret), utf8Encode(signingInput)),
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_', false);
    return [expected === signature.replace(/=+$/, ''), jsToValue(header), jsToValue(payload)];
  });
}

// ---- civil time ----------------------------------------------------------------------
const daysFromCivil = (y, m, d) => {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor((yy >= 0 ? yy : yy - 399) / 400);
  const yoe = yy - era * 400;
  const mp = (m + 9) % 12;
  const doy = Math.floor((153 * mp + 2) / 5) + d - 1;
  const doe = yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy;
  return era * 146097 + doe - 719468;
};
function civilFromDays(z) {
  const zz = z + 719468;
  const era = Math.floor((zz >= 0 ? zz : zz - 146096) / 146097);
  const doe = zz - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const y = yoe + era * 400;
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const d = doy - Math.floor((153 * mp + 2) / 5) + 1;
  const m = mp < 10 ? mp + 3 : mp - 9;
  return [m <= 2 ? y + 1 : y, m, d];
}
const NS_PER_SEC = 1000000000n;
function nsParts(ns) {
  let sec = ns / NS_PER_SEC;
  let rem = ns % NS_PER_SEC;
  if (rem < 0n) { rem += NS_PER_SEC; sec -= 1n; }
  let days = sec / 86400n;
  let sod = sec % 86400n;
  if (sod < 0n) { sod += 86400n; days -= 1n; }
  return { days: Number(days), sod: Number(sod), rem };
}
def('time.parse_rfc3339_ns', 1, (args) => {
  const s = needStr('time.parse_rfc3339_ns', args, 0);
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/.exec(s);
  if (!m) throw builtinErr(`time.parse_rfc3339_ns: could not parse ${JSON.stringify(s)}`);
  const [, y, mo, d, h, mi, sec, frac, zone] = m;
  const days = daysFromCivil(Number(y), Number(mo), Number(d));
  let seconds = BigInt(days) * 86400n + BigInt(h) * 3600n + BigInt(mi) * 60n + BigInt(sec);
  if (zone !== 'Z' && zone !== 'z') {
    const sign = zone[0] === '-' ? -1n : 1n;
    seconds -= sign * (BigInt(zone.slice(1, 3)) * 3600n + BigInt(zone.slice(4, 6)) * 60n);
  }
  let ns = seconds * NS_PER_SEC;
  if (frac) ns += BigInt((frac.slice(1) + '000000000').slice(0, 9));
  return numOf(ns);
});
def('time.parse_duration_ns', 1, (args) => {
  const s = needStr('time.parse_duration_ns', args, 0);
  const units = { ns: 1n, us: 1000n, 'µs': 1000n, ms: 1000000n, s: NS_PER_SEC, m: 60n * NS_PER_SEC, h: 3600n * NS_PER_SEC };
  let rest = s;
  let sign = 1n;
  if (rest.startsWith('-')) { sign = -1n; rest = rest.slice(1); }
  if (rest === '0') return numOf(0);
  let total = 0n;
  while (rest !== '') {
    const m = /^([0-9]+(?:\.[0-9]+)?)(ns|us|µs|ms|s|m|h)/.exec(rest);
    if (!m) throw builtinErr(`time.parse_duration_ns: could not parse ${JSON.stringify(s)}`);
    const [whole, frac = ''] = m[1].split('.');
    total += BigInt(whole) * units[m[2]];
    if (frac) total += (BigInt(frac) * units[m[2]]) / 10n ** BigInt(frac.length);
    rest = rest.slice(m[0].length);
  }
  return numOf(sign * total);
});
def('time.date', 1, (args) => {
  const ns = needInt('time.date', args, 0);
  return civilFromDays(nsParts(ns).days).map(numOf);
});
def('time.clock', 1, (args) => {
  const ns = needInt('time.clock', args, 0);
  const { sod } = nsParts(ns);
  return [Math.floor(sod / 3600), Math.floor((sod % 3600) / 60), sod % 60].map(numOf);
});
def('time.weekday', 1, (args) => {
  const ns = needInt('time.weekday', args, 0);
  const names = ['Thursday', 'Friday', 'Saturday', 'Sunday', 'Monday', 'Tuesday', 'Wednesday'];
  const days = nsParts(ns).days;
  return names[((days % 7) + 7) % 7];
});
def('time.add_date', 4, (args) => {
  const ns = needInt('time.add_date', args, 0);
  const years = Number(needInt('time.add_date', args, 1));
  const months = Number(needInt('time.add_date', args, 2));
  const addDays = Number(needInt('time.add_date', args, 3));
  const { days, sod, rem } = nsParts(ns);
  let [y, m, d] = civilFromDays(days);
  const totalMonths = (y * 12 + (m - 1)) + years * 12 + months;
  y = Math.floor(totalMonths / 12);
  m = totalMonths - y * 12 + 1;
  // clamp day to month length, as Go's AddDate normalizes overflow instead;
  // normalization: let daysFromCivil roll over.
  const newDays = daysFromCivil(y, m, d) + addDays;
  return numOf(BigInt(newDays) * 86400n * NS_PER_SEC + BigInt(sod) * NS_PER_SEC + rem);
});

// ---- graphs ----------------------------------------------------------------------------
function graphEdges(graph) {
  const edges = new Map();
  for (const [k, v] of graph.pairs) {
    const neighbors = v instanceof SetV ? v.elems : Array.isArray(v) ? v : [];
    edges.set(keyOf(k), { node: k, neighbors });
  }
  return edges;
}
def('graph.reachable', 2, (args) => {
  const graph = needObj('graph.reachable', args, 0);
  const initial = need('graph.reachable', args, 1, ['array', 'set']);
  const edges = graphEdges(graph);
  const seen = new Map();
  const queue = Array.isArray(initial) ? [...initial] : [...initial.elems];
  while (queue.length) {
    const node = queue.shift();
    if (seen.has(keyOf(node))) continue;
    seen.set(keyOf(node), node);
    const entry = edges.get(keyOf(node));
    if (entry) queue.push(...entry.neighbors);
  }
  return setOf([...seen.values()]);
});
def('graph.reachable_paths', 2, (args) => {
  const graph = needObj('graph.reachable_paths', args, 0);
  const initial = need('graph.reachable_paths', args, 1, ['array', 'set']);
  const edges = graphEdges(graph);
  const starts = Array.isArray(initial) ? initial : initial.elems;
  const out = [];
  const seenPaths = new Set();
  const visit = (path) => {
    const key = keyOf(path);
    if (seenPaths.has(key)) return;
    seenPaths.add(key);
    out.push(path);
    const last = path[path.length - 1];
    const entry = edges.get(keyOf(last));
    if (!entry) return;
    for (const next of entry.neighbors) {
      if (path.some((p) => equal(p, next))) continue;
      visit([...path, next]);
    }
  };
  for (const s of starts) visit([s]);
  return setOf(out);
});

// ---- JSON Patch (RFC 6902) ---------------------------------------------------------------
function patchArrayIndex(key, length) {
  if (key === '-') return length;
  const text = key instanceof Num ? key.text : key;
  return typeof text === 'string' && /^(0|[1-9]\d*)$/.test(text) ? Number(text) : -1;
}
function getAtPointer(doc, segments) {
  let cur = doc;
  for (const seg of segments) {
    const key = Array.isArray(cur) ? numOf(patchArrayIndex(seg, cur.length)) : seg;
    cur = lookupValue(cur, key);
    if (cur === UNDEF) return UNDEF;
  }
  return cur;
}
function editAtPointer(doc, segments, op, value) {
  if (segments.length === 0) return op === 'remove' ? UNDEF : value;
  const [head, ...rest] = segments;
  const inserting = op === 'add' && rest.length === 0;
  const missing = () => builtinErr('json.patch: path does not exist');
  if (Array.isArray(doc)) {
    const index = patchArrayIndex(head, doc.length);
    if (index < 0 || index > doc.length || (index === doc.length && !inserting)) throw missing();
    const out = [...doc];
    if (inserting) out.splice(index, 0, value);
    else if (op === 'remove' && rest.length === 0) out.splice(index, 1);
    else out[index] = editAtPointer(doc[index], rest, op, value);
    return out;
  }
  const child = lookupValue(doc, head);
  if (child === UNDEF && !inserting) throw missing();
  const edited = editAtPointer(child, rest, op, value);
  if (doc instanceof Obj) {
    const pairs = doc.pairs.filter(([key]) => !equal(key, head));
    if (edited !== UNDEF) pairs.push([head, edited]);
    return objOf(pairs);
  }
  if (doc instanceof SetV) {
    if (inserting && !equal(head, value)) {
      throw builtinErr('json.patch: set path and value must match');
    }
    const items = doc.elems.filter((item) => !equal(item, head));
    if (edited !== UNDEF) items.push(edited);
    return setOf(items);
  }
  throw missing();
}
def('json.patch', 2, (args) => {
  let doc = args[0];
  const patches = needArr('json.patch', args, 1);
  for (const patch of patches) {
    if (!(patch instanceof Obj)) {
      throw builtinErr('json.patch: must be an array of JSON-Patch objects, but at least one element is not an object');
    }
    const op = lookupValue(patch, 'op');
    const path = lookupValue(patch, 'path');
    if (path === UNDEF) throw builtinErr("json.patch: missing required attribute 'path'");
    if (op === UNDEF) throw builtinErr("json.patch: missing required attribute 'op'");
    if (typeof op !== 'string') {
      throw builtinErr("json.patch: attribute 'op' must be a string but found: " + typeName(op));
    }
    const segments = parseJSONPath('json.patch', path);
    const value = lookupValue(patch, 'value');
    if (['add', 'replace', 'test'].includes(op) && value === UNDEF) {
      throw builtinErr("json.patch: missing required attribute 'value'");
    }
    if (op === 'add' || op === 'replace' || op === 'remove') {
      doc = editAtPointer(doc, segments, op, value);
    } else if (op === 'move' || op === 'copy') {
      const from = lookupValue(patch, 'from');
      if (from === UNDEF) throw builtinErr("json.patch: missing required attribute 'from'");
      const fromSegments = parseJSONPath('json.patch', from);
      const moved = getAtPointer(doc, fromSegments);
      if (moved === UNDEF) throw builtinErr('json.patch: from path does not exist');
      if (op === 'move') doc = editAtPointer(doc, fromSegments, 'remove');
      doc = editAtPointer(doc, segments, 'add', moved);
    } else if (op === 'test') {
      const actual = getAtPointer(doc, segments);
      if (actual === UNDEF || !equal(actual, value)) throw builtinErr('json.patch: test operation failed');
    } else throw builtinErr(`json.patch: unknown operation ${op}`);
  }
  return doc;
});
