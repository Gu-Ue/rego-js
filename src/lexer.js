// Lexer for Rego v1. Tokens: {type, value, text, start, end, line, col, nl}
// type: punct | keyword | ident | number | string | template | eof
import { Num, parseErr } from './value.js';

export const KEYWORDS = new Set([
  'as', 'contains', 'default', 'else', 'every', 'false', 'if', 'import', 'in',
  'not', 'null', 'package', 'some', 'true', 'with',
]);
const PUNCT2 = [':=', '==', '!=', '<=', '>='];
const PUNCT1 = '=<>+-*/%&|{}[]().,;:';

function decodeString(raw, line, col) {
  // raw includes the surrounding quotes
  let out = '';
  let i = 1;
  const end = raw.length - 1;
  while (i < end) {
    const ch = raw[i++];
    if (ch !== '\\') { out += ch; continue; }
    const e = raw[i++];
    const map = { '"': '"', '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
    if (e === 'u') {
      const hex = raw.slice(i, i + 4);
      if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw parseErr(`illegal escape sequence at ${line}:${col}`);
      i += 4;
      let code = parseInt(hex, 16);
      if (code >= 0xd800 && code <= 0xdbff && raw[i] === '\\' && raw[i + 1] === 'u') {
        const hex2 = raw.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex2)) {
          const lo = parseInt(hex2, 16);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            i += 6;
            out += String.fromCodePoint(0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00));
            continue;
          }
        }
      }
      if (code >= 0xd800 && code <= 0xdfff) out += '�';
      else out += String.fromCharCode(code);
    } else if (e in map) out += map[e];
    else throw parseErr(`illegal escape sequence \\${e} at ${line}:${col}`);
  }
  return out;
}

// Scan a template string starting at text[start] === '$'.
// Returns {parts: [{str} | {expr: sourceText}], end} where end is past the quote.
// $"...{expr}..." with \{ as a literal brace; $`...` raw multiline.
function scanTemplate(text, start, line, col) {
  const quote = text[start + 1];
  const raw = quote === '`';
  const parts = [];
  let buf = '';
  let i = start + 2;
  const flush = () => { if (buf !== '') { parts.push({ str: buf }); buf = ''; } };
  for (;;) {
    if (i >= text.length) throw parseErr(`unterminated template string at ${line}:${col}`);
    const ch = text[i];
    if (ch === quote) { i++; break; }
    if (!raw && ch === '\n') throw parseErr(`unterminated template string at ${line}:${col}`);
    if (ch === '\\' && text[i + 1] === '{') { buf += '{'; i += 2; continue; }
    if (!raw && ch === '\\') {
      // decode one escape by reusing string decoding on a fragment
      let j = i + 1;
      if (text[j] === 'u') j += 5; else j += 1;
      if (/^\\u[dD][89aAbB][0-9a-fA-F]{2}\\u[dD][c-fC-F]/.test(text.slice(i, i+12))) j += 6;
      buf += decodeString('"' + text.slice(i, j) + '"', line, col);
      i = j;
      continue;
    }
    if (ch === '{') {
      flush();
      // scan the expression with brace depth, skipping strings/raw strings
      let depth = 1;
      let j = i + 1;
      const exprStart = j;
      while (j < text.length && depth > 0) {
        const c = text[j];
        if (c === '"' || c === '`') {
          j++;
          while (j < text.length && text[j] !== c) { if (c === '"' && text[j] === '\\') j++; j++; }
          j++;
          continue;
        }
        if (c === '{') depth++;
        else if (c === '}') { depth--; if (depth === 0) break; }
        j++;
      }
      if (depth !== 0) throw parseErr(`unterminated template interpolation at ${line}:${col}`);
      parts.push({ expr: text.slice(exprStart, j) });
      i = j + 1;
      continue;
    }
    buf += ch;
    i++;
  }
  flush();
  return { parts, end: i, multiline: raw };
}

export function tokenize(text) {
  const tokens = [];
  const comments = [];
  let i = 0, line = 1, lineStart = 0;
  let pendingNl = false;
  const col = () => i - lineStart + 1;
  const push = (type, value, start, tokLine, tokCol) => {
    tokens.push({
      type, value, text: text.slice(start, i), start, end: i,
      line: tokLine, col: tokCol, nl: pendingNl && tokens.length > 0,
    });
    pendingNl = false;
  };
  while (i < text.length) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t' || ch === '\r') { i++; continue; }
    if (ch === '\n') { i++; line++; lineStart = i; pendingNl = true; continue; }
    if (ch === '#') {
      const start = i, tokLine = line, tokCol = col();
      while (i < text.length && text[i] !== '\n') i++;
      comments.push({ text: text.slice(start, i), line: tokLine, col: tokCol });
      continue;
    }
    const start = i, tokLine = line, tokCol = col();
    if (/[A-Za-z_]/.test(ch)) {
      while (i < text.length && /[A-Za-z0-9_]/.test(text[i])) i++;
      const word = text.slice(start, i);
      push(KEYWORDS.has(word) ? 'keyword' : 'ident', word, start, tokLine, tokCol);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(text[i + 1] ?? ''))) {
      const m = /^(?:[0-9]+(?:\.[0-9]+)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?/.exec(text.slice(i));
      i += m[0].length;
      // A number directly followed by a letter/dot-digit is a parse error in OPA.
      if (/^0[0-9]/.test(m[0]) || (i < text.length && /[A-Za-z_]/.test(text[i]))) {
        throw parseErr(`illegal number format at ${tokLine}:${tokCol}`);
      }
      push('number', new Num(ch === '.' ? '0' + m[0] : m[0]), start, tokLine, tokCol);
      continue;
    }
    if (ch === '"') {
      i++;
      for (;;) {
        if (i >= text.length || text[i] === '\n') throw parseErr(`unterminated string at ${tokLine}:${tokCol}`);
        if (text[i] === '\\') { i += 2; continue; }
        if (text[i] === '"') { i++; break; }
        i++;
      }
      push('string', decodeString(text.slice(start, i), tokLine, tokCol), start, tokLine, tokCol);
      continue;
    }
    if (ch === '`') {
      i++;
      const contentStart = i;
      while (i < text.length && text[i] !== '`') {
        if (text[i] === '\n') { line++; i++; lineStart = i; pendingNl = true; }
        else i++;
      }
      if (i >= text.length) throw parseErr(`unterminated raw string at ${tokLine}:${tokCol}`);
      const value = text.slice(contentStart, i);
      i++;
      push('string', value, start, tokLine, tokCol);
      continue;
    }
    if (ch === '$' && (text[i + 1] === '"' || text[i + 1] === '`')) {
      const scanned = scanTemplate(text, i, tokLine, tokCol);
      const rawText = text.slice(start, scanned.end);
      // account for newlines inside a raw template
      for (let j = start; j < scanned.end; j++) {
        if (text[j] === '\n') { line++; lineStart = j + 1; pendingNl = true; }
      }
      i = scanned.end;
      tokens.push({
        type: 'template', value: scanned, text: rawText, start, end: i,
        line: tokLine, col: tokCol, nl: pendingNl && tokens.length > 0,
      });
      pendingNl = false;
      continue;
    }
    const two = text.slice(i, i + 2);
    if (PUNCT2.includes(two)) { i += 2; push('punct', two, start, tokLine, tokCol); continue; }
    if (PUNCT1.includes(ch)) { i++; push('punct', ch, start, tokLine, tokCol); continue; }
    throw parseErr(`illegal token ${JSON.stringify(ch)} at ${tokLine}:${tokCol}`);
  }
  tokens.push({ type: 'eof', value: null, text: '', start: i, end: i, line, col: col(), nl: pendingNl });
  return { tokens, comments };
}
