// Builtin library, core families. A builtin fn(args) returns a value, or
// UNDEF for an undefined result, or throws a RegoError (eval_type_error for
// operand type errors, eval_builtin_error otherwise). Relation builtins
// return an array of result values, each yielded in turn.
import {
  Num, Obj, SetV, UNDEF, objOf, setOf, emptyObj, emptySet, typeName, keyOf,
  equal, compare, textOf, quoteString, codePoints,
  addNums, mulNums, divNums, remNums, isIntegerNum, numToBigInt, numToFloat,
  numFromBigInt, truncNum, floorNum, ceilNum, decimalOf,
  lookupValue, entriesOf, parseJSON, utf8Encode, builtinErr, evalTypeErr,
} from './value.js';

export const BUILTINS = new Map();
export function def(name, arity, fn, opts = {}) {
  BUILTINS.set(name, { name, arity, fn, relation: !!opts.relation, variadic: !!opts.variadic });
}
export function operandError(name, index, expected, got) {
  return evalTypeErr(`${name}: operand ${index + 1} must be ${expected} but got ${typeName(got)}`);
}
export function need(name, args, index, types) {
  const v = args[index];
  const list = Array.isArray(types) ? types : [types];
  if (!list.includes(typeName(v))) {
    const expected = list.length === 1 ? list[0] : 'one of {' + list.join(', ') + '}';
    throw operandError(name, index, expected, v);
  }
  return v;
}
export const needNum = (name, args, i) => need(name, args, i, 'number');
export const needStr = (name, args, i) => need(name, args, i, 'string');
export const needArr = (name, args, i) => need(name, args, i, 'array');
export const needObj = (name, args, i) => need(name, args, i, 'object');
export function needInt(name, args, i) {
  const v = needNum(name, args, i);
  if (!isIntegerNum(v)) throw evalTypeErr(`${name}: operand ${i + 1} must be integer number but got floating-point number`);
  return numToBigInt(v);
}
export const numOf = (x) => (typeof x === 'bigint' ? numFromBigInt(x) : new Num(String(x)));

// ---- comparison and arithmetic ---------------------------------------------
def('equal', 2, ([a, b]) => equal(a, b));
def('neq', 2, ([a, b]) => !equal(a, b));
def('lt', 2, ([a, b]) => compare(a, b) < 0);
def('lte', 2, ([a, b]) => compare(a, b) <= 0);
def('gt', 2, ([a, b]) => compare(a, b) > 0);
def('gte', 2, ([a, b]) => compare(a, b) >= 0);

def('plus', 2, (args) => addNums(needNum('plus', args, 0), needNum('plus', args, 1)));
def('minus', 2, (args) => {
  const a = need('minus', args, 0, ['number', 'set']);
  if (a instanceof SetV) {
    const b = need('minus', args, 1, 'set');
    return setOf(a.elems.filter((e) => !b.keys.has(keyOf(e))));
  }
  return addNums(a, needNum('minus', args, 1), true);
});
def('mul', 2, (args) => mulNums(needNum('mul', args, 0), needNum('mul', args, 1)));
def('div', 2, (args) => divNums(needNum('div', args, 0), needNum('div', args, 1)));
def('rem', 2, (args) => remNums(needNum('rem', args, 0), needNum('rem', args, 1)));
def('abs', 1, (args) => {
  const n = needNum('abs', args, 0);
  return decimalOf(n).sign < 0 ? addNums(new Num('0'), n, true) : n;
});
def('ceil', 1, (args) => ceilNum(needNum('ceil', args, 0)));
def('floor', 1, (args) => floorNum(needNum('floor', args, 0)));
def('round', 1, (args) => {
  const n = needNum('round', args, 0);
  return truncNum(addNums(n, new Num('0.5'), decimalOf(n).sign < 0));
});

function rangeValues(name, start, stop, step) {
  const out = [];
  if (step === 0n) throw builtinErr(`${name}: step must not be zero`);
  if ((stop > start && step < 0n) || (stop < start && step > 0n)) return out;
  for (let x = start; step > 0n ? x <= stop : x >= stop; x += step) {
    out.push(numFromBigInt(x));
    if (out.length > 1000000) throw builtinErr(`${name}: range too large`);
  }
  return out;
}
def('numbers.range', 2, (args) => {
  const a = needInt('numbers.range', args, 0), b = needInt('numbers.range', args, 1);
  return rangeValues('numbers.range', a, b, a <= b ? 1n : -1n);
});
def('numbers.range_step', 3, (args) => {
  const name = 'numbers.range_step';
  const start = needInt(name, args, 0), stop = needInt(name, args, 1), step = needInt(name, args, 2);
  if (step <= 0n) throw builtinErr(`${name}: step must be a positive integer`);
  return rangeValues(name, start, stop, start <= stop ? step : -step);
});

def('to_number', 1, (args) => {
  const v = args[0];
  if (v instanceof Num) return v;
  if (v === null) return new Num('0');
  if (typeof v === 'boolean') return new Num(v ? '1' : '0');
  if (typeof v === 'string') {
    if (/^[+-]*(?:inf(?:inity)?|nan)$/i.test(v)) throw operandError('to_number', 0, 'valid number string', v);
    if (/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(v)) {
      if (Number.isFinite(Number(v))) return new Num(v);
      throw builtinErr(`to_number: strconv.ParseFloat: parsing ${quoteString(v)}: value out of range`);
    }
    throw builtinErr(`to_number: strconv.ParseFloat: parsing ${quoteString(v)}: invalid syntax`);
  }
  throw operandError('to_number', 0, 'one of {null, boolean, number, string}', v);
});
def('format_int', 2, (args) => {
  const x = needNum('format_int', args, 0);
  const base = needNum('format_int', args, 1).text;
  if (!['2', '8', '10', '16'].includes(base)) {
    throw evalTypeErr('format_int: operand 2 must be one of {2, 8, 10, 16}');
  }
  return numToBigInt(truncNum(x)).toString(Number(base));
});

// bits over arbitrary-precision integers
const bits2 = (name, f) => def(name, 2, (args) => numOf(f(needInt(name, args, 0), needInt(name, args, 1))));
bits2('bits.and', (a, b) => a & b);
bits2('bits.or', (a, b) => a | b);
bits2('bits.xor', (a, b) => a ^ b);
def('bits.negate', 1, (args) => numOf(~needInt('bits.negate', args, 0)));
for (const name of ['bits.lsh', 'bits.rsh']) {
  bits2(name, (a, b) => {
    if (b < 0n) throw evalTypeErr(name + ': operand 2 must be an unsigned integer number but got a negative integer');
    if (b > 100000n) throw builtinErr(name + ': shift out of range');
    return name === 'bits.lsh' ? a << b : a >> b;
  });
}

// ---- collections -------------------------------------------------------------
def('count', 1, (args) => {
  const v = need('count', args, 0, ['array', 'object', 'set', 'string']);
  if (typeof v === 'string') return numOf(codePoints(v).length);
  if (Array.isArray(v)) return numOf(v.length);
  if (v instanceof Obj) return numOf(v.pairs.length);
  return numOf(v.elems.length);
});
function numList(name, v) {
  const items = Array.isArray(v) ? v : v instanceof SetV ? v.elems : null;
  if (!items) throw operandError(name, 0, 'one of {array, set}', v);
  for (const el of items) if (!(el instanceof Num)) {
    throw evalTypeErr(`${name}: operand 1 must be array of numbers but got element of type ${typeName(el)}`);
  }
  return items;
}
def('sum', 1, (args) => numList('sum', args[0]).reduce((a, b) => addNums(a, b), new Num('0')));
def('product', 1, (args) => numList('product', args[0]).reduce((a, b) => mulNums(a, b), new Num('1')));
function minMax(name, isMax) {
  def(name, 1, (args) => {
    const v = need(name, args, 0, ['array', 'set']);
    const items = Array.isArray(v) ? v : v.elems;
    if (items.length === 0) return UNDEF;
    return items.reduce((best, el) => (isMax ? compare(el, best) > 0 : compare(el, best) < 0) ? el : best);
  });
}
minMax('max', true);
minMax('min', false);
def('sort', 1, (args) => {
  const v = need('sort', args, 0, ['array', 'set']);
  return [...(Array.isArray(v) ? v : v.elems)].sort(compare);
});
def('sort_by', 2, (args) => {
  const xs = needArr('sort_by', args, 0);
  const key = args[1];
  const keyOfEl = (el) => {
    const k = lookupValue(el, key);
    return k === UNDEF ? null : k;
  };
  return [...xs].sort((a, b) => compare(keyOfEl(a), keyOfEl(b)) || compare(a, b));
});
def('all', 1, (args) => {
  const v = need('all', args, 0, ['array', 'set']);
  const items = Array.isArray(v) ? v : v.elems;
  for (const el of items) if (typeof el !== 'boolean') throw operandError('all', 0, 'array of booleans', el);
  return items.every(Boolean);
});
def('any', 1, (args) => {
  const v = need('any', args, 0, ['array', 'set']);
  const items = Array.isArray(v) ? v : v.elems;
  for (const el of items) if (typeof el !== 'boolean') throw operandError('any', 0, 'array of booleans', el);
  return items.some(Boolean);
});

def('array.concat', 2, (args) => [...needArr('array.concat', args, 0), ...needArr('array.concat', args, 1)]);
def('array.slice', 3, (args) => {
  const xs = needArr('array.slice', args, 0);
  let start = Number(needInt('array.slice', args, 1));
  let end = Number(needInt('array.slice', args, 2));
  start = Math.max(0, Math.min(start, xs.length));
  end = Math.max(start, Math.min(end, xs.length));
  return xs.slice(start, end);
});
def('array.reverse', 1, (args) => [...needArr('array.reverse', args, 0)].reverse());
def('array.flatten', 1, (args) => needArr('array.flatten', args, 0).flat());

def('and', 2, (args) => {
  const a = need('and', args, 0, 'set'), b = need('and', args, 1, 'set');
  return setOf(a.elems.filter((e) => b.keys.has(keyOf(e))));
});
def('or', 2, (args) => {
  const a = need('or', args, 0, 'set'), b = need('or', args, 1, 'set');
  return setOf([...a.elems, ...b.elems]);
});
def('intersection', 1, (args) => {
  const sets = need('intersection', args, 0, 'set').elems;
  for (const s of sets) if (!(s instanceof SetV)) throw operandError('intersection', 0, 'set of sets', s);
  if (sets.length === 0) return emptySet();
  return setOf(sets[0].elems.filter((e) => sets.every((s) => s.keys.has(keyOf(e)))));
});
def('union', 1, (args) => {
  const sets = need('union', args, 0, 'set').elems;
  const out = [];
  for (const s of sets) {
    if (!(s instanceof SetV)) throw operandError('union', 0, 'set of sets', s);
    out.push(...s.elems);
  }
  return setOf(out);
});

// ---- objects -----------------------------------------------------------------
def('object.get', 3, (args) => {
  const obj = needObj('object.get', args, 0);
  const key = args[1];
  if (Array.isArray(key)) {
    let cur = obj;
    for (const seg of key) {
      cur = lookupValue(cur, seg);
      if (cur === UNDEF) return args[2];
    }
    return cur;
  }
  const hit = lookupValue(obj, key);
  return hit === UNDEF ? args[2] : hit;
});
def('object.keys', 1, (args) => setOf(needObj('object.keys', args, 0).pairs.map(([k]) => k)));
function keySet(name, v) {
  if (v instanceof SetV) return v.keys;
  if (Array.isArray(v)) return new Set(v.map(keyOf));
  if (v instanceof Obj) return new Set(v.map.keys());
  throw operandError(name, 1, 'one of {object, set, array}', v);
}
def('object.remove', 2, (args) => {
  const obj = needObj('object.remove', args, 0);
  const keys = keySet('object.remove', args[1]);
  return objOf(obj.pairs.filter(([k]) => !keys.has(keyOf(k))));
});
def('object.filter', 2, (args) => {
  const obj = needObj('object.filter', args, 0);
  const keys = keySet('object.filter', args[1]);
  return objOf(obj.pairs.filter(([k]) => keys.has(keyOf(k))));
});
export function unionObjects(a, b) {
  const pairs = new Map(a.pairs.map(([k, v]) => [keyOf(k), [k, v]]));
  for (const [k, v] of b.pairs) {
    const existing = pairs.get(keyOf(k));
    if (existing && existing[1] instanceof Obj && v instanceof Obj) {
      pairs.set(keyOf(k), [k, unionObjects(existing[1], v)]);
    } else pairs.set(keyOf(k), [k, v]);
  }
  return objOf([...pairs.values()]);
}
def('object.union', 2, (args) => unionObjects(needObj('object.union', args, 0), needObj('object.union', args, 1)));
def('object.union_n', 1, (args) => {
  const xs = needArr('object.union_n', args, 0);
  let out = emptyObj();
  for (const el of xs) {
    if (!(el instanceof Obj)) throw operandError('object.union_n', 0, 'array of objects', el);
    out = unionObjects(out, el);
  }
  return out;
});
export function isSubset(superV, subV) {
  if (Array.isArray(superV)) {
    if (subV instanceof SetV) {
      return subV.elems.every((element) => superV.some((item) => equal(item, element)));
    }
    if (Array.isArray(subV)) {
      if (subV.length === 0) return true;
      return superV.some((_, start) => start + subV.length <= superV.length &&
        subV.every((item, i) => equal(item, superV[start + i])));
    }
  }
  if (superV instanceof SetV && subV instanceof SetV) {
    return subV.elems.every((e) => superV.keys.has(keyOf(e)));
  }
  if (superV instanceof Obj && subV instanceof Obj) {
    return subV.pairs.every(([k, v]) => {
      const hit = lookupValue(superV, k);
      if (hit === UNDEF) return false;
      return isSubset(hit, v);
    });
  }
  return equal(superV, subV);
}
def('object.subset', 2, (args) => isSubset(
  need('object.subset', args, 0, ['object', 'set', 'array']),
  need('object.subset', args, 1, ['object', 'set', 'array'])));

// ---- types -------------------------------------------------------------------
for (const [name, t] of [
  ['is_array', 'array'], ['is_boolean', 'boolean'], ['is_null', 'null'],
  ['is_number', 'number'], ['is_object', 'object'], ['is_set', 'set'], ['is_string', 'string'],
]) def(name, 1, ([v]) => typeName(v) === t);
def('type_name', 1, ([v]) => typeName(v));

// ---- strings -----------------------------------------------------------------
def('internal.template_string', 1, (args) => needArr('internal.template_string', args, 0)
  .map((item) => typeof item === 'string' ? item : textOf(item)).join(''));
def('concat', 2, (args) => {
  const delim = needStr('concat', args, 0);
  const xs = need('concat', args, 1, ['array', 'set']);
  const items = Array.isArray(xs) ? xs : xs.elems;
  for (const el of items) if (typeof el !== 'string') throw operandError('concat', 1, 'array of strings', el);
  return items.join(delim);
});
def('split', 2, (args) => {
  const s = needStr('split', args, 0), d = needStr('split', args, 1);
  if (d === '') return codePoints(s);
  return s.split(d);
});
def('strings.split_n', 3, (args) => {
  const s = needStr('strings.split_n', args, 0), d = needStr('strings.split_n', args, 1);
  const n = Number(needInt('strings.split_n', args, 2));
  const parts = d === '' ? codePoints(s) : s.split(d);
  return n < 0 ? parts.slice(n) : parts.slice(0, n);
});
def('startswith', 2, (args) => needStr('startswith', args, 0).startsWith(needStr('startswith', args, 1)));
def('endswith', 2, (args) => needStr('endswith', args, 0).endsWith(needStr('endswith', args, 1)));
function anyMatch(name, check) {
  def(name, 2, (args) => {
    const [strings, patterns] = args.map((_, i) => {
      const value = need(name, args, i, ['string', 'set', 'array']);
      if (typeof value === 'string') return [value];
      const items = value instanceof SetV ? value.elems : value;
      for (const item of items) {
        if (typeof item === 'string') continue;
        const type = typeName(value);
        throw evalTypeErr(`${name}: operand ${i + 1} must be ${type} of strings but got ${type} containing ${typeName(item)}`);
      }
      return items;
    });
    return strings.some((s) => patterns.some((p) => check(s, p)));
  });
}
anyMatch('strings.any_prefix_match', (s, p) => s.startsWith(p));
anyMatch('strings.any_suffix_match', (s, p) => s.endsWith(p));
def('contains', 2, (args) => needStr('contains', args, 0).includes(needStr('contains', args, 1)));
def('strings.count', 2, (args) => {
  const s = needStr('strings.count', args, 0), sub = needStr('strings.count', args, 1);
  if (sub === '') return numOf(codePoints(s).length + 1);
  let count = 0, at = 0;
  while ((at = s.indexOf(sub, at)) >= 0) { count++; at += sub.length; }
  return numOf(count);
});
function cpIndexOf(s, sub, fromCp = 0) {
  const cps = codePoints(s);
  const hay = cps.slice(fromCp).join('');
  const at = hay.indexOf(sub);
  if (at < 0) return -1;
  return fromCp + codePoints(hay.slice(0, at)).length;
}
def('indexof', 2, (args) => {
  const s = needStr('indexof', args, 0), sub = needStr('indexof', args, 1);
  if (sub === '') throw builtinErr('indexof: empty search character');
  return numOf(cpIndexOf(s, sub));
});
def('indexof_n', 2, (args) => {
  const s = needStr('indexof_n', args, 0), sub = needStr('indexof_n', args, 1);
  const out = [];
  if (sub === '') throw builtinErr('indexof_n: empty search character');
  let from = 0;
  for (;;) {
    const at = cpIndexOf(s, sub, from);
    if (at < 0) break;
    out.push(numOf(at));
    from = at + Math.max(1, codePoints(sub).length);
  }
  return out;
});
// Go maps one rune at a time, without contextual forms or expansions.
def('lower', 1, (args) => codePoints(needStr('lower', args, 0))
  .map((ch) => ch === 'İ' ? 'i' : ch.toLowerCase()).join(''));
def('upper', 1, (args) => codePoints(needStr('upper', args, 0)).map((ch) => {
  const upper = ch.toUpperCase();
  return codePoints(upper).length === 1 ? upper : ch;
}).join(''));
def('strings.reverse', 1, (args) => codePoints(needStr('strings.reverse', args, 0)).reverse().join(''));
const trimChars = (s, cutset, left, right) => {
  const set = new Set(codePoints(cutset));
  const cps = codePoints(s);
  let a = 0, b = cps.length;
  if (left) while (a < b && set.has(cps[a])) a++;
  if (right) while (b > a && set.has(cps[b - 1])) b--;
  return cps.slice(a, b).join('');
};
def('trim', 2, (args) => trimChars(needStr('trim', args, 0), needStr('trim', args, 1), true, true));
def('trim_left', 2, (args) => trimChars(needStr('trim_left', args, 0), needStr('trim_left', args, 1), true, false));
def('trim_right', 2, (args) => trimChars(needStr('trim_right', args, 0), needStr('trim_right', args, 1), false, true));
def('trim_prefix', 2, (args) => {
  const s = needStr('trim_prefix', args, 0), p = needStr('trim_prefix', args, 1);
  return s.startsWith(p) ? s.slice(p.length) : s;
});
def('trim_suffix', 2, (args) => {
  const s = needStr('trim_suffix', args, 0), p = needStr('trim_suffix', args, 1);
  return p !== '' && s.endsWith(p) ? s.slice(0, s.length - p.length) : s;
});
def('trim_space', 1, (args) => needStr('trim_space', args, 0).replace(/^\p{White_Space}+|\p{White_Space}+$/gu, ''));
def('replace', 3, (args) => {
  const s = needStr('replace', args, 0), from = needStr('replace', args, 1), to = needStr('replace', args, 2);
  if (from === '') return s === '' ? to : to + codePoints(s).join(to) + to;
  return s.split(from).join(to);
});
def('strings.replace_n', 2, (args) => {
  const map = needObj('strings.replace_n', args, 0);
  const s = needStr('strings.replace_n', args, 1);
  for (const [key, value] of map.pairs) {
    if (typeof key === 'string' && typeof value === 'string') continue;
    const part = typeof key !== 'string' ? 'key' : 'value';
    throw evalTypeErr(`strings.replace_n: operand 1 non-string ${part} found in pattern object`);
  }
  const pairs = map.pairs.filter(([k]) => k !== '');
  const empty = map.map.get(keyOf(''))?.[1] ?? '';
  let out = empty;
  let i = 0;
  while (i < s.length) {
    const hit = pairs.find(([k]) => s.startsWith(k, i));
    if (hit) { out += hit[1]; i += hit[0].length; }
    else { const ch = String.fromCodePoint(s.codePointAt(i)); out += ch; i += ch.length; }
    out += empty;
  }
  return out;
});
def('substring', 3, (args) => {
  const s = needStr('substring', args, 0);
  const start = Number(needInt('substring', args, 1));
  const length = Number(needInt('substring', args, 2));
  const cps = codePoints(s);
  if (start < 0) throw builtinErr('substring: negative offset');
  if (start > cps.length) return '';
  if (length < 0) return cps.slice(start).join('');
  return cps.slice(start, start + length).join('');
});

// sprintf: common Go verbs %v %d %s %q %f %e %g %t %x %X %o %b %c %%,
// flags - + space 0 #, width, precision, and %[n] argument indexes.
function formatFloat(x, verb, precision) {
  const p = precision ?? 6;
  if (verb === 'f') {
    const fixed = x.toFixed(Math.min(p, 100));
    // At an exact half, toFixed rounds up while Go rounds to even.
    const tie = x * 2 ** p % 1 === 0.5;
    const rounded = tie && /[13579]$/.test(fixed)
      ? fixed.slice(0, -1) + (Number(fixed.at(-1)) - 1) : fixed;
    return rounded + '0'.repeat(Math.max(0, p - 100));
  }
  const general = verb === 'g' || verb === 'G';
  const digits = general ? Math.max(1, precision ?? 6) - 1 : p;
  const [mantissa, exponent] = x.toExponential(general && precision === null ? undefined : Math.min(digits, 100)).split('e');
  const exp = Number(exponent);
  if (general && exp >= -4 && exp < (precision === null ? 6 : digits + 1)) {
    return String(Number(mantissa + 'e' + exponent));
  }
  const body = general ? String(Number(mantissa)) : mantissa;
  return body + 'e' + (exp < 0 ? '-' : '+') + String(Math.abs(exp)).padStart(2, '0');
}
def('sprintf', 2, (args) => {
  const format = needStr('sprintf', args, 0);
  const values = needArr('sprintf', args, 1);
  let out = '';
  let argIndex = 0;
  let reordered = false;
  let i = 0;
  const pad = (body, width, left, zero, sign) => {
    const fill = width - codePoints(body).length;
    if (fill <= 0) return body;
    if (left) return body + ' '.repeat(fill);
    if (zero && sign) return sign + '0'.repeat(fill) + body.slice(sign.length);
    if (zero) return '0'.repeat(fill) + body;
    return ' '.repeat(fill) + body;
  };
  while (i < format.length) {
    if (format[i] !== '%') { out += format[i++]; continue; }
    i++;
    if (format[i] === '%') { out += '%'; i++; continue; }
    let explicit = null;
    if (format[i] === '[') {
      const close = format.indexOf(']', i);
      if (close > 0) { explicit = parseInt(format.slice(i + 1, close), 10) - 1; reordered = true; i = close + 1; }
    }
    let flags = '';
    while (i < format.length && '-+ #0'.includes(format[i])) flags += format[i++];
    let width = 0;
    while (i < format.length && /[0-9]/.test(format[i])) width = width * 10 + Number(format[i++]);
    let precision = null;
    if (format[i] === '.') {
      i++;
      precision = 0;
      while (i < format.length && /[0-9]/.test(format[i])) precision = precision * 10 + Number(format[i++]);
    }
    const verb = format[i++];
    if (verb === undefined) { out += '%!(NOVERB)'; break; }
    const value = values[explicit !== null ? explicit : argIndex];
    argIndex = explicit !== null ? explicit + 1 : argIndex + 1;
    if (value === undefined) { out += `%!${verb}(MISSING)`; continue; }
    const left = flags.includes('-');
    const zero = flags.includes('0') && !left && !(precision !== null && 'dxXob'.includes(verb));
    let body, sign = '';
    const signed = (text, negative) => {
      sign = negative ? '-' : flags.includes('+') ? '+' : flags.includes(' ') ? ' ' : '';
      return sign + text;
    };
    if (verb === 'v') {
      body = typeof value === 'string' ? value : textOf(value);
      if (flags.includes('#')) body = textOf(value);
      if (precision !== null && typeof value === 'string') body = codePoints(body).slice(0, precision).join('');
    } else if (verb === 's') {
      body = typeof value === 'string' ? value : textOf(value);
      if (precision !== null) body = codePoints(body).slice(0, precision).join('');
    } else if (verb === 'q') {
      body = typeof value === 'string' ? quoteString(codePoints(value).slice(0, precision ?? undefined).join('')) : textOf(value);
    } else if (verb === 't') {
      body = typeof value === 'boolean' ? String(value) : textOf(value);
    } else if ((verb === 'x' || verb === 'X') && typeof value === 'string') {
      const bytes = utf8Encode(value).slice(0, precision ?? undefined);
      const prefix = flags.includes('#') && bytes.length > 0 ? verb === 'x' ? '0x' : '0X' : '';
      const digits = [...bytes].map((byte) => byte.toString(16).padStart(2, '0'));
      if (verb === 'X') digits.forEach((digit, i) => { digits[i] = digit.toUpperCase(); });
      body = flags.includes(' ') ? digits.map((digit) => prefix + digit).join(' ') : prefix + digits.join('');
    } else if ('dxXobc'.includes(verb)) {
      if (!(value instanceof Num)) { body = `%!${verb}(${typeName(value)}=${textOf(value)})`; }
      else if (verb === 'c') {
        const cp = Number(numToBigInt(truncNum(value)));
        body = cp < 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff) ? '�' : String.fromCodePoint(cp);
      } else {
        const n = numToBigInt(truncNum(value));
        const base = verb === 'd' ? 10 : verb === 'o' ? 8 : verb === 'b' ? 2 : 16;
        let digits = (n < 0n ? -n : n).toString(base);
        if (verb === 'X') digits = digits.toUpperCase();
        if (precision === 0 && n === 0n) { out += ' '.repeat(width); continue; }
        if (precision !== null) digits = digits.padStart(precision, '0');
        if (flags.includes('#') && verb === 'x') digits = '0x' + digits;
        if (flags.includes('#') && verb === 'X') digits = '0X' + digits;
        if (flags.includes('#') && verb === 'o' && !digits.startsWith('0')) digits = '0' + digits;
        if (flags.includes('#') && verb === 'b') digits = '0b' + digits;
        body = signed(digits, n < 0n);
      }
    } else if ('feEgG'.includes(verb)) {
      if (!(value instanceof Num)) body = `%!${verb}(${typeName(value)}=${textOf(value)})`;
      else {
        const x = numToFloat(value);
        let text = formatFloat(Math.abs(x), verb, precision);
        if (verb === 'E' || verb === 'G') text = text.toUpperCase();
        body = signed(text, x < 0 || Object.is(x, -0));
      }
    } else {
      body = `%!${verb}(${typeName(value)}=${textOf(value)})`;
    }
    out += pad(body, width, left, zero && 'dxXobfeEgG'.includes(verb), sign);
  }
  if (!reordered && argIndex < values.length) {
    out += '%!(EXTRA ' + values.slice(argIndex).map((v) => `${typeName(v)}=${textOf(v)}`).join(', ') + ')';
  }
  return out;
});

// ---- JSON --------------------------------------------------------------------
export function marshalJSON(v, htmlEscape = true) {
  if (v === null) return 'null';
  if (typeof v === 'boolean') return String(v);
  if (v instanceof Num) return v.text;
  if (typeof v === 'string') {
    const s = JSON.stringify(v);
    if (!htmlEscape) return s;
    return s.replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
      .replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
  }
  if (Array.isArray(v)) return '[' + v.map((el) => marshalJSON(el, htmlEscape)).join(',') + ']';
  if (v instanceof SetV) return '[' + v.elems.map((el) => marshalJSON(el, htmlEscape)).join(',') + ']';
  if (v instanceof Obj) {
    const pairs = new Map();
    for (const [key, value] of v.pairs) {
      pairs.set(typeof key === 'string' ? key : marshalJSON(key), value);
    }
    const keys = [...pairs.keys()].sort(compare);
    return '{' + keys.map((key) =>
      marshalJSON(key, htmlEscape) + ':' + marshalJSON(pairs.get(key), htmlEscape)).join(',') + '}';
  }
  throw builtinErr('json.marshal: unsupported value');
}
def('json.marshal', 1, ([v]) => marshalJSON(v));
def('json.marshal_with_options', 2, (args) => {
  const opts = needObj('json.marshal_with_options', args, 1);
  for (const [key, value] of opts.pairs) {
    if (key === 'pretty' && typeof value === 'boolean') continue;
    if ((key === 'prefix' || key === 'indent') && typeof value === 'string') continue;
    const type = key === 'pretty' ? 'bool' : key === 'prefix' || key === 'indent' ? 'string' : null;
    const reason = type ? 'key ' + key + ' failed cast to ' + type : 'object contained unknown key ' + textOf(key);
    throw evalTypeErr('json.marshal_with_options: operand 2 ' + reason);
  }
  const indent = lookupValue(opts, 'indent');
  const prefix = lookupValue(opts, 'prefix');
  const pretty = lookupValue(opts, 'pretty');
  const compact = marshalJSON(args[0]);
  if (pretty === false || (pretty === UNDEF && indent === UNDEF && prefix === UNDEF)) return compact;
  const ind = indent === UNDEF ? '\t' : indent;
  const pre = prefix === UNDEF ? '' : prefix;
  // Re-indent the compact form (strings contain no raw newlines).
  let out = '', depth = 0, inString = false;
  for (let i = 0; i < compact.length; i++) {
    const ch = compact[i];
    if (inString) {
      out += ch;
      if (ch === '\\') out += compact[++i];
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') { inString = true; out += ch; }
    else if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      if (compact[i + 1] === close) { out += ch + close; i++; }
      else { depth++; out += ch + '\n' + pre + ind.repeat(depth); }
    } else if (ch === '}' || ch === ']') {
      depth--; out += '\n' + pre + ind.repeat(depth) + ch;
    } else if (ch === ',') out += ch + '\n' + pre + ind.repeat(depth);
    else if (ch === ':') out += ': ';
    else out += ch;
  }
  return pre + out;
});
def('json.unmarshal', 1, (args) => {
  const s = needStr('json.unmarshal', args, 0);
  try { return parseJSON(s); }
  catch (e) { throw builtinErr(`json.unmarshal: ${e.message}`); }
});
def('json.is_valid', 1, (args) => {
  if (typeof args[0] !== 'string') return false;
  try { parseJSON(args[0], false); return true; } catch { return false; }
});
def('json.pointer_escape', 1, (args) => needStr('json.pointer_escape', args, 0)
  .replace(/~/g, '~0').replace(/\//g, '~1'));

export function parseJSONPath(name, path) {
  if (typeof path === 'string') {
    return path === '' ? [] : path.replace(/^\//, '').split('/')
      .map((segment) => segment.replace(/~1/g, '/').replace(/~0/g, '~'));
  }
  if (Array.isArray(path)) return path;
  throw operandError(name, 1, 'one of {set, array} containing string paths or array of path segments', path);
}

function jsonPathTree(name, operand) {
  const paths = operand instanceof SetV ? operand.elems : operand;
  if (!Array.isArray(paths)) throw operandError(name, 1, 'one of {set, array}', operand);
  const root = new Map();
  for (const value of paths) {
    const path = parseJSONPath(name, value);
    let node = root;
    for (const [index, key] of path.entries()) {
      if (node === null) break;
      const id = keyOf(key);
      if (index === path.length - 1) node.set(id, null);
      else if (!node.has(id)) node.set(id, new Map());
      node = node.get(id);
    }
  }
  return root;
}

function selectJSONPaths(value, paths, keep) {
  if (paths === undefined) return keep ? UNDEF : value;
  if (paths === null) return keep ? value : UNDEF;
  const entries = entriesOf(value);
  if (!entries) return keep ? UNDEF : value;
  const pairs = [];
  for (const [key, item] of entries) {
    const segment = Array.isArray(value) ? key.text : key;
    const selected = selectJSONPaths(item, paths.get(keyOf(segment)), keep);
    if (selected !== UNDEF) pairs.push([key, selected]);
  }
  if (value instanceof Obj) return objOf(pairs);
  const items = pairs.map(([, item]) => item);
  return Array.isArray(value) ? items : setOf(items);
}

for (const [name, keep] of [['json.filter', true], ['json.remove', false]]) {
  def(name, 2, (args) => selectJSONPaths(needObj(name, args, 0), jsonPathTree(name, args[1]), keep));
}
export function setAtPath(doc, path, value) {
  if (path.length === 0) return value;
  const [head, ...rest] = path;
  if (Array.isArray(doc) && head instanceof Num && isIntegerNum(head)) {
    const i = Number(numToBigInt(head));
    const out = [...doc];
    while (out.length <= i) out.push(null);
    out[i] = setAtPath(out[i] === null && rest.length ? emptyObj() : out[i], rest, value);
    return out;
  }
  const obj = doc instanceof Obj ? doc : emptyObj();
  const pairs = new Map(obj.pairs.map(([k, v]) => [keyOf(k), [k, v]]));
  const existing = pairs.get(keyOf(head));
  const child = existing ? existing[1] : (rest.length && rest[0] instanceof Num ? [] : emptyObj());
  pairs.set(keyOf(head), [head, setAtPath(child, rest, value)]);
  return objOf([...pairs.values()]);
}

// walk: relation yielding [path, value] for the value and everything inside.
def('walk', 1, ([root]) => {
  const out = [];
  const visit = (path, v) => {
    out.push([path, v]);
    const entries = entriesOf(v);
    if (entries) for (const [k, val] of entries) visit([...path, k], val);
  };
  visit([], root);
  return out;
}, { relation: true });

def('trace', 1, () => true);
def('print', 0, () => true, { variadic: true });
