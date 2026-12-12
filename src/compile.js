// Compilation: imports, the rule tree, local renaming (shadowing),
// name resolution, declaration checks, safety, and recursion detection.
import {
  UNDEF, Num, objOf, setOf, keyOf, compare, typeName,
  compileErr, typeErr, unsafeErr, err, parseErr,
} from './value.js';
import { BUILTINS } from './builtins.js';
import './builtins2.js';
import './builtins3.js';
import { refName } from './parser.js';
import {
  collectPatternVars, shallowNames, termIO, patternVars,
  checkBodySafety, checkNestedSafety,
} from './safety.js';
export { collectPatternVars } from './safety.js';

let freshCounter = 0;
const fresh = (name) => name + '#' + (++freshCounter);
export const nodeKey = (value) => value instanceof Num ? '2:' + value.text : keyOf(value);
export const pathKey = (path) => path.map(nodeKey).join('|');
export const ruleLocation = (rule) => `module-${rule.module}.rego:${rule.line}`;

// Ground value of a head segment term, or UNDEF when not ground.
export function groundValue(term, foldCalls = true) {
  const recurse = (node) => groundValue(node, foldCalls);
  switch (term.kind) {
    case 'scalar': return term.value;
    case 'array': {
      const items = term.items.map(recurse);
      return items.includes(UNDEF) ? UNDEF : items;
    }
    case 'set': {
      const items = term.items.map(recurse);
      return items.includes(UNDEF) ? UNDEF : setOf(items);
    }
    case 'object': {
      const pairs = [];
      for (const [k, v] of term.entries) {
        const kv = recurse(k), vv = recurse(v);
        if (kv === UNDEF || vv === UNDEF) return UNDEF;
        pairs.push([kv, vv]);
      }
      return objOf(pairs);
    }
    case 'call': {
      if (!foldCalls) return UNDEF;
      const builtin = BUILTINS.get(term.fnName);
      if (!builtin || builtin.relation) return UNDEF;
      const args = term.args.map(recurse);
      if (args.includes(UNDEF)) return UNDEF;
      try { return builtin.fn(args); } catch { return UNDEF; }
    }
    default: return UNDEF;
  }
}

const scalarTerm = (value) => ({ kind: 'scalar', value });
const refTerm = (root, segments) => ({
  kind: 'ref', head: { kind: 'var', name: root },
  path: segments.map((s) => (typeof s === 'object' && s !== null && s.kind ? s : scalarTerm(s))),
});

// ---- renaming / resolution -----------------------------------------------------
class Scope {
  constructor(ctx, opts = {}) {
    this.ctx = ctx; // {package, imports, siblings, program}
    this.map = opts.map ?? new Map(); // original -> renamed, in scope
    this.declaredHere = new Set(); // original names declared in this body
    this.usedHere = new Set(); // original names used (required) in this body
    this.captureNames = opts.captureNames ?? new Set();
    this.localizeUnknown = !!opts.localizeUnknown;
    this.capturedRenamed = opts.capturedRenamed ?? new Set();
    this.declaredOriginals = opts.declaredOriginals ?? null; // query bindings
    this.otherNames = new Set(); // names in other literals of this body
    this.inheritedMap = opts.inheritedMap ?? new Map();
    this.pendingDeclarations = new Map(); // name -> literal index
    this.outerRenamed = new Map(); // name -> renamed outer binding, if any
  }
  child(opts = {}) {
    const inherited = new Map(this.map);
    const captures = new Set([...this.captureNames, ...this.otherNames]);
    if (opts.lexical) {
      for (const name of this.pendingDeclarations.keys()) {
        if (this.declaredHere.has(name)) continue;
        if (this.outerRenamed.has(name)) inherited.set(name, this.outerRenamed.get(name));
        else {
          inherited.delete(name);
          captures.delete(name);
        }
      }
    }
    return new Scope(this.ctx, {
      map: new Map(inherited),
      inheritedMap: inherited,
      captureNames: captures,
      localizeUnknown: true,
      capturedRenamed: opts.capturedRenamed ?? new Set(),
    });
  }
  // A nested closure can be the only place this scope reads an outer name.
  inheritCaptures(names) {
    if (!this.localizeUnknown) return;
    for (const renamed of names) {
      const name = renamed.split('#')[0];
      if (this.inheritedMap.get(name) === renamed || (name === renamed && this.captureNames.has(name))) {
        this.capturedRenamed.add(renamed);
      }
    }
  }
  resolveVarName(name, pattern) {
    if (this.map.has(name)) {
      const renamed = this.map.get(name);
      if (this.pendingDeclarations.has(name) && !this.declaredHere.has(name) &&
          !pattern) {
        // Direct required use before the declaration takes effect: it
        // refers to an outer binding (or is a referenced-above error).
        this.usedHere.add(name);
        return this.outerRenamed.get(name) ?? name;
      }
      if (this.localizeUnknown && this.inheritedMap.get(name) === renamed) {
        this.capturedRenamed.add(renamed);
      }
      return renamed;
    }
    if (this.localizeUnknown && !this.captureNames.has(name)) {
      const renamed = fresh(name);
      this.map.set(name, renamed);
      return renamed;
    }
    if (this.localizeUnknown) this.capturedRenamed.add(name);
    if (!pattern) this.usedHere.add(name);
    return name;
  }
  declare(name, what) {
    if (this.ctx.package.length && (name === 'input' || name === 'data')) {
      throw compileErr(`variables must not shadow ${name} (use a different variable name)`);
    }
    if (this.declaredHere.has(name)) {
      throw compileErr(`var ${name} declared above`);
    }
    if (this.usedHere.has(name) && !this.outerRenamed.has(name)) {
      throw compileErr(`var ${name} referenced above`);
    }
    this.declaredHere.add(name);
    if (this.pendingDeclarations.has(name)) return this.map.get(name);
    const renamed = fresh(name);
    this.map.set(name, renamed);
    if (this.declaredOriginals) this.declaredOriginals.set(name, renamed);
    return renamed;
  }
}

function transformPattern(term, scope) {
  if (!term) return term;
  if (term.kind === 'var') {
    if (term.wildcard) return term;
    return { kind: 'var', name: scope.resolveVarName(term.name, true) };
  }
  if (term.kind === 'array' || term.kind === 'set') {
    return { ...term, items: term.items.map((t) => transformPattern(t, scope)) };
  }
  if (term.kind === 'object') {
    return { ...term, entries: term.entries.map(([k, v]) => [transformPattern(k, scope), transformPattern(v, scope)]) };
  }
  return transformTerm(term, scope);
}

function refParts(term, name) {
  return term?.kind === 'ref' ? [term.head.name, ...term.path.map((seg) => seg.value)] : name.split('.');
}

function resolveCallTarget(term, scope) {
  const { ctx } = scope;
  const name = term.fnName;
  if (!name) throw typeErr('undefined function');
  const parts = refParts(term.fnTerm, name);
  const head = parts[0];
  if (scope.map.has(head)) throw typeErr(`undefined function ${name}`);
  if (head === 'data') return { kind: 'function', path: parts.slice(1) };
  if (head === 'input') throw typeErr(`undefined function ${name}`);
  if (ctx.imports.has(head)) {
    const imported = ctx.imports.get(head);
    if (imported[0] === 'data') return { kind: 'function', path: [...imported.slice(1), ...parts.slice(1)] };
    throw typeErr(`undefined function ${name}`);
  }
  if (ctx.siblings.has(head)) return { kind: 'function', path: [...ctx.package, ...parts] };
  if (BUILTINS.has(name)) return { kind: 'builtin', name };
  throw typeErr(`undefined function ${name}`);
}

export function callArity(target, program) {
  if (target.kind === 'builtin') {
    const b = BUILTINS.get(target.name);
    return b.variadic ? Infinity : b.arity;
  }
  const set = program.ruleSets.get(pathKey(target.path));
  if (set && set.kind === 'function') return set.arity;
  return null;
}

// Sets and object keys are visited in AST order, before their values are known.
const termOrder = ['scalar', 'var', 'ref', 'array', 'object', 'set', 'compr', 'call', 'template', 'member'];
function compareTerms(a, b) {
  if (a.kind !== b.kind) return termOrder.indexOf(a.kind) - termOrder.indexOf(b.kind);
  if (a.kind === 'scalar') return compare(a.value, b.value);
  if (a.kind === 'var') return compare(a.name, b.name);
  if (a.kind === 'ref') return compareTerms(a.head, b.head) || compareTermLists(a.path, b.path);
  if (a.items) return compareTermLists(a.items, b.items);
  if (a.entries) return compareTermLists(a.entries.flat(), b.entries.flat());
  if (a.args) return compare(a.fnName, b.fnName) || compareTermLists(a.args, b.args);
  return 0;
}
function compareTermLists(a, b) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compareTerms(a[i], b[i]);
    if (order) return order;
  }
  return a.length - b.length;
}

function transformTerm(term, scope) {
  switch (term.kind) {
    case 'scalar': return term;
    case 'var': {
      const { ctx } = scope;
      if (!scope.map.has(term.name) && !term.wildcard &&
          (term.name === 'data' || term.name === 'input')) {
        return refTerm(term.name, []);
      }
      if (!scope.map.has(term.name) && !term.wildcard) {
        if (ctx.imports.has(term.name)) {
          const imported = ctx.imports.get(term.name);
          return refTerm(imported[0], imported.slice(1));
        }
        if (ctx.siblings.has(term.name)) {
          return refTerm('data', [...ctx.package, term.name]);
        }
      }
      if (term.wildcard) return term;
      return { kind: 'var', name: scope.resolveVarName(term.name, false) };
    }
    case 'ref': {
      const { ctx } = scope;
      let head = term.head;
      let prefix = [];
      if (head.kind === 'var' && !scope.map.has(head.name)) {
        if (head.name === 'data' || head.name === 'input') {
          // root document
        } else if (ctx.imports.has(head.name)) {
          const imported = ctx.imports.get(head.name);
          head = { kind: 'var', name: imported[0] };
          prefix = imported.slice(1).map(scalarTerm);
        } else if (ctx.siblings.has(head.name)) {
          head = { kind: 'var', name: 'data' };
          prefix = [...ctx.package.map(scalarTerm), scalarTerm(term.head.name)];
        } else {
          head = { kind: 'var', name: scope.resolveVarName(head.name, false) };
        }
      } else if (head.kind === 'var') {
        head = { kind: 'var', name: scope.resolveVarName(head.name, false) };
      } else {
        head = transformTerm(head, scope);
      }
      const path = [...prefix, ...term.path.map((seg) => transformTerm(seg, scope))];
      return { kind: 'ref', head, path };
    }
    case 'call': {
      if ((term.fnName === 'internal.member_2' || term.fnName === 'internal.member_3') &&
          term.args.length === Number(term.fnName.at(-1))) {
        const args = term.args.map((arg) => transformTerm(arg, scope));
        return { kind: 'member', key: args.length === 3 ? args[0] : null, value: args.at(-2), domain: args.at(-1) };
      }
      const target = resolveCallTarget(term, scope);
      const arity = callArity(target, scope.ctx.program);
      if (arity !== null && arity !== Infinity &&
          term.args.length !== arity && term.args.length !== arity + 1) {
        throw typeErr(`${term.fnName}: arity mismatch`);
      }
      const args = term.args.map((arg) => transformTerm(arg, scope));
      return { ...term, fnTerm: null, args, target, arity: arity === Infinity ? null : arity };
    }
    case 'array': return { ...term, items: term.items.map((t) => transformTerm(t, scope)) };
    case 'set': return { ...term, items: term.items.map((t) => transformTerm(t, scope)).sort(compareTerms) };
    case 'object': {
      const entries = [];
      const literalKeys = new Map();
      for (const [key, value] of term.entries) {
        const ground = groundValue(key, false);
        if (ground === UNDEF) {
          entries.push([key, value]);
          continue;
        }
        const id = keyOf(ground);
        const prior = literalKeys.get(id);
        if (prior) prior[1] = value;
        else {
          const entry = [key, value];
          literalKeys.set(id, entry);
          entries.push(entry);
        }
      }
      return { ...term, entries: entries.map(([key, value]) => [transformTerm(key, scope), transformTerm(value, scope)])
        .sort(([a], [b]) => compareTerms(a, b)) };
    }
    case 'member':
      return {
        ...term,
        key: term.key ? transformTerm(term.key, scope) : null,
        value: transformTerm(term.value, scope),
        domain: transformTerm(term.domain, scope),
      };
    case 'unify':
      return { ...term, lhs: transformTerm(term.lhs, scope), rhs: transformTerm(term.rhs, scope) };
    case 'assign':
      return transformAssign(term, scope);
    case 'template':
      return {
        ...term,
        parts: term.parts.map((p) => (p.str !== undefined ? p : transformLiteral(p, scope))),
      };
    case 'compr': {
      const captured = new Set();
      const child = scope.child({ capturedRenamed: captured, lexical: true });
      const body = transformBody(term.body, child);
      const out = { ...term, body, capturedRenamed: captured };
      const bound = checkBodySafety(body, captured);
      if (term.term) out.term = transformTerm(term.term, child);
      if (term.key) out.key = transformTerm(term.key, child);
      if (term.value) out.value = transformTerm(term.value, child);
      scope.inheritCaptures(captured);
      captured.forEach((name) => bound.add(name));
      checkHeadSafety([out.term, out.key, out.value], bound);
      return out;
    }
    default:
      throw compileErr(`unsupported term kind ${term.kind}`);
  }
}

function assignmentVars(term) {
  if (term.kind === 'var') return term.wildcard ? [] : [term.name];
  if (term.kind === 'array') return term.items.flatMap(assignmentVars);
  if (term.kind === 'object') return [...term.entries].sort(([a], [b]) => compareTerms(a, b))
    .flatMap(([, value]) => assignmentVars(value));
  throw compileErr('cannot assign to ' + (term.kind === 'scalar' ? typeName(term.value) : term.kind));
}

function transformAssign(term, scope) {
  const rhs = transformTerm(term.rhs, scope);
  for (const name of assignmentVars(term.lhs)) scope.declare(name, 'assign');
  const lhs = transformPattern(term.lhs, scope);
  return { ...term, lhs, rhs };
}

function resolveWithTarget(parts, scope) {
  const { ctx } = scope;
  const head = parts[0];
  if (head === 'input') return { kind: 'input', path: parts.slice(1) };
  if (head === 'data') return { kind: 'data', path: parts.slice(1) };
  if (ctx.imports.has(head)) {
    const imported = ctx.imports.get(head);
    return { kind: imported[0], path: [...imported.slice(1), ...parts.slice(1)] };
  }
  if (ctx.siblings.has(head)) return { kind: 'data', path: [...ctx.package, ...parts] };
  const joined = parts.join('.');
  if (BUILTINS.has(joined)) return { kind: 'builtin', name: joined };
  throw compileErr(`with target ${joined} is not defined`);
}

// If a with-value names a function/builtin, return its descriptor.
function withValueFunction(term, scope) {
  const name = refName(term);
  if (!name) return null;
  const parts = refParts(term, name);
  const { ctx } = scope;
  if (scope.map.has(parts[0])) return null;
  if (parts[0] === 'data') {
    const set = ctx.program.ruleSets.get(pathKey(parts.slice(1)));
    return set && set.kind === 'function' ? { kind: 'function', path: parts.slice(1) } : null;
  }
  if (ctx.siblings.has(parts[0])) {
    const path = [...ctx.package, ...parts];
    const set = ctx.program.ruleSets.get(pathKey(path));
    return set && set.kind === 'function' ? { kind: 'function', path } : null;
  }
  if (ctx.imports.has(parts[0])) {
    const imported = ctx.imports.get(parts[0]);
    if (imported[0] !== 'data') return null;
    const path = [...imported.slice(1), ...parts.slice(1)];
    const set = ctx.program.ruleSets.get(pathKey(path));
    return set && set.kind === 'function' ? { kind: 'function', path } : null;
  }
  if (BUILTINS.has(name)) return { kind: 'builtin', name };
  return null;
}

function transformLiteral(lit, scope) {
  const out = { ...lit, with: [] };
  if (lit.kind === 'some') {
    out.renamedVars = lit.vars.map((name) => scope.declare(name, 'some'));
  } else if (lit.kind === 'someIn') {
    out.domain = transformTerm(lit.domain, scope);
    const vars = [...collectPatternVars(lit.key), ...collectPatternVars(lit.value)];
    for (const name of new Set(vars)) scope.declare(name, 'some in');
    out.key = lit.key ? transformPattern(lit.key, scope) : null;
    out.value = transformPattern(lit.value, scope);
  } else if (lit.kind === 'every') {
    out.domain = transformTerm(lit.domain, scope);
    const captured = new Set();
    const child = scope.child({ capturedRenamed: captured });
    const vars = [...collectPatternVars(lit.key), ...collectPatternVars(lit.value)];
    for (const name of vars) {
      child.map.set(name, fresh(name));
      child.declaredHere.add(name);
    }
    out.key = lit.key ? transformPattern(lit.key, child) : null;
    out.value = transformPattern(lit.value, child);
    out.body = transformBody(lit.body, child);
    out.capturedRenamed = captured;
  } else if (lit.kind === 'notBody') {
    const captured = new Set();
    const child = scope.child({ capturedRenamed: captured });
    out.body = transformBody(lit.body, child);
    checkBodySafety(out.body, captured);
    out.capturedRenamed = captured;
  } else if (lit.negated) {
    if (lit.term.kind === 'assign') throw compileErr('cannot assign vars inside negated expression');
    const captured = new Set();
    const child = scope.child({ capturedRenamed: captured });
    // Named variables in negation must be bound outside it.
    shallowNames(lit.term, child.captureNames);
    out.term = transformTerm(lit.term, child);
    out.capturedRenamed = captured;
  } else {
    out.term = transformTerm(lit.term, scope);
  }
  if (out.capturedRenamed) scope.inheritCaptures(out.capturedRenamed);
  for (const modifier of lit.with) {
    const target = resolveWithTarget(modifier.target, scope);
    const valueFunction = withValueFunction(modifier.value, scope);
    if (target.kind === 'builtin' && BUILTINS.get(target.name).relation) {
      throw compileErr('with keyword replacing built-in function: target must not be a relation');
    }
    if (valueFunction) {
      const original = target.kind === 'data' ? { ...target, kind: 'function' } : target;
      const arity = original.kind === 'input' ? null : callArity(original, scope.ctx.program);
      if (arity === null || arity !== callArity(valueFunction, scope.ctx.program)) {
        throw typeErr('with: replacement function arity mismatch');
      }
    }
    out.with.push({
      target,
      valueFunction,
      value: valueFunction ? null : transformTerm(modifier.value, scope),
    });
  }
  return out;
}

function transformBody(body, scope) {
  body.forEach((lit, index) => {
    const call = lit.term;
    if (call?.kind === 'call' && ['eq', 'assign'].includes(call.fnName) && call.args.length === 2 &&
        !scope.ctx.siblings.has(call.fnName) && !scope.ctx.imports.has(call.fnName)) {
      lit.term = { kind: call.fnName === 'eq' ? 'unify' : 'assign', lhs: call.args[0], rhs: call.args[1] };
    }
    if (lit.negated) return;
    let names = [];
    if (lit.kind === 'some') names = lit.vars;
    else if (lit.kind === 'someIn') {
      names = [...collectPatternVars(lit.key), ...collectPatternVars(lit.value)];
    } else if (lit.kind === 'expr' && lit.term.kind === 'assign') {
      names = assignmentVars(lit.term.lhs);
    }
    for (const name of names) {
      if (scope.declaredHere.has(name) || scope.pendingDeclarations.has(name)) continue;
      scope.pendingDeclarations.set(name, index);
      if (scope.map.has(name)) scope.outerRenamed.set(name, scope.map.get(name));
      const renamed = fresh(name);
      scope.map.set(name, renamed);
      if (scope.declaredOriginals) scope.declaredOriginals.set(name, renamed);
    }
  });
  const perLiteral = body.map((lit) => shallowNames(lit));
  const result = body.map((lit, i) => {
    scope.otherNames = new Set();
    perLiteral.forEach((names, j) => {
      if (j !== i) names.forEach((n) => scope.otherNames.add(n));
    });
    return transformLiteral(lit, scope);
  });
  for (const lit of result) {
    if (lit.kind !== 'some') continue;
    for (const name of lit.renamedVars) {
      if (!result.some((other) => other !== lit && (shallowNames(other).has(name) ||
          other.capturedRenamed?.has(name)))) {
        throw compileErr(`declared var ${name.split('#')[0]} unused`);
      }
    }
  }
  return result;
}

// ---- program assembly ------------------------------------------------------------
function moduleContext(mod, program, siblingsByPackage) {
  const imports = new Map();
  for (const imp of mod.imports) {
    const path = imp.path;
    if (path[0] === 'future' || path[0] === 'rego') continue; // no-op imports
    if (path[0] !== 'data' && path[0] !== 'input') {
      throw compileErr(`import path must start with data or input: ${path.join('.')}`);
    }
    const alias = imp.alias ?? path[path.length - 1];
    if (imports.has(alias)) throw compileErr(`import ${alias} conflict`);
    imports.set(alias, path);
  }
  return {
    package: mod.package,
    imports,
    siblings: siblingsByPackage.get(pathKey(mod.package)) ?? new Set(),
    program,
  };
}

// Ref indices produced by an earlier head segment are in scope for its value.
function checkHeadSafety(terms, bound) {
  for (const term of terms) {
    if (!term) continue;
    const io = termIO(term, bound);
    for (const name of io.requires) throw unsafeErr(`var ${name.split('#')[0]} is unsafe`);
    io.binds.forEach((name) => bound.add(name));
  }
}

function prepareRule(rule, ctx, program) {
  if (['input', 'data'].includes(rule.name)) throw compileErr('rules must not shadow ' + rule.name);
  // Determine kind and placement.
  const segments = [{ kind: 'scalar', value: rule.name }, ...rule.path];
  const ground = segments.map((segment) => groundValue(segment));
  let kind, prefixLength, keyTerm = null, restSegments = [];
  if (rule.args) {
    if (ground.includes(UNDEF)) throw compileErr('function name must be ground');
    kind = 'function';
    prefixLength = segments.length;
  } else if (rule.contains) {
    if (!ground.includes(UNDEF)) { kind = 'set'; prefixLength = segments.length; }
    else {
      kind = 'ref';
      prefixLength = ground.findIndex((g) => g === UNDEF);
      restSegments = segments.slice(prefixLength);
    }
  } else if (!ground.includes(UNDEF)) {
    kind = 'complete';
    prefixLength = segments.length;
  } else if (ground.slice(0, -1).every((g) => g !== UNDEF)) {
    kind = 'object';
    prefixLength = segments.length - 1;
    keyTerm = segments[segments.length - 1];
  } else {
    kind = 'ref';
    prefixLength = ground.findIndex((g) => g === UNDEF);
    restSegments = segments.slice(prefixLength);
  }
  if (rule.else && kind !== 'complete' && kind !== 'function') {
    throw parseErr('else is only allowed on complete rules and functions');
  }
  if (rule.default && kind !== 'complete' && kind !== 'function') {
    throw compileErr('default is only allowed on complete rules and functions');
  }
  const path = [...ctx.package, ...ground.slice(0, prefixLength)];

  const prepareOne = (r, isElse) => {
    const scope = new Scope(ctx);
    let args = null;
    if (r.args) {
      args = r.args.map((arg) => {
        const vars = collectPatternVars(arg);
        for (const name of vars) {
          if (['input', 'data'].includes(name)) throw compileErr('args must not shadow ' + name);
          if (scope.map.has(name)) continue;
          scope.map.set(name, fresh(name));
          scope.declaredHere.add(name);
        }
        return transformPattern(arg, scope);
      });
    }
    const body = transformBody(r.body, scope);
    // Head terms see body declarations; other head vars keep their names.
    const headScope = scope;
    shallowNames(r.body, headScope.otherNames);
    const value = r.value ? transformTerm(r.value, headScope) : null;
    const contains = r.contains ? transformTerm(r.contains, headScope) : null;
    const key = keyTerm && !isElse ? transformTerm(keyTerm, headScope) : null;
    const rest = restSegments.map((seg) => transformTerm(seg, headScope));
    const initialBound = new Set();
    if (args) args.forEach((a) => patternVars(a).forEach((v) => initialBound.add(v)));
    const bound = checkBodySafety(body, initialBound);
    checkNestedSafety(body);
    if (value) checkNestedSafety(value);
    checkHeadSafety([key, ...rest, value, contains], bound);
    return {
      body, value, contains, key, rest, args,
      line: r.line, module: r.module, text: r.text,
    };
  };

  const prepared = prepareOne(rule, false);
  prepared.kind = kind;
  prepared.path = path;
  prepared.default = rule.default;
  prepared.bracketHead = rule.bracketHead;
  prepared.elseChain = [];
  let elseRule = rule.else;
  while (elseRule) {
    prepared.elseChain.push(prepareOne(elseRule, true));
    elseRule = elseRule.else;
  }
  return prepared;
}

export function compileProgram(modules, queryBody) {
  const program = { modules, ruleSets: new Map(), tree: null, query: null, queryVars: [] };
  const siblingsByPackage = new Map();
  for (const mod of modules) {
    const key = pathKey(mod.package);
    if (!siblingsByPackage.has(key)) siblingsByPackage.set(key, new Set());
    for (const rule of mod.rules) siblingsByPackage.get(key).add(rule.name);
  }
  const contexts = modules.map((mod) => moduleContext(mod, program, siblingsByPackage));

  // First pass: kinds and paths, so calls can resolve arity / functions.
  // prepareRule also transforms bodies; call arity for sibling functions
  // needs ruleSets, so pre-register function arities first.
  for (let i = 0; i < modules.length; i++) {
    const mod = modules[i];
    for (const rule of mod.rules) {
      if (!rule.args) continue;
      const segments = [rule.name, ...rule.path.map((s) => groundValue(s))];
      if (segments.includes(UNDEF)) continue;
      const path = [...mod.package, ...segments];
      const key = pathKey(path);
      const existing = program.ruleSets.get(key);
      if (existing && existing.kind === 'function' && existing.arity !== rule.args.length) {
        throw typeErr(`conflicting rules data.${path.join('.')} found`);
      }
      if (!existing) {
        program.ruleSets.set(key, { path, kind: 'function', arity: rule.args.length, rules: [], defaultRule: null });
      }
    }
  }

  const preparedRules = [];
  const moduleOrder = modules.map((_, i) => i).sort((a, b) =>
    String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
  for (const i of moduleOrder) {
    for (const rule of modules[i].rules) {
      preparedRules.push(prepareRule(rule, contexts[i], program));
    }
  }

  // Build rule sets and the document tree.
  const root = { path: [], children: new Map(), ruleSet: null };
  program.tree = root;
  const nodeAt = (path) => {
    let node = root;
    for (const seg of path) {
      const key = nodeKey(seg);
      if (!node.children.has(key)) {
        node.children.set(key, { path: [...node.path, seg], children: new Map(), ruleSet: null });
      }
      node = node.children.get(key);
    }
    return node;
  };
  for (const mod of modules) nodeAt(mod.package);
  for (const rule of preparedRules) {
    const key = pathKey(rule.path);
    let set = program.ruleSets.get(key);
    if (!set) {
      set = { path: rule.path, kind: rule.kind, rules: [], defaultRule: null, arity: rule.args?.length };
      program.ruleSets.set(key, set);
    }
    if ((set.kind === 'object' && rule.kind === 'ref') ||
        (set.kind === 'ref' && rule.kind === 'object')) {
      set.kind = 'ref';
    } else if (set.kind !== rule.kind) {
      throw typeErr(`conflicting rules data.${rule.path.join('.')} found`);
    }
    if (rule.default) {
      if (set.defaultRule) {
        throw typeErr(`multiple default rules data.${rule.path.join('.')} found at ` +
          `${ruleLocation(set.defaultRule)}, ${ruleLocation(rule)}`);
      }
      set.defaultRule = rule;
    } else set.rules.push(rule);
    nodeAt(rule.path).ruleSet = set;
    if (rule.kind === 'complete' && rule.bracketHead) {
      nodeAt(rule.path.slice(0, -1)).groundObject = true;
    }
  }
  // Complete/set/function rules cannot have sub-rules.
  const checkTree = (node) => {
    if (node.ruleSet && node.children.size > 0 &&
        ['complete', 'set', 'function'].includes(node.ruleSet.kind)) {
      throw compileErr(`rule data.${node.path.join('.')} conflicts with sub-rules`);
    }
    node.children.forEach(checkTree);
  };
  checkTree(root);

  // Annotate function call arity for safety analysis.
  const annotate = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach(annotate); return; }
    for (const { target } of node.with ?? []) {
      if (target.kind === 'data' && target.path.some((_, i) =>
        i > 0 && program.ruleSets.has(pathKey(target.path.slice(0, i))))) {
        throw compileErr('with keyword cannot partially replace virtual document(s)');
      }
    }
    if (node.kind === 'ref' && node.head.name === 'data' && node.path.every((s) => s.kind === 'scalar')) {
      const path = node.path.map((s) => s.value);
      if (program.ruleSets.get(pathKey(path))?.kind === 'function') {
        throw typeErr(`undefined ref: data.${path.join('.')}`);
      }
    }
    if (node.kind === 'call' && node.target?.kind === 'function') {
      const set = program.ruleSets.get(pathKey(node.target.path));
      if (!set || set.kind !== 'function') {
        throw typeErr(`undefined function data.${node.target.path.join('.')}`);
      }
      node.arity = set.arity;
      if (node.args.length !== set.arity && node.args.length !== set.arity + 1) {
        throw typeErr(`function data.${node.target.path.join('.')} arity mismatch`);
      }
    }
    for (const value of Object.values(node)) {
      if (value && typeof value === 'object') annotate(value);
    }
  };
  preparedRules.forEach((rule) => {
    annotate(rule.body);
    annotate(rule.value);
    annotate(rule.contains);
    annotate(rule.key);
    annotate(rule.rest);
    rule.elseChain.forEach((e) => { annotate(e.body); annotate(e.value); });
  });

  checkRecursion(program, preparedRules);

  // Query.
  const queryCtx = { package: [], imports: new Map(), siblings: new Set(), program };
  const declaredOriginals = new Map();
  const queryScope = new Scope(queryCtx, { declaredOriginals });
  const query = transformBody(queryBody, queryScope);
  annotate(query);
  checkBodySafety(query);
  checkNestedSafety(query);
  if (query.length === 1 && query[0].kind === 'expr' && !query[0].negated) {
    query[0].captureFalse = !hasIteratingRef(query[0].term) &&
      !query[0].with.some((modifier) => hasIteratingRef(modifier.value));
  }
  program.query = query;
  const originals = new Set();
  queryBody.forEach((lit) => shallowNames(lit, originals));
  program.queryVars = [...originals].map((name) => ({
    original: name,
    renamed: declaredOriginals.get(name) ?? name,
  }));
  return program;
}

function hasIteratingRef(node) {
  if (!node || typeof node !== 'object' || node.kind === 'compr') return false;
  if (node.kind === 'ref' && node.path.some((segment) => shallowNames(segment).size || segment.wildcard)) {
    return true;
  }
  return Object.values(node).some(hasIteratingRef);
}

function referencedDataPaths(node, constants, into = []) {
  if (!node || typeof node !== 'object') return into;
  if (Array.isArray(node)) { node.forEach((n) => referencedDataPaths(n, constants, into)); return into; }
  if (node.kind === 'ref' && node.head.kind === 'var' && node.head.name === 'data') {
    const path = [];
    for (const seg of node.path) {
      const g = seg.kind === 'var' && constants.has(seg.name) ? constants.get(seg.name) : groundValue(seg);
      if (g === UNDEF) break;
      path.push(g);
    }
    into.push(path);
  }
  if (node.kind === 'call' && node.target?.kind === 'function') into.push(node.target.path);
  for (const value of Object.values(node)) {
    if (value && typeof value === 'object') referencedDataPaths(value, constants, into);
  }
  return into;
}
const isPrefix = (a, b) => a.length <= b.length && a.every((seg, i) => nodeKey(seg) === nodeKey(b[i]));

function ruleReferences(rule) {
  const constants = new Map();
  for (const lit of rule.body) {
    if (lit.negated || lit.with.length || !['assign', 'unify'].includes(lit.term?.kind)) continue;
    const { lhs, rhs } = lit.term;
    if (lhs.kind === 'var' && rhs.kind === 'scalar') constants.set(lhs.name, rhs.value);
    if (rhs.kind === 'var' && lhs.kind === 'scalar') constants.set(rhs.name, lhs.value);
  }
  return referencedDataPaths([rule.body, rule.value, rule.contains, rule.key, rule.rest], constants);
}

function checkRecursion(program, preparedRules) {
  const sets = [...program.ruleSets.values()];
  const edges = new Map(sets.map((s) => [pathKey(s.path), new Set()]));
  for (const rule of preparedRules) {
    const from = pathKey(rule.path);
    const refs = [rule, ...rule.elseChain].flatMap(ruleReferences);
    for (const ref of refs) {
      for (const set of sets) {
        if (isPrefix(ref, set.path) || isPrefix(set.path, ref)) {
          edges.get(from).add(pathKey(set.path));
        }
      }
    }
  }
  const state = new Map(); // 0 unvisited, 1 in stack, 2 done
  const stack = [];
  const visit = (key) => {
    state.set(key, 1);
    stack.push(key);
    for (const next of edges.get(key) ?? []) {
      if (state.get(next) === 1) {
        const set = program.ruleSets.get(next);
        throw err('rego_recursion_error',
          `rule data.${set.path.join('.')} is recursive: ${[...stack, next].map((k) => 'data.' + program.ruleSets.get(k).path.join('.')).join(' -> ')}`);
      }
      if (!state.get(next)) visit(next);
    }
    stack.pop();
    state.set(key, 2);
  };
  for (const set of sets) if (!state.get(pathKey(set.path))) visit(pathKey(set.path));
}
