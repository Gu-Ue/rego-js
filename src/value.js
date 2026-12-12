// Values: null, boolean, Num (exact decimal), string, Array, Obj, SetV.
// Undefined is not a value; the UNDEF sentinel marks its absence internally.

export const UNDEF = Symbol('undef');

export class RegoError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'RegoError';
    this.code = code;
    this.errors = [{ code, message }];
  }
}
export const err = (code, message) => new RegoError(code, message);
export const parseErr = (m) => err('rego_parse_error', m);
export const compileErr = (m) => err('rego_compile_error', m);
export const typeErr = (m) => err('rego_type_error', m);
export const unsafeErr = (m) => err('rego_unsafe_var_error', m);
export const conflictErr = (m) => err('eval_conflict_error', m);
export const builtinErr = (m) => err('eval_builtin_error', m);
export const evalTypeErr = (m) => err('eval_type_error', m);

// ---- exact decimals -------------------------------------------------------
// A decimal is {sign: -1|0|1, coeff: BigInt >= 0, exp: number} meaning
// sign * coeff * 10^exp, coeff without trailing zero digits (unless zero).
export class Num {
  constructor(text) { this.text = text; }
}
export const num = (text) => new Num(String(text));
export const numFromBigInt = (b) => new Num(b.toString());

export function decimalOf(n) {
  if (n._dec) return n._dec;
  let t = n.text.trim();
  let sign = 1;
  if (t.startsWith('-')) { sign = -1; t = t.slice(1); }
  else if (t.startsWith('+')) t = t.slice(1);
  let exp = 0;
  const eAt = t.search(/[eE]/);
  if (eAt >= 0) { exp = parseInt(t.slice(eAt + 1), 10); t = t.slice(0, eAt); }
  const dot = t.indexOf('.');
  let digits;
  if (dot >= 0) { digits = t.slice(0, dot) + t.slice(dot + 1); exp -= t.length - dot - 1; }
  else digits = t;
  digits = digits.replace(/^0+/, '');
  if (digits === '') { n._dec = { sign: 0, coeff: 0n, exp: 0 }; return n._dec; }
  const trimmed = digits.replace(/0+$/, '');
  exp += digits.length - trimmed.length;
  n._dec = { sign, coeff: BigInt(trimmed), exp };
  return n._dec;
}

export function numFromDecimal(sign, coeff, exp) {
  if (sign === 0 || coeff === 0n) return new Num('0');
  let digits = coeff.toString();
  const trimmed = digits.replace(/0+$/, '');
  exp += digits.length - trimmed.length;
  digits = trimmed;
  const neg = sign < 0 ? '-' : '';
  // Plain notation unless it would be absurdly long.
  const pointPos = digits.length + exp; // digits before the decimal point
  if (pointPos > 10000 || pointPos < -10000) {
    const mant = digits.length === 1 ? digits : digits[0] + '.' + digits.slice(1);
    return new Num(neg + mant + 'e' + (pointPos - 1));
  }
  if (exp >= 0) return new Num(neg + digits + '0'.repeat(exp));
  if (pointPos > 0) return new Num(neg + digits.slice(0, pointPos) + '.' + digits.slice(pointPos));
  return new Num(neg + '0.' + '0'.repeat(-pointPos) + digits);
}

const signedCoeff = (d, exp) => BigInt(d.sign) * d.coeff * 10n ** BigInt(d.exp - exp);

export function addNums(a, b, subtract = false) {
  const da = decimalOf(a); let db = decimalOf(b);
  if (subtract) db = { ...db, sign: -db.sign };
  const exp = Math.min(da.exp, db.exp);
  const sum = signedCoeff(da, exp) + signedCoeff(db, exp);
  const sign = sum < 0n ? -1 : sum > 0n ? 1 : 0;
  return numFromDecimal(sign, sum < 0n ? -sum : sum, exp);
}
export function mulNums(a, b) {
  const da = decimalOf(a), db = decimalOf(b);
  return numFromDecimal(da.sign * db.sign, da.coeff * db.coeff, da.exp + db.exp);
}
// Rational division: exact when the quotient terminates, else rounded to
// 34 significant digits (documented divergence from OPA's big.Float text).
export function divNums(a, b) {
  const da = decimalOf(a), db = decimalOf(b);
  if (db.sign === 0) throw builtinErr('div: divide by zero');
  if (da.sign === 0) return new Num('0');
  let numerator = da.coeff, denominator = db.coeff;
  const exp = da.exp - db.exp;
  let gcd = numerator, remainder = denominator;
  while (remainder !== 0n) [gcd, remainder] = [remainder, gcd % remainder];
  numerator /= gcd;
  denominator /= gcd;
  // Scale so we can test termination / produce digits.
  let d = denominator;
  while (d % 2n === 0n) d /= 2n;
  while (d % 5n === 0n) d /= 5n;
  if (d === 1n) {
    // Exact: multiply numerator until denominator divides it.
    let scale = 0;
    while (numerator % denominator !== 0n && scale < 100000) { numerator *= 10n; scale++; }
    return numFromDecimal(da.sign * db.sign, numerator / denominator, exp - scale);
  }
  let magnitude = numerator.toString().length - denominator.toString().length;
  if (magnitude >= 0 ? numerator < denominator * 10n ** BigInt(magnitude)
    : numerator * 10n ** BigInt(-magnitude) < denominator) magnitude--;
  const scale = 33 - magnitude;
  if (scale >= 0) numerator *= 10n ** BigInt(scale);
  else denominator *= 10n ** BigInt(-scale);
  let q = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) q += 1n;
  return numFromDecimal(da.sign * db.sign, q, exp - scale);
}
export function remNums(a, b) {
  const da = decimalOf(a), db = decimalOf(b);
  if (da.exp < 0 || db.exp < 0) throw builtinErr('rem: modulo on floating-point number');
  if (db.sign === 0) throw builtinErr('rem: modulo by zero');
  const exp = Math.min(da.exp, db.exp);
  const x = signedCoeff(da, exp), y = signedCoeff(db, exp);
  const r = x % y; // BigInt % truncates toward zero, like Go
  const sign = r < 0n ? -1 : r > 0n ? 1 : 0;
  return numFromDecimal(sign, r < 0n ? -r : r, exp);
}
export function compareNums(a, b) {
  const da = decimalOf(a), db = decimalOf(b);
  if (da.sign !== db.sign) return da.sign < db.sign ? -1 : 1;
  if (da.sign === 0) return 0;
  // Compare magnitudes: first by position of most significant digit.
  const magA = da.coeff.toString().length + da.exp;
  const magB = db.coeff.toString().length + db.exp;
  let c = 0;
  if (magA !== magB) c = magA < magB ? -1 : 1;
  else {
    const exp = Math.min(da.exp, db.exp);
    const x = da.coeff * 10n ** BigInt(da.exp - exp);
    const y = db.coeff * 10n ** BigInt(db.exp - exp);
    c = x < y ? -1 : x > y ? 1 : 0;
  }
  return da.sign > 0 ? c : -c;
}
export const isIntegerNum = (n) => decimalOf(n).exp >= 0;
export function numToBigInt(n) { // caller checks integer + sane size
  const d = decimalOf(n);
  return BigInt(d.sign) * d.coeff * 10n ** BigInt(Math.max(0, d.exp));
}
export function numToFloat(n) { return Number(n.text); }
export function numFromFloat(x) {
  if (!Number.isFinite(x)) throw builtinErr('number is not finite');
  if (Object.is(x, -0)) x = 0;
  return new Num(String(x));
}
// Truncate toward zero to an integer Num.
export function truncNum(n) {
  const d = decimalOf(n);
  if (d.exp >= 0) return numFromDecimal(d.sign, d.coeff, d.exp);
  const drop = -d.exp;
  const digits = d.coeff.toString();
  if (drop >= digits.length) return new Num('0');
  return numFromDecimal(d.sign, BigInt(digits.slice(0, digits.length - drop)), 0);
}
export function floorNum(n) {
  const t = truncNum(n);
  if (decimalOf(n).sign < 0 && compareNums(t, n) !== 0) return addNums(t, new Num('-1'));
  return t;
}
export function ceilNum(n) {
  const t = truncNum(n);
  if (decimalOf(n).sign > 0 && compareNums(t, n) !== 0) return addNums(t, new Num('1'));
  return t;
}

// ---- composite values -----------------------------------------------------
export class Obj {
  constructor(pairs) { // pairs: [[key, value], ...] sorted by key, unique
    this.pairs = pairs;
    this.map = new Map(pairs.map(([k, v]) => [keyOf(k), [k, v]]));
  }
}
export class SetV {
  constructor(elems) { // sorted, unique
    this.elems = elems;
    this.keys = new Set(elems.map(keyOf));
  }
}
export function objOf(pairs) {
  const m = new Map();
  for (const [k, v] of pairs) m.set(keyOf(k), [k, v]); // later wins
  const sorted = [...m.values()].sort((a, b) => compare(a[0], b[0]));
  return new Obj(sorted);
}
export function setOf(values) {
  const m = new Map();
  for (const v of values) if (!m.has(keyOf(v))) m.set(keyOf(v), v);
  return new SetV([...m.values()].sort(compare));
}
export const emptyObj = () => new Obj([]);
export const emptySet = () => new SetV([]);

export function typeName(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return 'boolean';
  if (v instanceof Num) return 'number';
  if (typeof v === 'string') return 'string';
  if (Array.isArray(v)) return 'array';
  if (v instanceof Obj) return 'object';
  if (v instanceof SetV) return 'set';
  return 'unknown';
}
const RANK = { null: 0, boolean: 1, number: 2, string: 3, array: 4, object: 5, set: 6 };

export function keyOf(v) {
  if (v === null) return '0';
  if (typeof v === 'boolean') return v ? '1t' : '1f';
  if (v instanceof Num) {
    const d = decimalOf(v);
    return '2:' + d.sign + ':' + d.coeff.toString() + ':' + d.exp;
  }
  if (typeof v === 'string') return '3:' + JSON.stringify(v);
  if (Array.isArray(v)) return '4:[' + v.map(keyOf).join(',') + ']';
  if (v instanceof Obj) return '5:{' + v.pairs.map(([k, val]) => keyOf(k) + ':' + keyOf(val)).join(',') + '}';
  if (v instanceof SetV) return '6:{' + v.elems.map(keyOf).join(',') + '}';
  throw new Error('keyOf: not a value');
}
export const equal = (a, b) => keyOf(a) === keyOf(b);

function compareStrings(a, b) { // by code point, as Go compares UTF-8 bytes
  const ia = a[Symbol.iterator](), ib = b[Symbol.iterator]();
  for (;;) {
    const na = ia.next(), nb = ib.next();
    if (na.done && nb.done) return 0;
    if (na.done) return -1;
    if (nb.done) return 1;
    const ca = na.value.codePointAt(0), cb = nb.value.codePointAt(0);
    if (ca !== cb) return ca < cb ? -1 : 1;
  }
}
export function compare(a, b) {
  const ra = RANK[typeName(a)], rb = RANK[typeName(b)];
  if (ra !== rb) return ra < rb ? -1 : 1;
  switch (typeName(a)) {
    case 'null': return 0;
    case 'boolean': return a === b ? 0 : a ? 1 : -1;
    case 'number': return compareNums(a, b);
    case 'string': return compareStrings(a, b);
    case 'array': {
      const n = Math.min(a.length, b.length);
      for (let i = 0; i < n; i++) { const c = compare(a[i], b[i]); if (c) return c; }
      return a.length < b.length ? -1 : a.length > b.length ? 1 : 0;
    }
    case 'object': {
      const n = Math.min(a.pairs.length, b.pairs.length);
      for (let i = 0; i < n; i++) {
        let c = compare(a.pairs[i][0], b.pairs[i][0]); if (c) return c;
        c = compare(a.pairs[i][1], b.pairs[i][1]); if (c) return c;
      }
      return a.pairs.length < b.pairs.length ? -1 : a.pairs.length > b.pairs.length ? 1 : 0;
    }
    case 'set': {
      const n = Math.min(a.elems.length, b.elems.length);
      for (let i = 0; i < n; i++) { const c = compare(a.elems[i], b.elems[i]); if (c) return c; }
      return a.elems.length < b.elems.length ? -1 : a.elems.length > b.elems.length ? 1 : 0;
    }
  }
  return 0;
}

// Lookup a ground key in a composite value; UNDEF when absent.
export function lookupValue(container, key) {
  if (Array.isArray(container)) {
    if (key instanceof Num && !/[eE]/.test(key.text) && isIntegerNum(key)) {
      const i = numToBigInt(key);
      if (i >= 0n && i < BigInt(container.length)) return container[Number(i)];
    }
    return UNDEF;
  }
  if (container instanceof Obj) {
    const hit = container.map.get(keyOf(key));
    return hit ? hit[1] : UNDEF;
  }
  if (container instanceof SetV) {
    return container.keys.has(keyOf(key)) ? key : UNDEF;
  }
  return UNDEF;
}
// [key, value] entries of a composite in OPA order; null for scalars.
export function entriesOf(v) {
  if (Array.isArray(v)) return v.map((el, i) => [new Num(String(i)), el]);
  if (v instanceof Obj) return v.pairs;
  if (v instanceof SetV) return v.elems.map((el) => [el, el]);
  return null;
}
export const holds = (v) => v !== false;

// ---- text form (OPA's String()) -------------------------------------------
export function quoteString(s) {
  let out = '"';
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (ch === '"') out += '\\"';
    else if (ch === '\\') out += '\\\\';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (c < 0x20 || c === 0x7f) out += '\\x' + c.toString(16).padStart(2, '0');
    else out += ch;
  }
  return out + '"';
}
export function textOf(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Num) return v.text;
  if (typeof v === 'string') return quoteString(v);
  if (Array.isArray(v)) return '[' + v.map(textOf).join(', ') + ']';
  if (v instanceof Obj) return '{' + v.pairs.map(([k, val]) => textOf(k) + ': ' + textOf(val)).join(', ') + '}';
  if (v instanceof SetV) return v.elems.length === 0 ? 'set()' : '{' + v.elems.map(textOf).join(', ') + '}';
  return String(v);
}

// ---- JSON -----------------------------------------------------------------
// Parse JSON text exactly: numbers keep their text, repeated keys last-wins,
// lone surrogate escapes become U+FFFD.
export function parseJSON(text, checkNumberRange = true) {
  let i = 0;
  const fail = (m) => { throw new Error(m + ' at offset ' + i); };
  const ws = () => { while (i < text.length && ' \t\r\n'.includes(text[i])) i++; };
  function parseString() {
    i++; // opening quote
    let out = '';
    for (;;) {
      if (i >= text.length) fail('unterminated string');
      const ch = text[i++];
      if (ch === '"') return out;
      if (ch === '\\') {
        const e = text[i++];
        if (e === 'u') {
          const hex = text.slice(i, i + 4);
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('bad \\u escape');
          i += 4;
          let code = parseInt(hex, 16);
          if (code >= 0xd800 && code <= 0xdbff) {
            if (text[i] === '\\' && text[i + 1] === 'u') {
              const hex2 = text.slice(i + 2, i + 6);
              if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
                const lo = parseInt(hex2, 16);
                if (lo >= 0xdc00 && lo <= 0xdfff) {
                  i += 6;
                  out += String.fromCodePoint(0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00));
                  continue;
                }
              }
            }
            out += '�';
          } else if (code >= 0xdc00 && code <= 0xdfff) out += '�';
          else out += String.fromCharCode(code);
        } else {
          const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
          if (!(e in map)) fail('bad escape');
          out += map[e];
        }
      } else if (ch < ' ') fail('control character in string');
      else out += ch;
    }
  }
  function parseValue() {
    ws();
    const ch = text[i];
    if (ch === '{') {
      i++; ws();
      const pairs = [];
      if (text[i] === '}') { i++; return emptyObj(); }
      for (;;) {
        ws();
        if (text[i] !== '"') fail('expected object key');
        const k = parseString();
        ws();
        if (text[i++] !== ':') fail('expected :');
        pairs.push([k, parseValue()]);
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === '}') { i++; return objOf(pairs); }
        fail('expected , or }');
      }
    }
    if (ch === '[') {
      i++; ws();
      const items = [];
      if (text[i] === ']') { i++; return items; }
      for (;;) {
        items.push(parseValue());
        ws();
        if (text[i] === ',') { i++; continue; }
        if (text[i] === ']') { i++; return items; }
        fail('expected , or ]');
      }
    }
    if (ch === '"') return parseString();
    if (text.startsWith('true', i)) { i += 4; return true; }
    if (text.startsWith('false', i)) { i += 5; return false; }
    if (text.startsWith('null', i)) { i += 4; return null; }
    const m = /^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/.exec(text.slice(i));
    if (m) {
      i += m[0].length;
      const number = new Num(m[0]);
      if (checkNumberRange && m[3]) {
        const { coeff, exp, sign } = decimalOf(number);
        if (!Number.isFinite(exp)) throw new Error('invalid number: invalid float');
        if (sign !== 0) {
          const digits = coeff.toString();
          const leading = digits.slice(0, 16);
          const binaryExp = Math.floor(Math.log2(Number(leading)) +
            (digits.length - leading.length + exp) * Math.log2(10)) + 1;
          if (Math.abs(binaryExp) > 100000) throw new Error('invalid number: number too big');
        }
      }
      return number;
    }
    fail('unexpected character');
  }
  const v = parseValue();
  ws();
  if (i !== text.length) fail('trailing characters');
  return v;
}

// Canonical JSON text of a value for the result set: sets become arrays in
// OPA order; an object whose keys are all strings becomes a JSON object with
// sorted keys; any other object becomes {"$object":[[key,value],...]}.
export function jsonTextOf(v) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Num) return v.text;
  if (typeof v === 'string') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(jsonTextOf).join(',') + ']';
  if (v instanceof SetV) return '[' + v.elems.map(jsonTextOf).join(',') + ']';
  if (v instanceof Obj) {
    if (v.pairs.every(([k]) => typeof k === 'string')) {
      return '{' + v.pairs.map(([k, val]) => JSON.stringify(k) + ':' + jsonTextOf(val)).join(',') + '}';
    }
    return '{"$object":[' + v.pairs.map(([k, val]) => '[' + jsonTextOf(k) + ',' + jsonTextOf(val) + ']').join(',') + ']}';
  }
  throw new Error('jsonTextOf: not a value');
}

// UTF-8 encode/decode by hand (no host codecs in src/).
export function utf8Encode(s) {
  const bytes = [];
  for (const ch of s) {
    let c = ch.codePointAt(0);
    if (c >= 0xd800 && c <= 0xdfff) c = 0xfffd;
    if (c < 0x80) bytes.push(c);
    else if (c < 0x800) bytes.push(0xc0 | (c >> 6), 0x80 | (c & 63));
    else if (c < 0x10000) bytes.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    else bytes.push(0xf0 | (c >> 18), 0x80 | ((c >> 12) & 63), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
  }
  return bytes;
}
export function utf8Decode(bytes) {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let c, len;
    if (b < 0x80) { c = b; len = 1; }
    else if ((b & 0xe0) === 0xc0) { c = b & 31; len = 2; }
    else if ((b & 0xf0) === 0xe0) { c = b & 15; len = 3; }
    else if ((b & 0xf8) === 0xf0) { c = b & 7; len = 4; }
    else { out += '�'; i++; continue; }
    if (i + len > bytes.length) { out += '�'; break; }
    let ok = true;
    for (let j = 1; j < len; j++) {
      const cb = bytes[i + j];
      if ((cb & 0xc0) !== 0x80) { ok = false; break; }
      c = (c << 6) | (cb & 63);
    }
    if (!ok || c > 0x10ffff || (c >= 0xd800 && c <= 0xdfff)) { out += '�'; i++; continue; }
    out += String.fromCodePoint(c);
    i += len;
  }
  return out;
}
export const codePoints = (s) => [...s];
