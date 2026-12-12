// Safety analysis: which variables a literal requires bound and which it
// binds, body reordering readiness, and unsafe-variable detection.
import { unsafeErr, equal } from './value.js';

// ---- variable collection -----------------------------------------------------
export function collectPatternVars(term, into = []) {
  if (!term) return into;
  if (term.kind === 'var') { if (!term.wildcard) into.push(term.name); }
  else if (term.kind === 'array' || term.kind === 'set') term.items.forEach((t) => collectPatternVars(t, into));
  else if (term.kind === 'object') term.entries.forEach(([k, v]) => { collectPatternVars(k, into); collectPatternVars(v, into); });
  return into;
}
// Names occurring in a node without entering comprehension/every bodies.
export function shallowNames(node, into = new Set()) {
  if (!node || typeof node !== 'object') return into;
  if (Array.isArray(node)) { node.forEach((n) => shallowNames(n, into)); return into; }
  switch (node.kind) {
    case 'var': if (!node.wildcard) into.add(node.name); return into;
    case 'compr': return into;
    case 'notBody': return into;
    case 'every':
      shallowNames(node.domain, into);
      return into;
    case 'some': node.vars.forEach((v) => into.add(v)); return into;
    default:
      for (const value of Object.values(node)) {
        if (value && typeof value === 'object') shallowNames(value, into);
      }
      return into;
  }
}
// ---- safety: required / bound variables ---------------------------------------
export function patternVars(term, into = new Set()) {
  collectPatternVars(term).forEach((v) => into.add(v));
  return into;
}
export function objectPairs(lhs, rhs) {
  return lhs.kind === 'object' && rhs.kind === 'object' &&
    lhs.entries.length === rhs.entries.length && lhs.entries.every(([key], i) => {
      const other = rhs.entries[i][0];
      return key.kind === 'scalar' && other.kind === 'scalar' && equal(key.value, other.value);
    });
}
export function unifyPairs(lhs, rhs) {
  if (objectPairs(lhs, rhs)) {
    return lhs.entries.flatMap(([, value], i) => unifyPairs(value, rhs.entries[i][1]));
  }
  if (lhs.kind === 'array' && rhs.kind === 'array' && lhs.items.length === rhs.items.length) {
    return lhs.items.flatMap((item, i) => unifyPairs(item, rhs.items[i]));
  }
  return [[lhs, rhs]];
}

export function unifyPairReady(lhs, rhs, bound) {
  if (lhs.kind === 'var' && rhs.kind === 'var') {
    return bound.has(lhs.name) || bound.has(rhs.name);
  }
  return termIO({ kind: 'unify', lhs, rhs }, bound).requires.size === 0;
}

export function termIO(term, bound) {
  const requires = new Set();
  const binds = new Set();
  const merge = (io) => { io.requires.forEach((v) => requires.add(v)); io.binds.forEach((v) => binds.add(v)); };
  switch (term.kind) {
    case 'scalar': break;
    case 'var':
      if (!term.wildcard && !bound.has(term.name)) requires.add(term.name);
      break;
    case 'ref': {
      if (term.head.kind === 'var') {
        const name = term.head.name;
        if (name !== 'data' && name !== 'input' && !bound.has(name)) requires.add(name);
      } else merge(termIO(term.head, bound));
      for (const seg of term.path) {
        if (seg.kind === 'var' || seg.kind === 'array' || seg.kind === 'object') {
          patternVars(seg).forEach((v) => { if (!bound.has(v)) binds.add(v); });
          // non-pattern subterms inside a pattern segment still require
          merge(patternSegmentIO(seg, bound));
        } else merge(termIO(seg, bound));
      }
      break;
    }
    case 'call': {
      const arity = term.arity ?? term.args.length;
      term.args.forEach((arg, i) => {
        if (i === arity && term.args.length === arity + 1) {
          merge(patternSegmentIO(arg, bound));
          patternVars(arg).forEach((v) => { if (!bound.has(v) && !requires.has(v)) binds.add(v); });
        } else merge(termIO(arg, bound));
      });
      break;
    }
    case 'array': case 'set':
      term.items.forEach((t) => merge(termIO(t, bound)));
      break;
    case 'object':
      term.entries.forEach(([k, v]) => { merge(termIO(k, bound)); merge(termIO(v, bound)); });
      break;
    case 'member': {
      merge(termIO(term.domain, bound));
      if (term.key) merge(termIO(term.key, bound));
      merge(termIO(term.value, bound));
      break;
    }
    case 'template':
      term.parts.forEach((p) => { if (p.term) merge(literalIO(p, bound)); });
      break;
    case 'compr':
      (term.capturedRenamed ?? []).forEach((v) => { if (!bound.has(v)) requires.add(v); });
      break;
    case 'unify': {
      if (objectPairs(term.lhs, term.rhs) || term.lhs.kind === 'array' && term.rhs.kind === 'array' &&
          term.lhs.items.length === term.rhs.items.length) {
        const pairs = unifyPairs(term.lhs, term.rhs);
        const known = new Set(bound);
        while (pairs.length) {
          const index = pairs.findIndex(([lhs, rhs]) => unifyPairReady(lhs, rhs, known));
          if (index < 0) {
            for (const [lhs, rhs] of pairs) {
              shallowNames([lhs, rhs]).forEach((name) => { if (!known.has(name)) requires.add(name); });
            }
            break;
          }
          const [[lhs, rhs]] = pairs.splice(index, 1);
          termIO({ kind: 'unify', lhs, rhs }, known).binds.forEach((name) => {
            known.add(name);
            binds.add(name);
          });
        }
        break;
      }
      const isPattern = (t) => t.kind === 'var' || t.kind === 'array' || t.kind === 'object';
      const patternIO = (t) => {
        // Vars in pattern positions bind; vars inside refs/calls require.
        const req = new Set(); const bnd = new Set();
        const visit = (node) => {
          if (!node || typeof node !== 'object') return;
          if (Array.isArray(node)) { node.forEach(visit); return; }
          if (node.kind === 'var') { if (!node.wildcard && !bound.has(node.name)) bnd.add(node.name); return; }
          if (['ref', 'call', 'compr', 'member', 'set', 'template'].includes(node.kind)) {
            const io = termIO(node, bound);
            io.requires.forEach((v) => req.add(v));
            io.binds.forEach((v) => bnd.add(v));
            return;
          }
          for (const v of Object.values(node)) if (v && typeof v === 'object') visit(v);
        };
        visit(t);
        return { requires: req, binds: bnd };
      };
      if (term.lhs.kind === 'var' && term.rhs.kind === 'var') {
        if (!term.rhs.wildcard && !bound.has(term.lhs.name)) binds.add(term.lhs.name);
        if (!term.lhs.wildcard && !bound.has(term.rhs.name)) binds.add(term.rhs.name);
        // Ready only when at least one side is bound (see literalReady).
      } else if (term.lhs.kind === 'var') {
        merge(bound.has(term.lhs.name) && isPattern(term.rhs) ? patternIO(term.rhs) : termIO(term.rhs, bound));
        if (!bound.has(term.lhs.name) && !requires.has(term.lhs.name)) binds.add(term.lhs.name);
      } else if (term.rhs.kind === 'var') {
        merge(bound.has(term.rhs.name) && isPattern(term.lhs) ? patternIO(term.lhs) : termIO(term.lhs, bound));
        if (!bound.has(term.rhs.name) && !requires.has(term.rhs.name)) binds.add(term.rhs.name);
      } else if (isPattern(term.lhs) && isPattern(term.rhs)) {
        merge(patternIO(term.lhs));
        merge(patternIO(term.rhs));
      } else if (isPattern(term.lhs)) {
        merge(patternIO(term.lhs));
        merge(termIO(term.rhs, bound));
      } else if (isPattern(term.rhs)) {
        merge(patternIO(term.rhs));
        merge(termIO(term.lhs, bound));
      } else {
        merge(termIO(term.lhs, bound));
        merge(termIO(term.rhs, bound));
      }
      break;
    }
    case 'assign': {
      merge(termIO(term.rhs, bound));
      patternVars(term.lhs).forEach((v) => binds.add(v));
      break;
    }
    default: break;
  }
  binds.forEach((v) => requires.delete(v));
  return { requires, binds };
}
function patternSegmentIO(seg, bound) {
  // Variables inside refs/calls nested in a pattern segment are required.
  const requires = new Set();
  const binds = new Set();
  const visit = (t) => {
    if (!t || typeof t !== 'object') return;
    if (t.kind === 'ref' || t.kind === 'call') {
      const io = termIO(t, bound);
      io.requires.forEach((v) => requires.add(v));
      io.binds.forEach((v) => binds.add(v));
      return;
    }
    for (const v of Object.values(t)) if (v && typeof v === 'object') visit(v);
  };
  if (seg.kind !== 'var') visit(seg);
  return { requires, binds };
}

export function literalIO(lit, bound) {
  const requires = new Set();
  const binds = new Set();
  const merge = (io) => { io.requires.forEach((v) => requires.add(v)); io.binds.forEach((v) => binds.add(v)); };
  if (lit.negated) {
    (lit.capturedRenamed ?? []).forEach((v) => { if (!bound.has(v)) requires.add(v); });
  } else if (lit.kind === 'some') {
    // declaration only; binds nothing
  } else if (lit.kind === 'someIn') {
    merge(termIO(lit.domain, bound));
    patternVars(lit.key).forEach((v) => binds.add(v));
    patternVars(lit.value).forEach((v) => binds.add(v));
  } else if (lit.kind === 'every') {
    merge(termIO(lit.domain, bound));
    (lit.capturedRenamed ?? []).forEach((v) => { if (!bound.has(v)) requires.add(v); });
  } else {
    merge(termIO(lit.term, bound));
  }
  // Replacements run before the literal, so its outputs cannot supply them.
  for (const modifier of lit.with ?? []) {
    if (!modifier.value) continue;
    const io = termIO(modifier.value, bound);
    io.binds.forEach((v) => requires.delete(v));
    merge(io);
  }
  return { requires, binds };
}

export function literalReady(lit, bound) {
  const io = literalIO(lit, bound);
  if (![...io.requires].every((v) => bound.has(v))) return false;
  if (lit.kind === 'expr' && lit.term.kind === 'unify' &&
      lit.term.lhs.kind === 'var' && lit.term.rhs.kind === 'var' &&
      !unifyPairReady(lit.term.lhs, lit.term.rhs, bound)) return false;
  return true;
}

export function checkBodySafety(body, initialBound = new Set()) {
  const bound = new Set(initialBound);
  const remaining = [...body];
  while (remaining.length) {
    const index = remaining.findIndex((lit) => literalReady(lit, bound));
    if (index < 0) {
      const io = literalIO(remaining[0], bound);
      const missing = [...io.requires].filter((v) => !bound.has(v));
      const name = (missing[0] ?? 'x').split('#')[0];
      throw unsafeErr(`var ${name} is unsafe`);
    }
    const [lit] = remaining.splice(index, 1);
    literalIO(lit, bound).binds.forEach((v) => bound.add(v));
  }
  return bound;
}

export function checkNestedSafety(node) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) { node.forEach(checkNestedSafety); return; }
  if (node.kind === 'compr') {
    const initial = new Set(node.capturedRenamed ?? []);
    checkBodySafety(node.body, initial);
  }
  if (node.kind === 'every') {
    const initial = new Set(node.capturedRenamed ?? []);
    patternVars(node.key).forEach((v) => initial.add(v));
    patternVars(node.value).forEach((v) => initial.add(v));
    checkBodySafety(node.body, initial);
  }
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') checkNestedSafety(value);
  }
}

