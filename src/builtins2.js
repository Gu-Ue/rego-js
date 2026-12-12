// Builtin library, wider families: encoding, URLs, regex, glob, semver,
// units and networking.
import {
  Num, SetV, objOf, setOf, typeName,
  quoteString, codePoints, utf8Encode, utf8Decode, entriesOf,
  builtinErr, evalTypeErr, decimalOf, mulNums, truncNum,
} from './value.js';
import { def, need, needStr, needObj, needInt, numOf } from './builtins.js';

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
  const input = text.replace(/[\r\n]/g, '');
  const clean = input.replace(/=+$/, '');
  const padding = input.length - clean.length;
  const invalid = (at) => builtinErr(`${name}: illegal base64 data at input byte ${at}`);
  if (padding > 2 || ((padding || alphabet === B64) && input.length % 4 !== 0)) {
    throw invalid(clean.length - clean.length % 4);
  }
  const bytes = [];
  let acc = 0, bits = 0;
  for (const ch of clean) {
    const v = alphabet.indexOf(ch);
    if (v < 0) throw invalid(clean.indexOf(ch));
    acc = (acc << 6) | v;
    bits += 6;
    if (bits >= 8) { bits -= 8; bytes.push((acc >> bits) & 255); }
  }
  if (clean.length % 4 === 1) throw invalid(clean.length - 1);
  return bytes;
}
export const base64UrlDecodeBytes = (s) => b64Decode(s, B64URL, 'base64url.decode');
def('base64.encode', 1, (args) => b64Encode(utf8Encode(needStr('base64.encode', args, 0)), B64, true));
def('base64.decode', 1, (args) => utf8Decode(b64Decode(needStr('base64.decode', args, 0), B64, 'base64.decode')));
def('base64.is_valid', 1, (args) => {
  const s = needStr('base64.is_valid', args, 0);
  try { b64Decode(s, B64, 'base64.is_valid'); return true; } catch { return false; }
});
def('base64url.encode', 1, (args) => b64Encode(utf8Encode(needStr('base64url.encode', args, 0)), B64URL, true));
def('base64url.encode_no_pad', 1, (args) => b64Encode(utf8Encode(needStr('base64url.encode_no_pad', args, 0)), B64URL, false));
def('base64url.decode', 1, (args) => utf8Decode(base64UrlDecodeBytes(needStr('base64url.decode', args, 0))));
def('hex.encode', 1, (args) => utf8Encode(needStr('hex.encode', args, 0))
  .map((b) => b.toString(16).padStart(2, '0')).join(''));
def('hex.decode', 1, (args) => {
  const s = needStr('hex.decode', args, 0);
  const bad = /[^0-9a-fA-F]/.exec(s);
  if (bad) {
    const code = bad[0].charCodeAt(0).toString(16).toUpperCase().padStart(4, '0');
    throw builtinErr(`hex.decode: encoding/hex: invalid byte: U+${code} '${bad[0]}'`);
  }
  if (s.length % 2) throw builtinErr('hex.decode: encoding/hex: odd length hex string');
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
function queryUnescape(s, name, plus = true) {
  const bytes = [];
  for (let i = 0; i < s.length; i++) {
    if (plus && s[i] === '+') bytes.push(32);
    else if (s[i] === '%') {
      const hex = s.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) throw builtinErr(`${name}: invalid URL escape`);
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      const ch = String.fromCodePoint(s.codePointAt(i));
      bytes.push(...utf8Encode(ch));
      i += ch.length - 1;
    }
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
    const values = Array.isArray(v) ? v : v instanceof SetV ? v.elems : [v];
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
    if (s.includes(';')) throw builtinErr('urlquery.decode_object: invalid semicolon separator in query');
    for (const pair of s.split('&')) {
      if (!pair) continue;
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
  const error = (reason) => { throw builtinErr(`uri.parse: parse ${quoteString(s)}: ${reason}`); };
  if (/[\x00-\x1f\x7f]/.test(s)) error('net/url: invalid control character in URL');
  const [, scheme, authority = '', raw, query, fragment] =
    /^(?:([A-Za-z][\w+.\-]*):)?(?:\/\/([^/?#]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/s.exec(s);
  if (!scheme && raw.split('/')[0].includes(':')) error('first path segment in URL cannot contain colon');
  const at = authority.lastIndexOf('@');
  const user = authority.slice(0, at + 1);
  if (/[^a-z0-9_.:!$&'()*+,;=@%~-]/i.test(user)) error('net/url: invalid userinfo');
  const host = authority.slice(at + 1);
  if (/[\s<>"\\]/.test(host)) error('invalid character in host name');
  const escape = /%(?!25|[89a-f][0-9a-f]).{0,2}/i.exec(host);
  if (escape) error('invalid URL escape ' + quoteString(escape[0]));
  const bracketed = host.startsWith('[');
  const close = host.lastIndexOf(']');
  if (bracketed && close < 0) error("missing ']' in host");
  const colon = bracketed ? close + 1 : host.lastIndexOf(':');
  const port = colon < 0 ? '' : host.slice(colon);
  if (port && !/^:\d*$/.test(port)) error('invalid port ' + quoteString(port) + ' after host');
  const unescape = (part) => queryUnescape(part, 'uri.parse', false);
  const hostname = bracketed ? host.slice(1, close) : colon < 0 ? host : host.slice(0, colon);
  const path = scheme && !authority && !raw.startsWith('/') ? '' : unescape(raw);
  const rawPath = /%2f/i.test(raw) ? raw : path;
  return objOf([
    ['scheme', scheme?.toLowerCase()], ['hostname', unescape(hostname)], ['port', port.slice(1)],
    ['path', path], ['raw_path', rawPath], ['raw_query', query], ['fragment', fragment && unescape(fragment)],
  ].filter(([, value]) => value));
}
def('uri.parse', 1, (args) => parseURI(needStr('uri.parse', args, 0)));
def('uri.is_valid', 1, (args) => {
  const s = needStr('uri.is_valid', args, 0);
  try { parseURI(s); return s !== ''; } catch { return false; }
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
// The glob subset consists of concatenated atoms with optional repetition.
// A plus is one mandatory atom followed by a star.
function regexAtoms(pattern) {
  const atoms = [];
  const source = pattern.replace(/^\^/, '').replace(/(?<!\\)\$$/, '');
  for (const match of source.matchAll(/\\.|\[(?:\\.|[^\]\\])*\]|./gsu)) {
    const [token] = match;
    if (token === ']') {
      throw builtinErr(`regex.globs_match: input:${pattern}, pos:${match.index + 1}, set-close ']' with no preceding '[': the input provided is invalid`);
    }
    if (['*', '+', '?'].includes(token)) {
      const prev = atoms.at(-1);
      if (!prev || prev.optional) throw builtinErr('regex.globs_match: invalid repetition');
      if (token === '+') atoms.push({ ...prev });
      atoms.at(-1).optional = true;
      atoms.at(-1).repeat = token !== '?';
    } else {
      atoms.push({ test: compileRegex(token, 'regex.globs_match') });
    }
  }
  return atoms;
}
def('regex.globs_match', 2, (args) => {
  const a = needStr('regex.globs_match', args, 0), b = needStr('regex.globs_match', args, 1);
  const left = regexAtoms(a), right = regexAtoms(b);
  // For literal ranges, test their boundaries and one rune on either side.
  const alphabet = new Set(['0', 'a', 'A', '_', ' ', '\n', '\t', '\0']);
  for (const ch of a + b) {
    const n = ch.codePointAt(0);
    alphabet.add(ch);
    if (n) alphabet.add(String.fromCodePoint(n - 1));
    if (n < 0x10ffff) alphabet.add(String.fromCodePoint(n + 1));
  }
  const chars = [...alphabet];
  const pending = [[0, 0]], seen = new Set();
  while (pending.length) {
    const [i, j] = pending.pop();
    const id = i * (right.length + 1) + j;
    if (seen.has(id)) continue;
    seen.add(id);
    const x = left[i], y = right[j];
    if (!x && !y) return true;
    if (x?.optional) pending.push([i + 1, j]);
    if (y?.optional) pending.push([i, j + 1]);
    if (x && y && chars.some((ch) => x.test.test(ch) && y.test.test(ch))) {
      pending.push([x.repeat ? i : i + 1, y.repeat ? j : j + 1]);
    }
  }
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
        if (i >= pattern.length) throw builtinErr('unclosed character class');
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
  if (typeof s !== 'string') return null;
  const m = /^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(s);
  if (!m) return null;
  if (m[4]?.split('.').some((id) => !id || /^0[0-9]+$/.test(id))) return null;
  if (m[5]?.split('.').includes('')) return null;
  return { core: [BigInt(m[1]), BigInt(m[2]), BigInt(m[3])], pre: m[4] ? m[4].split('.') : null };
}
def('semver.is_valid', 1, (args) => parseSemver(args[0]) !== null);
def('semver.compare', 2, (args) => {
  const a = parseSemver(needStr('semver.compare', args, 0));
  const b = parseSemver(needStr('semver.compare', args, 1));
  if (!a || !b) {
    const i = a ? 1 : 0;
    throw builtinErr(`semver.compare: operand ${i + 1}: string ${quoteString(args[i])} is not a valid SemVer`);
  }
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
function parseUnits(s, name) {
  const bytes = name === 'units.parse_bytes';
  const label = bytes ? 'byte amount' : 'amount';
  if (/\s/.test(s)) throw builtinErr(name + ': spaces not allowed in resource strings');
  const text = s.replace(/^"(.*)"$/, '$1');
  if (!/^[+-]?[\d.]/.test(text)) throw builtinErr(name + ': no ' + label + ' provided');
  const match = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)([a-zA-Z]*)$/.exec(text);
  if (!match) throw builtinErr(name + ': could not parse ' + label + ' to a number');
  const amount = new Num(match[1]);
  const { coeff, exp } = decimalOf(amount);
  if (Math.abs(exp + coeff.toString().length - 1) > 30102) throw builtinErr(name + ': exponent too large');
  const suffix = match[2];
  const unit = suffix.toLowerCase().replace(/b$/, '');
  let factor = 1n;
  if (unit && !/^bytes?$/.test(unit)) {
    if (!/^[kmgtpe]i?$/.test(unit)) throw builtinErr(name + ': unknown unit ' + quoteString(suffix));
    const power = BigInt('kmgtpe'.indexOf(unit[0]) + 1);
    factor = (unit.endsWith('i') ? 1024n : 1000n) ** power;
  }
  const result = mulNums(amount, !bytes && suffix === 'm' ? new Num('0.001') : numOf(factor));
  return bytes ? truncNum(result) : result;
}
for (const name of ['units.parse', 'units.parse_bytes']) {
  def(name, 1, (args) => parseUnits(needStr(name, args, 0), name));
}

// ---- networking ------------------------------------------------------------------
export function parseIP(s) {
  if (s.includes(':')) {
    const text = s;
    if (text.includes('%') || /\..*:/.test(text)) return null;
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
  if (ip.bits === 128 && prefix >= 96 && network >> 32n === 0xffffn) {
    return { network: network & 0xffffffffn, prefix: prefix - 96, bits: 32 };
  }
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
function requireCIDR(name, s) {
  const cidr = parseCIDR(s);
  if (!cidr) throw builtinErr(name + ': invalid CIDR address: ' + s);
  return cidr;
}
function containsAddress(name, cidr, other) {
  if (other.includes('/')) {
    const sub = requireCIDR(name, other);
    return sub.prefix >= cidr.prefix && cidrContains(cidr, sub.network, sub.bits);
  }
  const ip = parseIP(other);
  if (!ip) throw builtinErr(name + ': invalid IP address: ' + other);
  if (ip.bits === 128 && ip.value >> 32n === 0xffffn) return cidrContains(cidr, ip.value & 0xffffffffn, 32);
  return cidrContains(cidr, ip.value, ip.bits);
}
def('net.cidr_contains', 2, (args) => {
  const name = 'net.cidr_contains';
  return containsAddress(name, requireCIDR(name, needStr(name, args, 0)), needStr(name, args, 1));
});
def('net.cidr_intersects', 2, (args) => {
  const name = 'net.cidr_intersects';
  const a = requireCIDR(name, needStr(name, args, 0));
  const b = requireCIDR(name, needStr(name, args, 1));
  if (a.bits !== b.bits) return false;
  const [small, big] = a.prefix <= b.prefix ? [a, b] : [b, a];
  return cidrContains(small, big.network, big.bits);
});
def('net.cidr_contains_matches', 2, (args) => {
  const name = 'net.cidr_contains_matches';
  const [cidrs, ips] = args.map((_, i) => {
    const value = need(name, args, i, ['string', 'array', 'set', 'object']);
    const entries = typeof value === 'string' ? [[value, value]] : entriesOf(value);
    return entries.map(([key, item]) => {
      const address = Array.isArray(item) ? item[0] : item;
      if (typeof address !== 'string') {
        throw builtinErr(`${name}: operand ${i + 1}: element must be string or non-empty array`);
      }
      return [key, i === 0 ? requireCIDR(name, address) : address];
    });
  });
  const out = [];
  for (const [k, cidr] of cidrs) {
    for (const [j, ip] of ips) {
      if (containsAddress(name, cidr, ip)) out.push([k, j]);
    }
  }
  return setOf(out);
});
def('net.cidr_expand', 1, (args) => {
  const cidr = requireCIDR('net.cidr_expand', needStr('net.cidr_expand', args, 0));
  const count = 2n ** BigInt(cidr.bits - cidr.prefix);
  if (count > 65536n) throw builtinErr('net.cidr_expand: range too large');
  const out = [];
  for (let i = 0n; i < count; i++) out.push(formatIP(cidr.network + i, cidr.bits));
  return setOf(out);
});
def('net.cidr_merge', 1, (args) => {
  const xs = need('net.cidr_merge', args, 0, ['array', 'set']);
  let cidrs = (Array.isArray(xs) ? xs : xs.elems).map((c) => {
    if (typeof c !== 'string') throw builtinErr('net.cidr_merge: invalid CIDR');
    if (!c.includes('/')) {
      const ip = parseIP(c);
      if (ip?.bits === 128) throw builtinErr('net.cidr_merge: IPv6 invalid: needs prefix length');
      if (ip) {
        const first = Number(ip.value >> 24n);
        c += first < 128 ? '/8' : first < 192 ? '/16' : '/24';
      }
    }
    return requireCIDR('net.cidr_merge', c);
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

