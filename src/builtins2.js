// Builtin library, wider families: encoding, URLs, regex, glob, semver,
// units, networking, hashes, JWT, civil time, graphs, JSON Patch.
import {
  Num, Obj, SetV, UNDEF, objOf, setOf, emptyObj, typeName, keyOf, equal,
  textOf, quoteString, codePoints, utf8Encode, utf8Decode, lookupValue, entriesOf,
  builtinErr, evalTypeErr, isIntegerNum, numToBigInt,
} from './value.js';
import { def, need, needStr, needArr, needObj, needInt, numOf, setAtPath } from './builtins.js';

// ---- base64 / hex ------------------------------------------------------------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export function b64Encode(bytes, alphabet, pad) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
    out += alphabet[a >> 2];
    out += alphabet[((a & 3) << 4) | ((b ?? 0) >> 4)];
    out += b === undefined ? (pad ? '=' : '') : alphabet[((b & 15) << 2) | ((c ?? 0) >> 6)];
    out += c === undefined ? (pad ? '=' : '') : alphabet[c & 63];
  }
  return out;
}
function b64Decode(text, alphabet, name) {
  const clean = text.replace(/=+$/, '');
  if (clean.length % 4 === 1) throw builtinErr(`${name}: illegal base64 data`);
  const bytes = [];
  let acc = 0, bits = 0;
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw builtinErr(`${name}: illegal base64 data`);
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
  }
  return bytes;
}
export const base64UrlDecodeBytes = (s) => b64Decode(s, B64URL, 'base64url.decode');
def('base64.encode', 1, (args) => b64Encode(utf8Encode(needStr('base64.encode', args, 0)), B64, true));
def('base64.decode', 1, (args) => utf8Decode(b64Decode(needStr('base64.decode', args, 0), B64, 'base64.decode')));
def('base64.is_valid', 1, (args) => {
  const s = needStr('base64.is_valid', args, 0);
  try { b64Decode(s, B64, 'base64.is_valid'); return s.length % 4 === 0; } catch { return false; }
});
def('base64url.encode', 1, (args) => b64Encode(utf8Encode(needStr('base64url.encode', args, 0)), B64URL, true));
def('base64url.encode_no_pad', 1, (args) => b64Encode(utf8Encode(needStr('base64url.encode_no_pad', args, 0)), B64URL, false));
def('base64url.decode', 1, (args) => utf8Decode(base64UrlDecodeBytes(needStr('base64url.decode', args, 0))));
def('hex.encode', 1, (args) => utf8Encode(needStr('hex.encode', args, 0))
  .map((b) => b.toString(16).padStart(2, '0')).join(''));
def('hex.decode', 1, (args) => {
  const s = needStr('hex.decode', args, 0);
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) throw builtinErr('hex.decode: illegal hex data');
  const bytes = [];
  for (let i = 0; i < s.length; i += 2) bytes.push(parseInt(s.slice(i, i + 2), 16));
  return utf8Decode(bytes);
});

// ---- urlquery / uri ------------------------------------------------------------
const unreserved = (c) => /[A-Za-z0-9\-_.~]/.test(c);
function queryEscape(s) {
  let out = '';
  for (const b of utf8Encode(s)) {
    const ch = String.fromCharCode(b);
    if (unreserved(ch)) out += ch;
    else if (ch === ' ') out += '+';
    else out += '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}
function queryUnescape(s, name) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '+') bytes.push(32);
    else if (s[i] === '%') {
      const hex = s.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw builtinErr(`${name}: invalid URL escape`);
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else bytes.push(...utf8Encode(s[i]));
  }
  return utf8Decode(bytes);
}
def('urlquery.encode', 1, (args) => queryEscape(needStr('urlquery.encode', args, 0)));
def('urlquery.decode', 1, (args) => queryUnescape(needStr('urlquery.decode', args, 0), 'urlquery.decode'));
def('urlquery.encode_object', 1, (args) => {
  const obj = needObj('urlquery.encode_object', args, 0);
  const parts = [];
  for (const [k, v] of obj.pairs) {
    if (typeof k !== 'string') throw evalTypeErr('urlquery.encode_object: operand 1 must be object of strings');
    const values = Array.isArray(v) ? v : [v];
    for (const el of values) {
      if (typeof el !== 'string') throw evalTypeErr('urlquery.encode_object: operand 1 must be object of strings');
      parts.push(queryEscape(k) + '=' + queryEscape(el));
    }
  }
  return parts.join('&');
});
def('urlquery.decode_object', 1, (args) => {
  const s = needStr('urlquery.decode_object', args, 0);
  const map = new Map();
  if (s !== '') {
    for (const pair of s.split('&')) {
      const eq = pair.indexOf('=');
      const k = queryUnescape(eq < 0 ? pair : pair.slice(0, eq), 'urlquery.decode_object');
      const v = queryUnescape(eq < 0 ? '' : pair.slice(eq + 1), 'urlquery.decode_object');
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(v);
    }
  }
  return objOf([...map.entries()].map(([k, v]) => [k, v]));
});
function parseURI(s) {
  const m = /^([A-Za-z][A-Za-z0-9+.-]*):(\/\/([^/?#]*))?([^?#]*)(\?([^#]*))?(#(.*))?$/.exec(s);
  if (!m) return null;
  let hostport = m[3] ?? '';
  let userinfo = '';
  const at = hostport.lastIndexOf('@');
  if (at >= 0) { userinfo = hostport.slice(0, at); hostport = hostport.slice(at + 1); }
  let host = hostport, port = '';
  const portMatch = /^(.*):([0-9]+)$/.exec(hostport);
  if (portMatch && !hostport.startsWith('[')) { host = portMatch[1]; port = portMatch[2]; }
  else if (hostport.startsWith('[')) {
    const close = hostport.indexOf(']');
    host = hostport.slice(0, close + 1);
    if (hostport[close + 1] === ':') port = hostport.slice(close + 2);
  }
  return objOf([
    ['scheme', m[1]], ['host', host], ['port', port], ['path', m[4] ?? ''],
    ['query', m[6] ?? ''], ['fragment', m[8] ?? ''], ['userinfo', userinfo],
  ]);
}
def('uri.parse', 1, (args) => {
  const s = needStr('uri.parse', args, 0);
  const parsed = parseURI(s);
  if (!parsed) throw builtinErr(`uri.parse: could not parse ${JSON.stringify(s)}`);
  return parsed;
});
def('uri.is_valid', 1, (args) => {
  const s = needStr('uri.is_valid', args, 0);
  return parseURI(s) !== null && !/[\s\x00-\x1f]/.test(s);
});

// ---- regex (host RegExp; RE2 differences documented in README) ----------------
export function compileRegex(pattern, name) {
  let flags = 'u';
  let p = pattern.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, '(?<$1>');
  p = p.replace(/^\(\?([imsU]+)\)/, (_, f) => {
    if (f.includes('i')) flags += 'i';
    if (f.includes('m')) flags += 'm';
    if (f.includes('s')) flags += 's';
    return '';
  });
  p = p.replace(/\(\?([ims]+):/g, '(?:'); // inline flag groups approximated
  p = p.replace(/\\[\s\S]|\[(?:\\[\s\S]|[^\]\\])*\]|\(\?(?:[=!]|<[=!])|\$/g, (token) => {
    if (/^\\[1-9]$|^\\k$|^\(\?/.test(token)) {
      throw builtinErr(name + ': invalid escape or unsupported regexp operator ' + quoteString(token));
    }
    if (token === '\\A') return '(?<![\\s\\S])';
    if (token === '\\z' || (token === '$' && !flags.includes('m'))) return '(?![\\s\\S])';
    return token;
  });
  try { return new RegExp(p, flags); }
  catch (e) { throw builtinErr(`${name}: error parsing regexp: ${e.message}`); }
}
def('regex.match', 2, (args) => compileRegex(needStr('regex.match', args, 0), 'regex.match')
  .test(needStr('regex.match', args, 1)));
def('regex.is_valid', 1, (args) => {
  try { compileRegex(needStr('regex.is_valid', args, 0), 'regex.is_valid'); return true; }
  catch { return false; }
});
function findAll(pattern, s, n, name) {
  const re = compileRegex(pattern, name);
  const global = new RegExp(re.source, re.flags + 'g');
  const out = [];
  let match, previousEnd = -1;
  while ((n < 0 || out.length < n) && (match = global.exec(s)) !== null) {
    if (match[0] !== '' || match.index !== previousEnd) out.push(match);
    previousEnd = global.lastIndex;
    if (match[0] === '') global.lastIndex += s.codePointAt(global.lastIndex) > 0xffff ? 2 : 1;
  }
  return out;
}
def('regex.find_n', 3, (args) => {
  const pattern = needStr('regex.find_n', args, 0), s = needStr('regex.find_n', args, 1);
  const n = Number(needInt('regex.find_n', args, 2));
  return findAll(pattern, s, n, 'regex.find_n').map((m) => m[0]);
});
def('regex.find_all_string_submatch_n', 3, (args) => {
  const pattern = needStr('regex.find_all_string_submatch_n', args, 0);
  const s = needStr('regex.find_all_string_submatch_n', args, 1);
  const n = Number(needInt('regex.find_all_string_submatch_n', args, 2));
  return findAll(pattern, s, n, 'regex.find_all_string_submatch_n')
    .map((m) => [...m].map((g) => g ?? ''));
});
def('regex.split', 2, (args) => {
  const pattern = needStr('regex.split', args, 0), s = needStr('regex.split', args, 1);
  const out = [];
  let start = 0;
  for (const match of findAll(pattern, s, -1, 'regex.split')) {
    if (match[0] === '' && (match.index === 0 || match.index === s.length)) continue;
    out.push(s.slice(start, match.index));
    start = match.index + match[0].length;
  }
  if (s.length || pattern) out.push(s.slice(start));
  return out;
});
def('regex.replace', 3, (args) => {
  const s = needStr('regex.replace', args, 0);
  const pattern = needStr('regex.replace', args, 1);
  const repl = needStr('regex.replace', args, 2);
  let out = '', start = 0;
  for (const match of findAll(pattern, s, -1, 'regex.replace')) {
    out += s.slice(start, match.index);
    out += repl.replace(/\$(\$|\{[\p{L}\p{Nd}_]+\}|[\p{L}\p{Nd}_]+)/gu, (_, ref) => {
      if (ref === '$') return '$';
      const key = ref.startsWith('{') ? ref.slice(1, -1) : ref;
      return /^(0|[1-9]\d*)$/.test(key) ? match[Number(key)] ?? '' : match.groups?.[key] ?? '';
    });
    start = match.index + match[0].length;
  }
  return out + s.slice(start);
});
def('regex.template_match', 4, (args) => {
  const name = 'regex.template_match';
  const template = needStr(name, args, 0), value = needStr(name, args, 1);
  const open = needStr(name, args, 2), close = needStr(name, args, 3);
  for (const [label, delim] of [['start', open], ['end', close]]) {
    const length = utf8Encode(delim).length;
    if (length !== 1) throw builtinErr(name + ': ' + label +
      ' delimiter has to be exactly one character long but is ' + length + ' long');
  }
  const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let pattern = '^';
  let depth = 0, start = 0, groupStart = 0;
  for (let i = 0; i < template.length; i++) {
    if (template[i] === open) {
      if (depth++ === 0) {
        pattern += escapeRe(template.slice(start, i));
        groupStart = i + 1;
      }
    } else if (template[i] === close) {
      if (depth === 0) throw builtinErr(name + ': unbalanced braces in ' + quoteString(template));
      if (--depth === 0) {
        pattern += '(?:' + template.slice(groupStart, i) + ')';
        start = i + 1;
      }
    }
  }
  if (depth !== 0) throw builtinErr(name + ': unbalanced braces in ' + quoteString(template));
  return compileRegex(pattern + escapeRe(template.slice(start)) + '$', name).test(value);
});
def('regex.globs_match', 2, (args) => {
  // Basic intersection check for literal / .* patterns (documented limit).
  const a = needStr('regex.globs_match', args, 0), b = needStr('regex.globs_match', args, 1);
  const strip = (p) => p.replace(/^\^/, '').replace(/\$$/, '');
  const [x, y] = [strip(a), strip(b)];
  if (x === y || x === '.*' || y === '.*') return true;
  const literal = (p) => (/^[A-Za-z0-9 _\-/.]*$/.test(p) ? p : null);
  const lx = literal(x), ly = literal(y);
  if (lx !== null) { try { return compileRegex(b, 'regex.globs_match').test(lx); } catch { return false; } }
  if (ly !== null) { try { return compileRegex(a, 'regex.globs_match').test(ly); } catch { return false; } }
  return false;
});

// ---- glob ----------------------------------------------------------------------
function globToRegexSource(pattern, delimiters) {
  const delimClass = delimiters.length
    ? '[^' + delimiters.map((d) => d.replace(/[\\\]\-^]/g, '\\$&')).join('') + ']'
    : '.';
  let i = 0;
  const parse = (stopChars) => {
    let out = '';
    while (i < pattern.length && !stopChars.includes(pattern[i])) {
      const ch = pattern[i++];
      if (ch === '*') {
        if (pattern[i] === '*') { i++; out += '.*'; }
        else out += delimClass + '*';
      } else if (ch === '?') out += delimClass;
      else if (ch === '[') {
        let cls = '[';
        if (pattern[i] === '!' || pattern[i] === '^') { cls += '^'; i++; }
        while (i < pattern.length && pattern[i] !== ']') cls += pattern[i++];
        i++;
        out += cls + ']';
      } else if (ch === '{') {
        const alts = [];
        for (;;) {
          alts.push(parse(',}'));
          if (pattern[i] === ',') { i++; continue; }
          if (pattern[i] === '}') i++;
          break;
        }
        out += '(?:' + alts.join('|') + ')';
      } else if (ch === '\\' && i < pattern.length) {
        out += pattern[i++].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      } else out += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    return out;
  };
  return '^' + parse('') + '(?![\\s\\S])';
}
def('glob.match', 3, (args) => {
  const pattern = needStr('glob.match', args, 0);
  const delims = args[1];
  const value = needStr('glob.match', args, 2);
  let delimiters = [];
  if (Array.isArray(delims)) {
    delimiters = delims.length ? delims : ['.'];
    for (const delim of delimiters) {
      if (typeof delim !== 'string' || codePoints(delim).length !== 1) {
        const type = typeof delim === 'string' ? 'rune' : 'string';
        throw evalTypeErr('glob.match: operand 2 must be array of ' + type + 's but got array containing ' + typeName(delim));
      }
    }
  }
  else if (delims !== null) throw evalTypeErr('glob.match: operand 2 must be one of {array, null} but got ' + typeName(delims));
  try { return new RegExp(globToRegexSource(pattern, delimiters), 'su').test(value); }
  catch (error) { throw builtinErr('glob.match: ' + error.message); }
});
def('glob.quote_meta', 1, (args) => needStr('glob.quote_meta', args, 0)
  .replace(/([*?[\]{}!\\])/g, '\\$1'));

// ---- semver ----------------------------------------------------------------------
function parseSemver(s) {
  const m = /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(s);
  if (!m) return null;
  return { core: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ? m[4].split('.') : null };
}
def('semver.is_valid', 1, (args) => parseSemver(needStr('semver.is_valid', args, 0)) !== null);
def('semver.compare', 2, (args) => {
  const a = parseSemver(needStr('semver.compare', args, 0));
  const b = parseSemver(needStr('semver.compare', args, 1));
  if (!a || !b) throw builtinErr('semver.compare: invalid semantic version');
  for (let i = 0; i < 3; i++) if (a.core[i] !== b.core[i]) return numOf(a.core[i] < b.core[i] ? -1 : 1);
  if (a.pre === null && b.pre === null) return numOf(0);
  if (a.pre === null) return numOf(1);
  if (b.pre === null) return numOf(-1);
  const n = Math.max(a.pre.length, b.pre.length);
  for (let i = 0; i < n; i++) {
    if (i >= a.pre.length) return numOf(-1);
    if (i >= b.pre.length) return numOf(1);
    const x = a.pre[i], y = b.pre[i];
    if (x === y) continue;
    const xn = /^[0-9]+$/.test(x), yn = /^[0-9]+$/.test(y);
    if (xn && yn) return numOf(BigInt(x) < BigInt(y) ? -1 : 1);
    if (xn) return numOf(-1);
    if (yn) return numOf(1);
    return numOf(x < y ? -1 : 1);
  }
  return numOf(0);
});

// ---- units -----------------------------------------------------------------------
const UNITS = {
  b: 1, byte: 1, bytes: 1,
  kb: 1000, mb: 1000 ** 2, gb: 1000 ** 3, tb: 1000 ** 4, pb: 1000 ** 5, eb: 1000 ** 6,
  kib: 1024, mib: 1024 ** 2, gib: 1024 ** 3, tib: 1024 ** 4, pib: 1024 ** 5, eib: 1024 ** 6,
  k: 1000, m: 1000 ** 2, g: 1000 ** 3, t: 1000 ** 4, p: 1000 ** 5, e: 1000 ** 6,
  ki: 1024, mi: 1024 ** 2, gi: 1024 ** 3, ti: 1024 ** 4,
};
function parseUnits(s, name) {
  const m = /^\s*(-?[0-9]+(?:\.[0-9]+)?)\s*([A-Za-z]+)?\s*$/.exec(s);
  if (!m) throw builtinErr(`${name}: could not parse ${JSON.stringify(s)}`);
  const unit = (m[2] ?? 'b').toLowerCase();
  if (!(unit in UNITS)) throw builtinErr(`${name}: unknown unit ${JSON.stringify(m[2])}`);
  return Number(m[1]) * UNITS[unit];
}
def('units.parse', 1, (args) => {
  const x = parseUnits(needStr('units.parse', args, 0), 'units.parse');
  return new Num(Number.isInteger(x) ? String(x) : String(x));
});
def('units.parse_bytes', 1, (args) => numOf(Math.trunc(parseUnits(needStr('units.parse_bytes', args, 0), 'units.parse_bytes'))));

// ---- networking ------------------------------------------------------------------
export function parseIP(s) {
  if (s.includes(':')) {
    let text = s;
    const zone = text.indexOf('%');
    if (zone >= 0) text = text.slice(0, zone);
    const halves = text.split('::');
    if (halves.length > 2) return null;
    const parsePart = (part) => {
      if (part === '') return [];
      const groups = [];
      for (const piece of part.split(':')) {
        if (piece.includes('.')) {
          const v4 = parseIP(piece);
          if (!v4 || v4.bits !== 32) return null;
          groups.push(Number(v4.value >> 16n), Number(v4.value & 0xffffn));
        } else {
          if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null;
          groups.push(parseInt(piece, 16));
        }
      }
      return groups;
    };
    const left = parsePart(halves[0]);
    const right = halves.length === 2 ? parsePart(halves[1]) : [];
    if (!left || !right) return null;
    let groups;
    if (halves.length === 2) {
      if (left.length + right.length > 7) return null;
      groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
    } else {
      if (left.length !== 8) return null;
      groups = left;
    }
    let value = 0n;
    for (const g of groups) value = (value << 16n) | BigInt(g);
    return { value, bits: 128 };
  }
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]*)$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(part);
  }
  return { value, bits: 32 };
}
export function formatIP(value, bits) {
  if (bits === 32) {
    return [24, 16, 8, 0].map((shift) => String((value >> BigInt(shift)) & 255n)).join('.');
  }
  const groups = [];
  for (let i = 7; i >= 0; i--) groups.push(Number((value >> BigInt(i * 16)) & 0xffffn));
  // longest run of zeros (length >= 2) becomes ::
  let bestStart = -1, bestLen = 0, runStart = -1, runLen = 0;
  groups.forEach((g, i) => {
    if (g === 0) { if (runStart < 0) { runStart = i; runLen = 1; } else runLen++; }
    else { runStart = -1; runLen = 0; }
    if (runLen > bestLen) { bestLen = runLen; bestStart = runStart; }
  });
  const hex = groups.map((g) => g.toString(16));
  if (bestLen < 2) return hex.join(':');
  const left = hex.slice(0, bestStart).join(':');
  const right = hex.slice(bestStart + bestLen).join(':');
  return left + '::' + right;
}
export function parseCIDR(s) {
  const slash = s.lastIndexOf('/');
  if (slash < 0) return null;
  const ip = parseIP(s.slice(0, slash));
  const prefixText = s.slice(slash + 1);
  if (!ip || !/^[0-9]+$/.test(prefixText)) return null;
  const prefix = Number(prefixText);
  if (prefix > ip.bits) return null;
  const hostBits = BigInt(ip.bits - prefix);
  const network = hostBits === 0n ? ip.value : (ip.value >> hostBits) << hostBits;
  return { network, prefix, bits: ip.bits };
}
const cidrText = (c) => formatIP(c.network, c.bits) + '/' + c.prefix;
function cidrContains(cidr, ipValue, ipBits) {
  if (cidr.bits !== ipBits) return false;
  const hostBits = BigInt(cidr.bits - cidr.prefix);
  if (hostBits === 0n) return cidr.network === ipValue;
  return (ipValue >> hostBits) === (cidr.network >> hostBits);
}
def('net.cidr_is_valid', 1, (args) => parseCIDR(needStr('net.cidr_is_valid', args, 0)) !== null);
def('net.cidr_contains', 2, (args) => {
  const cidr = parseCIDR(needStr('net.cidr_contains', args, 0));
  if (!cidr) throw builtinErr('net.cidr_contains: invalid CIDR');
  const other = needStr('net.cidr_contains', args, 1);
  if (other.includes('/')) {
    const sub = parseCIDR(other);
    if (!sub) throw builtinErr('net.cidr_contains: invalid CIDR');
    return sub.prefix >= cidr.prefix && cidrContains(cidr, sub.network, sub.bits);
  }
  const ip = parseIP(other);
  if (!ip) throw builtinErr('net.cidr_contains: invalid IP');
  return cidrContains(cidr, ip.value, ip.bits);
});
def('net.cidr_intersects', 2, (args) => {
  const a = parseCIDR(needStr('net.cidr_intersects', args, 0));
  const b = parseCIDR(needStr('net.cidr_intersects', args, 1));
  if (!a || !b) throw builtinErr('net.cidr_intersects: invalid CIDR');
  if (a.bits !== b.bits) return false;
  const [small, big] = a.prefix <= b.prefix ? [a, b] : [b, a];
  return cidrContains(small, big.network, big.bits);
});
def('net.cidr_contains_matches', 2, (args) => {
  const cidrs = need('net.cidr_contains_matches', args, 0, ['array', 'set']);
  const ips = need('net.cidr_contains_matches', args, 1, ['array', 'set']);
  const cidrList = (Array.isArray(cidrs) ? cidrs : cidrs.elems).map((c) => {
    if (typeof c !== 'string' || !parseCIDR(c)) throw builtinErr('net.cidr_contains_matches: invalid CIDR');
    return [c, parseCIDR(c)];
  });
  const ipList = Array.isArray(ips) ? ips : ips.elems;
  const out = [];
  for (const [cidrStr, cidr] of cidrList) {
    for (const ipStr of ipList) {
      if (typeof ipStr !== 'string') continue;
      const ip = parseIP(ipStr);
      if (ip && cidrContains(cidr, ip.value, ip.bits)) out.push([cidrStr, ipStr]);
    }
  }
  return setOf(out);
});
def('net.cidr_expand', 1, (args) => {
  const cidr = parseCIDR(needStr('net.cidr_expand', args, 0));
  if (!cidr) throw builtinErr('net.cidr_expand: invalid CIDR');
  const count = 2n ** BigInt(cidr.bits - cidr.prefix);
  if (count > 65536n) throw builtinErr('net.cidr_expand: range too large');
  const out = [];
  for (let i = 0n; i < count; i++) out.push(formatIP(cidr.network + i, cidr.bits));
  return setOf(out);
});
def('net.cidr_merge', 1, (args) => {
  const xs = need('net.cidr_merge', args, 0, ['array', 'set']);
  let cidrs = (Array.isArray(xs) ? xs : xs.elems).map((c) => {
    if (typeof c !== 'string' || !parseCIDR(c)) throw builtinErr('net.cidr_merge: invalid CIDR');
    return parseCIDR(c);
  });
  let changed = true;
  while (changed) {
    changed = false;
    // drop contained
    cidrs = cidrs.filter((c, i) => !cidrs.some((d, j) => i !== j && d.bits === c.bits &&
      d.prefix <= c.prefix && cidrContains(d, c.network, c.bits) &&
      (d.prefix < c.prefix || j < i)));
    // merge siblings
    outer: for (let i = 0; i < cidrs.length; i++) {
      for (let j = i + 1; j < cidrs.length; j++) {
        const a = cidrs[i], b = cidrs[j];
        if (a.bits === b.bits && a.prefix === b.prefix && a.prefix > 0) {
          const parentPrefix = a.prefix - 1;
          const hostBits = BigInt(a.bits - parentPrefix);
          const parent = (a.network >> hostBits) << hostBits;
          if (((b.network >> hostBits) << hostBits) === parent && a.network !== b.network) {
            cidrs = cidrs.filter((_, k) => k !== i && k !== j);
            cidrs.push({ network: parent, prefix: parentPrefix, bits: a.bits });
            changed = true;
            break outer;
          }
        }
      }
    }
  }
  return setOf(cidrs.map(cidrText));
});

