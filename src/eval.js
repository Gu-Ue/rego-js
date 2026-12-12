// Evaluation: backtracking bodies, refs over base/virtual documents,
// rules (complete, default, else, partial set/object, ref heads, functions),
// negation, every, comprehensions, and with-modifiers.
import {
  UNDEF, Num, Obj, SetV, objOf, setOf, emptyObj, keyOf, equal, compare, textOf,
  lookupValue, entriesOf, holds, conflictErr, unsafeErr, err,
} from './value.js';
import { BUILTINS, setAtPath, unionObjects } from './builtins.js';
import './builtins2.js';
import './builtins3.js';
import { nodeKey, pathKey } from './compile.js';
import { literalIO, literalReady, termIO, unifyPairs, unifyPairReady } from './safety.js';
import { evalRuleSet, lookupObjectRule, lookupRefRule, callFunction } from './rules.js';

export class Context {
  constructor(program, baseData, input, strict) {
    this.program = program;
    this.baseData = baseData;
    this.input = input; // value or UNDEF
    this.strict = strict;
    this.builtinErrors = [];
    this.cache = new Map();
    this.overrides = new Map(); // pathKey -> {path, value, merge}
    this.fnOverrides = new Map(); // key -> {kind:'value',value}|{kind:'function',path}|{kind:'builtin',name}
    this.activeRules = new Set();
    this.depth = 0;
  }
  derive() {
    const ctx = new Context(this.program, this.baseData, this.input, this.strict);
    ctx.builtinErrors = this.builtinErrors;
    ctx.overrides = new Map(this.overrides);
    ctx.fnOverrides = new Map(this.fnOverrides);
    ctx.depth = this.depth;
    return ctx;
  }
}
export class Env {
  constructor(ctx, vars = new Map()) { this.ctx = ctx; this.vars = vars; }
  bind(name, value) {
    const vars = new Map(this.vars);
    vars.set(name, value);
    return new Env(this.ctx, vars);
  }
  withContext(ctx) { return new Env(ctx, this.vars); }
}
export const rootEnv = (ctx) => new Env(ctx);

// ---- bodies -------------------------------------------------------------------
export function* evalBody(body, env) {
  for (const result of evalBodyTracked(body, env)) yield result.env;
}
export function* evalBodyTracked(body, env) {
  const indexed = body.map((lit, index) => ({ lit, index }));
  yield* evalRemaining(indexed, env, new Map());
}
function* evalRemaining(remaining, env, values) {
  if (remaining.length === 0) { yield { env, values }; return; }
  const bound = new Set(env.vars.keys());
  let pick = remaining.findIndex(({ lit }) => literalReady(lit, bound));
  if (pick < 0) {
    const io = literalIO(remaining[0].lit, bound);
    const missing = [...io.requires].filter((v) => !bound.has(v));
    throw unsafeErr(`var ${(missing[0] ?? 'x').split('#')[0]} is unsafe`);
  }
  const { lit, index } = remaining[pick];
  const rest = remaining.filter((_, i) => i !== pick);
  for (const [value, env2] of evalLiteral(lit, env)) {
    const nextValues = new Map(values);
    nextValues.set(index, value);
    yield* evalRemaining(rest, env2, nextValues);
  }
}

// Yields [value, env]; value is the expression value (true for most literals).
function* evalLiteral(lit, env) {
  if (lit.with && lit.with.length > 0) {
    for (const derivedEnv of applyWith(lit.with, env)) {
      const stripped = { ...lit, with: [] };
      for (const [value, env2] of evalLiteral(stripped, derivedEnv)) {
        yield [value, env2.withContext(env.ctx)];
      }
    }
    return;
  }
  if (lit.negated) {
    const inner = { ...lit, negated: false, with: [] };
    if (lit.kind === 'notBody') {
      if (evalBody(lit.body, env).next().done) yield [true, env];
    } else if (!lit.improvedNot && lit.term.kind === 'call') {
      const { args, arity } = lit.term;
      const inputs = arity === null ? args : args.slice(0, arity);
      for (const [values, env2] of evaluateCallArgs(inputs, env)) {
        const grounded = values.map((value) => ({ kind: 'scalar', value }));
        const term = { ...lit.term, args: [...grounded, ...args.slice(inputs.length)] };
        if (evalLiteral({ ...inner, term }, env2).next().done) yield [true, env];
      }
    } else if (evalLiteral(inner, env).next().done) yield [true, env];
    return;
  }
  switch (lit.kind) {
    case 'some':
      yield [true, env];
      return;
    case 'someIn': {
      for (const [domain, env2] of evaluateTerm(lit.domain, env)) {
        const entries = entriesOf(domain);
        if (!entries) continue;
        for (const [k, v] of entries) {
          for (const env3 of matchPattern(lit.key, k, env2)) {
            for (const env4 of matchPattern(lit.value, v, env3)) yield [true, env4];
          }
        }
      }
      return;
    }
    case 'every': {
      for (const [domain, env2] of evaluateTerm(lit.domain, env)) {
        const entries = entriesOf(domain);
        if (!entries) continue;
        let allHold = true;
        for (const [k, v] of entries) {
          let entryHolds = false;
          for (const env3 of matchPattern(lit.key, k, env2)) {
            for (const env4 of matchPattern(lit.value, v, env3)) {
              for (const _ of evalBody(lit.body, env4)) { entryHolds = true; break; }
              if (entryHolds) break;
            }
            if (entryHolds) break;
          }
          if (!entryHolds) { allHold = false; break; }
        }
        if (allHold) yield [true, env2];
      }
      return;
    }
    default: { // expr
      for (const [value, env2] of evaluateTerm(lit.term, env)) {
        if (lit.captureFalse || holds(value)) yield [value, env2];
      }
    }
  }
}

function* applyWith(modifiers, env) {
  // Evaluate all replacement values in the original context first.
  function* collect(index, acc, currentEnv) {
    if (index === modifiers.length) { yield [acc, currentEnv]; return; }
    const modifier = modifiers[index];
    if (modifier.valueFunction) {
      yield* collect(index + 1, [...acc, { modifier, value: null }], currentEnv);
      return;
    }
    for (const [value, env2] of evaluateTerm(modifier.value, currentEnv)) {
      yield* collect(index + 1, [...acc, { modifier, value }], env2);
    }
  }
  for (const [replacements, replacementEnv] of collect(0, [], env)) {
    const ctx = env.ctx.derive();
    for (const { modifier, value } of replacements) {
      const { target } = modifier;
      const fnValue = modifier.valueFunction
        ? (modifier.valueFunction.kind === 'builtin'
          ? { kind: 'builtin', name: modifier.valueFunction.name }
          : { kind: 'function', path: modifier.valueFunction.path })
        : { kind: 'value', value };
      if (target.kind === 'builtin') {
        ctx.fnOverrides.set('builtin:' + target.name, fnValue);
      } else if (target.kind === 'input') {
        if (modifier.valueFunction) throw err('eval_with_merge_error', 'cannot replace input with a function');
        ctx.input = target.path.length === 0
          ? value
          : setAtPath(ctx.input === UNDEF ? emptyObj() : ctx.input, target.path, value);
      } else { // data
        const set = ctx.program.ruleSets.get(pathKey(target.path));
        if (modifier.valueFunction || (set && set.kind === 'function')) {
          ctx.fnOverrides.set('function:' + pathKey(target.path), fnValue);
        } else {
          const node = nodeAtPath(ctx.program.tree, target.path);
          if (!node) {
            const base = baseAtPath(ctx.baseData, target.path);
            const replacement = base instanceof Obj && value instanceof Obj ? unionObjects(base, value) : value;
            ctx.baseData = setAtPath(ctx.baseData, target.path, replacement);
          } else {
            const merge = !node.ruleSet && !node.groundObject;
            ctx.overrides.set(pathKey(target.path), { path: target.path, value, merge });
          }
        }
      }
    }
    yield replacementEnv.withContext(ctx);
  }
}
function nodeAtPath(root, path) {
  let node = root;
  for (const seg of path) {
    node = node.children.get(nodeKey(seg));
    if (!node) return null;
  }
  return node;
}
function lookupBase(container, key) {
  if (container instanceof SetV) return lookupValue(container, key);
  const text = key instanceof Num ? key.text : key;
  if (typeof text !== 'string') return UNDEF;
  if (!Array.isArray(container)) return lookupValue(container, text);
  if (!/^[+-]?\d+$/.test(text)) return UNDEF;
  const value = container[Number(text)];
  return value === undefined ? UNDEF : value;
}
function baseAtPath(baseData, path) {
  let cur = baseData;
  for (const seg of path) {
    cur = lookupBase(cur, seg);
    if (cur === UNDEF) return UNDEF;
  }
  return cur;
}

// ---- terms ----------------------------------------------------------------------
export function* evaluateTerm(term, env) {
  switch (term.kind) {
    case 'scalar':
      yield [term.value, env];
      return;
    case 'var': {
      if (env.vars.has(term.name)) yield [env.vars.get(term.name), env];
      return;
    }
    case 'array': case 'set': {
      for (const [items, env2] of evaluateList(term.items, env)) {
        yield [term.kind === 'array' ? items : setOf(items), env2];
      }
      return;
    }
    case 'object': {
      const flat = term.entries.flatMap(([k, v]) => [k, v]);
      for (const [values, env2] of evaluateList(flat, env)) {
        const pairs = [];
        const seen = new Map();
        for (let i = 0; i < values.length; i += 2) {
          const k = values[i], v = values[i + 1];
          const existing = seen.get(keyOf(k));
          if (existing && !equal(existing[1], v)) throw conflictErr('object keys must be unique');
          seen.set(keyOf(k), [k, v]);
          pairs.push([k, v]);
        }
        yield [objOf(pairs), env2];
      }
      return;
    }
    case 'compr': {
      if (term.form === 'array') {
        const out = [];
        for (const bodyEnv of evalBody(term.body, env)) {
          for (const [value] of evaluateTerm(term.term, bodyEnv)) out.push(value);
        }
        yield [out, env];
      } else if (term.form === 'set') {
        const out = [];
        for (const bodyEnv of evalBody(term.body, env)) {
          for (const [value] of evaluateTerm(term.term, bodyEnv)) out.push(value);
        }
        yield [setOf(out), env];
      } else {
        const pairs = [];
        const seen = new Map();
        for (const bodyEnv of evalBody(term.body, env)) {
          for (const [k, env2] of evaluateTerm(term.key, bodyEnv)) {
            for (const [v] of evaluateTerm(term.value, env2)) {
              const existing = seen.get(keyOf(k));
              if (existing && !equal(existing[1], v)) throw conflictErr('object keys must be unique');
              seen.set(keyOf(k), [k, v]);
              pairs.push([k, v]);
            }
          }
        }
        yield [objOf(pairs), env];
      }
      return;
    }
    case 'template': {
      function* build(index, acc, currentEnv) {
        if (index === term.parts.length) { yield [acc, currentEnv]; return; }
        const part = term.parts[index];
        if (part.str !== undefined) { yield* build(index + 1, acc + part.str, currentEnv); return; }
        for (const [value, env2] of evaluateTerm(part.term, currentEnv)) {
          yield* build(index + 1, acc + (typeof value === 'string' ? value : textOf(value)), env2);
        }
      }
      yield* build(0, '', env);
      return;
    }
    case 'member': {
      yield* evaluateMember(term, env);
      return;
    }
    case 'unify': {
      for (const env2 of unifyTerms(term.lhs, term.rhs, env)) yield [true, env2];
      return;
    }
    case 'assign': {
      for (const [value, env2] of evaluateTerm(term.rhs, env)) {
        for (const env3 of matchPattern(term.lhs, value, env2)) yield [true, env3];
      }
      return;
    }
    case 'call': {
      yield* evaluateCall(term, env);
      return;
    }
    case 'ref': {
      yield* evaluateRef(term, env);
      return;
    }
    default:
      throw err('rego_compile_error', `unsupported term ${term.kind}`);
  }
}

function* evaluateList(terms, env) {
  if (terms.length === 0) { yield [[], env]; return; }
  const [first, ...rest] = terms;
  for (const [value, env2] of evaluateTerm(first, env)) {
    for (const [values, env3] of evaluateList(rest, env2)) {
      yield [[value, ...values], env3];
    }
  }
}

function* evaluateCallArgs(terms, env) {
  if (terms.length === 0) { yield [[], env]; return; }
  const bound = new Set(env.vars.keys());
  const ready = terms.findIndex((term) => termIO(term, bound).requires.size === 0);
  if (ready < 0) return;
  const rest = terms.filter((_, i) => i !== ready);
  for (const [value, env2] of evaluateTerm(terms[ready], env)) {
    for (const [values, env3] of evaluateCallArgs(rest, env2)) {
      yield [[...values.slice(0, ready), value, ...values.slice(ready)], env3];
    }
  }
}

function patternHasUnbound(term, env) {
  if (!term) return false;
  let found = false;
  const visit = (node) => {
    if (!node || typeof node !== 'object' || found) return;
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (node.kind === 'var' && !env.vars.has(node.name)) { found = true; return; }
    if (node.kind === 'compr') return;
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') visit(value);
    }
  };
  visit(term);
  return found;
}
function* evaluateMember(term, env) {
  const iterating = patternHasUnbound(term.key, env) || patternHasUnbound(term.value, env);
  for (const [domain, env2] of evaluateTerm(term.domain, env)) {
    const entries = entriesOf(domain);
    if (iterating) {
      if (!entries) continue;
      for (const [k, v] of entries) {
        for (const env3 of matchPattern(term.key, k, env2)) {
          for (const env4 of matchPattern(term.value, v, env3)) yield [true, env4];
        }
      }
    } else {
      // Ground membership: a boolean result.
      let found = false;
      const valueTerms = term.key ? [term.key, term.value] : [term.value];
      for (const [values, env3] of evaluateList(valueTerms, env2)) {
        if (entries) {
          found = entries.some(([k, v]) =>
            term.key ? equal(k, values[0]) && equal(v, values[1]) : equal(v, values[0]));
        }
        yield [found, env3];
      }
    }
  }
}

// Match a pattern term against a known value.
export function* matchPattern(term, value, env) {
  if (!term) { yield env; return; }
  switch (term.kind) {
    case 'var': {
      if (term.wildcard) { yield env; return; }
      if (env.vars.has(term.name)) {
        if (equal(env.vars.get(term.name), value)) yield env;
      } else yield env.bind(term.name, value);
      return;
    }
    case 'array': {
      if (!Array.isArray(value) || value.length !== term.items.length) return;
      yield* matchList(term.items, value, env);
      return;
    }
    case 'object': {
      if (!(value instanceof Obj)) return;
      yield* matchObjectEntries(term.entries, value, env, new Set());
      return;
    }
    default: {
      for (const [termValue, env2] of evaluateTerm(term, env)) {
        if (equal(termValue, value)) yield env2;
      }
    }
  }
}
function* matchList(patterns, values, env) {
  if (patterns.length === 0) { yield env; return; }
  for (const env2 of matchPattern(patterns[0], values[0], env)) {
    yield* matchList(patterns.slice(1), values.slice(1), env2);
  }
}
function* matchObjectEntries(entries, value, env, usedKeys) {
  if (entries.length === 0) { yield env; return; }
  const [[keyTerm, valueTerm], ...rest] = entries;
  for (const [k, v] of value.pairs) {
    if (usedKeys.has(keyOf(k))) continue;
    for (const env2 of matchPattern(keyTerm, k, env)) {
      for (const env3 of matchPattern(valueTerm, v, env2)) {
        yield* matchObjectEntries(rest, value, env3, new Set([...usedKeys, keyOf(k)]));
      }
    }
  }
}

export function* unifyTerms(a, b, env) {
  const isPattern = (t) => t.kind === 'var' || t.kind === 'array' || t.kind === 'object';
  if (a.wildcard || b.wildcard) {
    const other = a.wildcard ? b : a;
    if (other.wildcard) yield env;
    else for (const [, env2] of evaluateTerm(other, env)) yield env2;
    return;
  }
  if (a.kind === 'var' && b.kind === 'var') {
    const aBound = env.vars.has(a.name), bBound = env.vars.has(b.name);
    if (aBound && bBound) {
      if (equal(env.vars.get(a.name), env.vars.get(b.name))) yield env;
    } else if (aBound) yield env.bind(b.name, env.vars.get(a.name));
    else if (bBound) yield env.bind(a.name, env.vars.get(b.name));
    return;
  }
  if (a.kind === 'var' && !a.wildcard && !env.vars.has(a.name) && b.kind !== 'var') {
    for (const [value, env2] of evaluateTerm(b, env)) yield env2.bind(a.name, value);
    return;
  }
  if (b.kind === 'var' && !b.wildcard && !env.vars.has(b.name) && a.kind !== 'var') {
    for (const [value, env2] of evaluateTerm(a, env)) yield env2.bind(b.name, value);
    return;
  }
  if (b.kind === 'var' && env.vars.has(b.name)) {
    yield* matchPattern(a, env.vars.get(b.name), env);
    return;
  }
  if (a.kind === 'array' && b.kind === 'array' && a.items.length === b.items.length) {
    yield* unifyList(unifyPairs(a, b), env);
    return;
  }
  if (isPattern(a) && patternHasUnbound(a, env) && !isPattern(b)) {
    for (const [value, env2] of evaluateTerm(b, env)) yield* matchPattern(a, value, env2);
    return;
  }
  if (isPattern(b) && patternHasUnbound(b, env) && !isPattern(a)) {
    for (const [value, env2] of evaluateTerm(a, env)) yield* matchPattern(b, value, env2);
    return;
  }
  if (isPattern(a) && isPattern(b) && (patternHasUnbound(a, env) || patternHasUnbound(b, env))) {
    // Both patterns: evaluate whichever side can be evaluated, else match
    // structurally entry by entry for objects.
    if (a.kind === 'object' && b.kind === 'object') {
      yield* unifyObjectPatterns(a.entries, b.entries, env);
      return;
    }
    for (const [value, env2] of evaluateTerm(a, env)) yield* matchPattern(b, value, env2);
    return;
  }
  for (const [value, env2] of evaluateTerm(a, env)) {
    yield* matchPattern(b, value, env2);
  }
}
function* unifyList(pairs, env) {
  if (pairs.length === 0) { yield env; return; }
  const bound = new Set(env.vars.keys());
  const index = pairs.findIndex(([lhs, rhs]) => unifyPairReady(lhs, rhs, bound));
  if (index < 0) return;
  const [lhs, rhs] = pairs[index];
  for (const env2 of unifyTerms(lhs, rhs, env)) {
    yield* unifyList(pairs.filter((_, i) => i !== index), env2);
  }
}
function* unifyObjectPatterns(aEntries, bEntries, env) {
  // Object unification is partial: the shorter side's entries must each
  // match a distinct entry of the longer side.
  const [short, long] = aEntries.length <= bEntries.length
    ? [aEntries, bEntries] : [bEntries, aEntries];
  if (short.length === 0) { yield env; return; }
  const [[ak, av], ...aRest] = short;
  for (let i = 0; i < long.length; i++) {
    const [bk, bv] = long[i];
    const bRest = long.filter((_, j) => j !== i);
    for (const env2 of unifyTerms(ak, bk, env)) {
      for (const env3 of unifyTerms(av, bv, env2)) {
        yield* unifyObjectPatterns(aRest, bRest, env3);
      }
    }
  }
}

// ---- calls ------------------------------------------------------------------------
function* evaluateCall(term, env) {
  const { target, arity } = term;
  const overrideKey = target.kind === 'builtin'
    ? 'builtin:' + target.name
    : 'function:' + pathKey(target.path);
  const override = env.ctx.fnOverrides.get(overrideKey);
  const hasOutput = arity !== null && term.args.length === arity + 1;
  const inputTerms = hasOutput ? term.args.slice(0, arity) : term.args;
  for (const [args, env2] of evaluateCallArgs(inputTerms, env)) {
    if (override?.kind === 'value') {
      yield* yieldCallResult(term, override.value, env2, hasOutput);
      continue;
    }
    let ctx = env2.ctx;
    if (override) {
      ctx = ctx.derive();
      ctx.fnOverrides.clear();
    }
    for (const value of invokeCall(override ?? target, args, ctx)) {
      yield* yieldCallResult(term, value, env2, hasOutput);
    }
  }
}
function* invokeCall(target, args, ctx) {
  if (target.kind === 'function') {
    const set = ctx.program.ruleSets.get(pathKey(target.path));
    yield* callFunction(set, args, ctx);
    return;
  }
  const builtin = BUILTINS.get(target.name);
  let result;
  try {
    result = builtin.fn(args);
  } catch (error) {
    if (error.code !== 'eval_builtin_error' && error.code !== 'eval_type_error') throw error;
    ctx.builtinErrors.push(error);
    return;
  }
  if (result === UNDEF) return;
  if (builtin.relation) yield* result;
  else yield result;
}
function* yieldCallResult(term, value, env, hasOutput) {
  const withOutput = hasOutput ??
    (term.arity != null && term.args.length === term.arity + 1);
  if (withOutput) {
    for (const env2 of matchPattern(term.args[term.args.length - 1], value, env)) {
      yield [true, env2];
    }
  } else {
    yield [value, env];
  }
}

// ---- refs and documents -------------------------------------------------------------
function* evaluateRef(term, env) {
  const head = term.head;
  if (head.kind === 'var' && head.name === 'data') {
    yield* dataWalk(env.ctx.program.tree, env.ctx.baseData, [], term.path, env);
    return;
  }
  if (head.kind === 'var' && head.name === 'input') {
    if (env.ctx.input === UNDEF) return;
    yield* walkValue(env.ctx.input, term.path, env);
    return;
  }
  if (head.kind === 'var') {
    if (!env.vars.has(head.name)) return;
    yield* walkValue(env.vars.get(head.name), term.path, env);
    return;
  }
  for (const [value, env2] of evaluateTerm(head, env)) {
    yield* walkValue(value, term.path, env2);
  }
}

function segmentIsPattern(seg, env) {
  return (seg.kind === 'var' || seg.kind === 'array' || seg.kind === 'object') &&
    patternHasUnbound(seg, env);
}
function* walkValue(value, segments, env) {
  if (segments.length === 0) { yield [value, env]; return; }
  const [seg, ...rest] = segments;
  if (segmentIsPattern(seg, env)) {
    const entries = entriesOf(value);
    if (!entries) return;
    for (const [k, v] of entries) {
      for (const env2 of matchPattern(seg, k, env)) {
        yield* walkValue(v, rest, env2);
      }
    }
    return;
  }
  for (const [key, env2] of evaluateTerm(seg, env)) {
    const next = lookupValue(value, key);
    if (next !== UNDEF) yield* walkValue(next, rest, env2);
  }
}

function overrideDescendantKeys(ctx, path) {
  const keys = new Map();
  for (const override of ctx.overrides.values()) {
    if (override.path.length > path.length &&
        path.every((seg, i) => equal(seg, override.path[i]))) {
      keys.set(keyOf(override.path[path.length]), override.path[path.length]);
    }
  }
  return keys;
}
function hasOverrideDescendant(ctx, path) {
  for (const override of ctx.overrides.values()) {
    if (override.path.length >= path.length &&
        path.every((seg, i) => equal(seg, override.path[i]))) return true;
  }
  return false;
}

function* dataWalk(node, baseValue, path, segments, env) {
  const ctx = env.ctx;
  const override = ctx.overrides.get(pathKey(path));
  if (override) {
    const value = overrideValue(ctx, node, baseValue, path, override);
    if (value !== UNDEF) yield* walkValue(value, segments, env);
    return;
  }
  if (segments.length === 0) {
    const value = materialize(ctx, node, baseValue, path);
    if (value !== UNDEF) yield [value, env];
    return;
  }
  const [seg, ...rest] = segments;
  if (node?.ruleSet) {
    if (node.ruleSet.kind === 'function') return;
    if (['object', 'ref'].includes(node.ruleSet.kind) && !segmentIsPattern(seg, env)) {
      // Look up one key without evaluating (or conflicting on) the rest.
      for (const [key, env2] of evaluateTerm(seg, env)) {
        const found = node.ruleSet.kind === 'object' ? lookupObjectRule(ctx, node.ruleSet, key)
          : lookupRefRule(ctx, node.ruleSet, key);
        const child = node.children.get(nodeKey(key));
        const baseSub = lookupBase(baseValue, key);
        if (found !== UNDEF) {
          let value = found;
          if (child || baseSub !== UNDEF || hasOverrideDescendant(ctx, [...path, key])) {
            const other = materialize(ctx, child ?? null, baseSub, [...path, key]);
            if (other !== UNDEF) value = mergeExtent(value, other);
          }
          yield* walkValue(value, rest, env2);
        } else if (child || baseSub !== UNDEF || hasOverrideDescendant(ctx, [...path, key])) {
          yield* dataWalk(child ?? null, baseSub, [...path, key], rest, env2);
        }
      }
      return;
    }
    const value = materialize(ctx, node, baseValue, path);
    if (value !== UNDEF) yield* walkValue(value, segments, env);
    return;
  }
  if (segmentIsPattern(seg, env)) {
    const keys = new Map();
    if (baseValue !== UNDEF) {
      const entries = entriesOf(baseValue);
      if (entries) for (const [k] of entries) keys.set(nodeKey(k), k);
    }
    if (node) for (const child of node.children.values()) {
      keys.set(nodeKey(child.path[child.path.length - 1]), child.path[child.path.length - 1]);
    }
    for (const [k, v] of overrideDescendantKeys(ctx, path)) keys.set(k, v);
    const sorted = [...keys.values()].sort(compare);
    for (const key of sorted) {
      for (const env2 of matchPattern(seg, key, env)) {
        const child = node?.children.get(nodeKey(key)) ?? null;
        const baseSub = lookupBase(baseValue, key);
        yield* dataWalk(child, baseSub, [...path, key], rest, env2);
      }
    }
    return;
  }
  for (const [key, env2] of evaluateTerm(seg, env)) {
    const child = node?.children.get(nodeKey(key)) ?? null;
    const baseSub = lookupBase(baseValue, key);
    if (!child && baseSub === UNDEF && !hasOverrideDescendant(ctx, [...path, key])) continue;
    yield* dataWalk(child, baseSub, [...path, key], rest, env2);
  }
}

function mergeExtent(a, b) {
  if (a === UNDEF) return b;
  if (b === UNDEF) return a;
  if (a instanceof Obj && b instanceof Obj) {
    const pairs = new Map(a.pairs.map(([k, v]) => [keyOf(k), [k, v]]));
    for (const [k, v] of b.pairs) {
      const existing = pairs.get(keyOf(k));
      pairs.set(keyOf(k), [k, existing ? mergeExtent(existing[1], v) : v]);
    }
    return objOf([...pairs.values()]);
  }
  if (equal(a, b)) return a;
  if (a instanceof SetV && b instanceof SetV) return setOf([...a.elems, ...b.elems]);
  throw conflictErr('object keys must be unique');
}
function mergeStrict(a, b) {
  if (a === UNDEF) return b;
  if (a instanceof Obj && b instanceof Obj) {
    const pairs = new Map(a.pairs.map(([k, v]) => [keyOf(k), [k, v]]));
    for (const [k, v] of b.pairs) {
      const existing = pairs.get(keyOf(k));
      pairs.set(keyOf(k), [k, existing ? mergeStrict(existing[1], v) : v]);
    }
    return objOf([...pairs.values()]);
  }
  if (equal(a, b)) return a;
  throw err('eval_with_merge_error', 'real and replacement data could not be merged');
}
function overrideValue(ctx, node, baseValue, path, override) {
  const cacheKey = 'override:' + pathKey(path);
  if (ctx.cache.has(cacheKey)) return ctx.cache.get(cacheKey);
  let value;
  if (override.merge) {
    ctx.overrides.delete(pathKey(path));
    try {
      const extent = materialize(ctx, node, baseValue, path);
      value = mergeStrict(extent, override.value);
    } finally {
      ctx.overrides.set(pathKey(path), override);
    }
  } else value = override.value;
  ctx.cache.set(cacheKey, value);
  return value;
}

function materialize(ctx, node, baseValue, path) {
  const override = ctx.overrides.get(pathKey(path));
  if (override) return overrideValue(ctx, node, baseValue, path, override);
  const cacheKey = 'doc:' + pathKey(path);
  if (ctx.cache.has(cacheKey)) return ctx.cache.get(cacheKey);
  let value;
  if (node?.ruleSet) {
    if (node.ruleSet.kind === 'function') {
      value = baseValue;
    } else if (node.ruleSet.kind === 'complete') {
      value = evalRuleSet(ctx, node.ruleSet);
    } else {
      const ruleValue = evalRuleSet(ctx, node.ruleSet);
      if (ruleValue === UNDEF) {
        value = UNDEF;
      } else {
        value = mergeExtent(baseValue, ruleValue);
        const children = childrenExtent(ctx, node, path);
        if (children !== UNDEF) value = mergeExtent(value, children);
      }
    }
  } else if (node) {
    const children = childrenExtent(ctx, node, path);
    if (children === UNDEF) {
      value = baseValue === UNDEF ? emptyObj() : baseValue;
    } else if (baseValue === UNDEF) value = children;
    else value = baseValue instanceof Obj ? unionObjects(children, baseValue) : baseValue;
  } else {
    const descendantKeys = overrideDescendantKeys(ctx, path);
    if (descendantKeys.size > 0) {
      const pairs = [];
      for (const key of descendantKeys.values()) {
        const childValue = materialize(ctx, null,
          baseValue === UNDEF ? UNDEF : lookupValue(baseValue, key), [...path, key]);
        if (childValue !== UNDEF) pairs.push([key, childValue]);
      }
      const extent = objOf(pairs);
      value = baseValue === UNDEF ? extent : mergeExtent(baseValue, extent);
    } else value = baseValue;
  }
  ctx.cache.set(cacheKey, value);
  return value;
}
function childrenExtent(ctx, node, path) {
  const pairs = [];
  const keys = new Map();
  for (const child of node.children.values()) {
    keys.set(nodeKey(child.path[child.path.length - 1]), child.path[child.path.length - 1]);
  }
  for (const [k, v] of overrideDescendantKeys(ctx, path)) keys.set(k, v);
  if (keys.size === 0) return UNDEF;
  for (const key of keys.values()) {
    const child = node.children.get(nodeKey(key)) ?? null;
    if (child?.ruleSet?.kind === 'function' && child.children.size === 0 &&
        !ctx.overrides.has(pathKey([...path, key]))) continue;
    const childValue = materialize(ctx, child, UNDEF, [...path, key]);
    if (childValue !== UNDEF) pairs.push([key, childValue]);
  }
  return objOf(pairs);
}

