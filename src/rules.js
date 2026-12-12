// Rule evaluation: complete/default/else, partial set/object, general ref
// heads, and functions. Imported by eval.js; imports the body/term
// evaluators back (circular, function declarations only).
import {
  UNDEF, objOf, setOf, keyOf, equal, lookupValue, textOf, conflictErr, err,
} from './value.js';
import { pathKey, nodeKey, ruleLocation } from './compile.js';
import { Env, evalBody, evaluateTerm, matchPattern } from './eval.js';

// ---- rules ---------------------------------------------------------------------------
export function evalRuleSet(ctx, set) {
  const cacheKey = 'rule:' + pathKey(set.path);
  if (ctx.cache.has(cacheKey)) return ctx.cache.get(cacheKey);
  if (ctx.activeRules.has(cacheKey)) {
    throw err('rego_recursion_error', `rule data.${set.path.join('.')} is recursive`);
  }
  if (ctx.depth > 1000) throw err('rego_recursion_error', 'evaluation depth exceeded');
  ctx.activeRules.add(cacheKey);
  ctx.depth++;
  try {
    let value;
    switch (set.kind) {
      case 'complete': value = evalComplete(ctx, set); break;
      case 'set': value = evalPartialSet(ctx, set); break;
      case 'object': value = evalPartialObject(ctx, set); break;
      case 'ref': value = evalRefRule(ctx, set); break;
      default: value = UNDEF;
    }
    ctx.cache.set(cacheKey, value);
    return value;
  } finally {
    ctx.activeRules.delete(cacheKey);
    ctx.depth--;
  }
}

function* ruleValues(ctx, rule, argValues = null) {
  // Values from one definition, following its else chain.
  const chain = [rule, ...rule.elseChain];
  for (const link of chain) {
    const values = [];
    let env = new Env(ctx);
    let matched = [env];
    const templates = [];
    if (argValues !== null) {
      matched = [];
      link.args.forEach((arg, i) => { if (arg.kind === 'template') templates.push(i); });
      const matchArgs = (index, current) => {
        if (index === link.args.length) { matched.push(current); return; }
        if (link.args[index].kind === 'template') return matchArgs(index + 1, current);
        for (const env2 of matchPattern(link.args[index], argValues[index], current)) {
          matchArgs(index + 1, env2);
        }
      };
      matchArgs(0, env);
    }
    for (const startEnv of matched) {
      for (const bodyEnv of evalBody(link.body, startEnv)) {
        if (templates.some((i) => matchPattern(link.args[i], argValues[i], bodyEnv).next().done)) continue;
        const valueTerm = link.value ?? { kind: 'scalar', value: true };
        for (const [value] of evaluateTerm(valueTerm, bodyEnv)) values.push({ value, rule: link });
      }
    }
    if (values.length > 0) { yield* values; return; }
  }
}
function distinctValues(values) {
  const seen = new Map();
  for (const v of values) if (!seen.has(keyOf(v))) seen.set(keyOf(v), v);
  return [...seen.values()];
}
function singleRuleValue(ctx, set, args = null) {
  let first;
  const conflicts = [];
  for (const rule of set.rules) {
    let different;
    for (const result of ruleValues(ctx, rule, args)) {
      first ??= result;
      if (!different && !equal(first.value, result.value)) different = result;
    }
    if (different) conflicts.push(different);
  }
  if (conflicts.length > 0) {
    const subject = args === null ? 'rule' : 'function';
    const suffix = args === null ? '' : ' for the same inputs';
    const details = [first, ...conflicts].map(({ value, rule }) =>
      `  ${textOf(value)} at ${ruleLocation(rule)}`).join('\n');
    throw conflictErr(`${subject} data.${set.path.join('.')} produced conflicting values${suffix}:\n${details}`);
  }
  if (first) return first.value;
  if (set.defaultRule) {
    for (const { value } of ruleValues(ctx, set.defaultRule, args)) return value;
  }
  return UNDEF;
}
function evalComplete(ctx, set) {
  return singleRuleValue(ctx, set);
}
function evalPartialSet(ctx, set) {
  const elements = [];
  for (const rule of set.rules) {
    for (const bodyEnv of evalBody(rule.body, new Env(ctx))) {
      for (const [value] of evaluateTerm(rule.contains, bodyEnv)) elements.push(value);
    }
  }
  return setOf(elements);
}
function evalPartialObject(ctx, set) {
  const pairs = [];
  const seen = new Map();
  for (const rule of set.rules) {
    for (const bodyEnv of evalBody(rule.body, new Env(ctx))) {
      for (const [k, env2] of evaluateTerm(rule.key, bodyEnv)) {
        const valueTerm = rule.value ?? { kind: 'scalar', value: true };
        for (const [v] of evaluateTerm(valueTerm, env2)) {
          const existing = seen.get(keyOf(k));
          if (existing && !equal(existing[1], v)) throw conflictErr('object keys must be unique');
          seen.set(keyOf(k), [k, v]);
          pairs.push([k, v]);
        }
      }
    }
  }
  return objOf(pairs);
}
export function lookupObjectRule(ctx, set, soughtKey) {
  const values = [];
  for (const rule of set.rules) {
    for (const bodyEnv of evalBody(rule.body, new Env(ctx))) {
      for (const [k, env2] of evaluateTerm(rule.key, bodyEnv)) {
        if (!equal(k, soughtKey)) continue;
        const valueTerm = rule.value ?? { kind: 'scalar', value: true };
        for (const [v] of evaluateTerm(valueTerm, env2)) values.push(v);
      }
    }
  }
  const distinct = distinctValues(values);
  if (distinct.length > 1) throw conflictErr('object keys must be unique');
  return distinct.length === 1 ? distinct[0] : UNDEF;
}
export function lookupRefRule(ctx, set, key) {
  return lookupValue(evalRefRule(ctx, set, key), key);
}
function evalRefRule(ctx, set, soughtKey = UNDEF) {
  // Nested insertion: each entry is (segment values, leaf value, isContains).
  const rootNode = { children: new Map(), leafValues: [], leafSet: [] };
  let any = false;
  for (const rule of set.rules) {
    for (const bodyEnv of evalBody(rule.body, new Env(ctx))) {
      const segmentTerms = rule.key ? [rule.key] : rule.rest;
      const collect = (index, segments, currentEnv) => {
        if (index === segmentTerms.length) {
          const leafTerm = rule.contains ?? rule.value ?? { kind: 'scalar', value: true };
          for (const [leaf] of evaluateTerm(leafTerm, currentEnv)) {
            any = true;
            let node = rootNode;
            for (const seg of segments) {
              if (!node.children.has(keyOf(seg))) {
                node.children.set(keyOf(seg), { key: seg, children: new Map(), leafValues: [], leafSet: [] });
              }
              node = node.children.get(keyOf(seg));
            }
            if (rule.contains) node.leafSet.push(leaf);
            else node.leafValues.push(leaf);
          }
          return;
        }
        for (const [segValue, env2] of evaluateTerm(segmentTerms[index], currentEnv)) {
          if (index === 0 && soughtKey !== UNDEF && !equal(segValue, soughtKey)) continue;
          collect(index + 1, [...segments, segValue], env2);
        }
      };
      collect(0, [], bodyEnv);
    }
  }
  if (!any) return set.rules.some((rule) => rule.key) ? objOf([]) : UNDEF;
  const convert = (node, ground) => {
    if (node.children.size > 0) {
      if (node.leafValues.length || node.leafSet.length) throw conflictErr('object keys must be unique');
      return objOf([...node.children.values()].map((child) => [child.key, convert(child, ground?.children.get(nodeKey(child.key)))]));
    }
    if (node.leafSet.length > 0) {
      if (node.leafValues.length) throw conflictErr('object keys must be unique');
      return setOf(node.leafSet);
    }
    if (ground?.children.size) throw conflictErr('object keys must be unique');
    const distinct = distinctValues(node.leafValues);
    if (distinct.length > 1) {
      throw conflictErr('object keys must be unique');
    }
    return distinct[0];
  };
  const ground = set.path.reduce((node, key) => node.children.get(nodeKey(key)), ctx.program.tree);
  return convert(rootNode, ground);
}
export function callFunction(set, args, ctx) {
  if (ctx.depth > 1000) throw err('rego_recursion_error', 'evaluation depth exceeded');
  ctx.depth++;
  try {
    const value = singleRuleValue(ctx, set, args);
    return value === UNDEF ? [] : [value];
  } finally {
    ctx.depth--;
  }
}
