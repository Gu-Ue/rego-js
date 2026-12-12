// Recursive-descent parser for Rego v1 modules and queries.
import { tokenize } from './lexer.js';
import { Num, parseErr } from './value.js';

const INFIX = {
  in: [1, 'internal.member_2'], '==': [2, 'equal'], '!=': [2, 'neq'],
  '<': [2, 'lt'], '<=': [2, 'lte'], '>': [2, 'gt'], '>=': [2, 'gte'],
  '|': [3, 'or'], '&': [4, 'and'], '+': [5, 'plus'], '-': [5, 'minus'],
  '*': [6, 'mul'], '/': [6, 'div'], '%': [6, 'rem'],
};
const FUTURE_KEYWORDS = new Set(['contains', 'every', 'if', 'in', 'not', 'and', 'or']);

let wildcardCounter = 0;

function invalidDefaultTerm(term) {
  if (['ref', 'var', 'call'].includes(term.kind)) return term.kind;
  if (term.kind === 'array' || term.kind === 'set') return term.items.map(invalidDefaultTerm).find(Boolean);
  if (term.kind === 'object') return term.entries.flat().map(invalidDefaultTerm).find(Boolean);
}

export class Parser {
  constructor(text) {
    this.text = text;
    const { tokens, comments } = tokenize(text);
    this.tokens = tokens;
    this.comments = comments;
    this.pos = 0;
    this.notBodies = false;
  }
  peek(n = 0) { return this.tokens[Math.min(this.pos + n, this.tokens.length - 1)]; }
  next() { return this.tokens[this.pos++]; }
  at(value) { const t = this.peek(); return (t.type === 'punct' || t.type === 'keyword') && t.value === value; }
  atType(type) { return this.peek().type === type; }
  keywordRef() { return this.atType('keyword') && this.peek(1).value === '.'; }
  accept(value) { if (this.at(value)) return this.next(); return null; }
  expect(value) {
    if (!this.at(value)) this.fail(`expected ${value} but got ${this.describe(this.peek())}`);
    return this.next();
  }
  describe(t) { return t.type === 'eof' ? 'end of input' : JSON.stringify(t.text); }
  fail(message) {
    const t = this.peek();
    throw parseErr(`${message} at ${t.line}:${t.col}`);
  }
  sliceFrom(startTok) {
    const last = this.tokens[this.pos - 1];
    return this.text.slice(startTok.start, last.end).trim();
  }

  // ---- modules ------------------------------------------------------------
  parseModule(index) {
    if (!this.accept('package')) this.fail('expected package');
    const pkg = this.parseDottedPath();
    const imports = [];
    const rules = [];
    for (;;) {
      while (this.accept(';')) { /* separators between rules */ }
      if (this.atType('eof')) break;
      if (this.at('import') && !this.keywordRef()) {
        if (rules.length > 0) this.fail('import must come before rules');
        this.next();
        const path = this.parseDottedPath();
        let alias = null;
        if (this.accept('as')) {
          const t = this.next();
          if (t.type !== 'ident' || t.value === 'data' || t.value === 'input') this.fail('expected import alias');
          alias = t.value;
        }
        const [root, group, keyword] = path;
        if (!['data', 'input', 'rego', 'future'].includes(root)) this.fail('invalid import root');
        if (root === 'rego' && (alias || path.length !== 2 || !['v1', 'v2'].includes(group))) {
          this.fail('invalid rego import');
        }
        if (root === 'future' && (alias || group !== 'keywords' || path.length > 3 ||
          (keyword && !FUTURE_KEYWORDS.has(keyword)))) this.fail('invalid future keyword import');
        if ((root === 'rego' && group === 'v2') || (root === 'future' && (!keyword || keyword === 'not'))) {
          this.notBodies = true;
        }
        imports.push({ path, alias });
        continue;
      }
      rules.push(this.parseRule(index));
    }
    return { package: pkg, imports, rules, comments: this.comments, index };
  }

  parseDottedPath() {
    const parts = [];
    for (;;) {
      const t = this.next();
      if (t.type === 'ident' || t.type === 'keyword') parts.push(t.value);
      else if (t.type === 'string') parts.push(t.value);
      else this.fail('expected a name in path');
      if (this.accept('.')) continue;
      while (this.accept('[')) {
        const s = this.next();
        if (s.type !== 'string') this.fail('expected string segment');
        parts.push(s.value);
        this.expect(']');
      }
      if (!this.accept('.')) break;
    }
    return parts;
  }

  parseRule(index) {
    const start = this.peek();
    const isDefault = !this.keywordRef() && !!this.accept('default');
    const keywordRef = this.keywordRef();
    const nameTok = this.next();
    if (nameTok.type !== 'ident' && !keywordRef) this.fail(`expected rule name but got ${this.describe(nameTok)}`);
    const path = [];
    let bracketHead = false;
    for (;;) {
      if (this.accept('.')) {
        bracketHead = false;
        const seg = this.next();
        if (seg.type !== 'ident' && seg.type !== 'keyword') this.fail('expected field name after .');
        path.push({ kind: 'scalar', value: seg.value });
      } else if (this.at('[')) {
        bracketHead = true;
        this.next();
        path.push(this.parseTerm());
        this.expect(']');
      } else break;
    }
    let args = null;
    if (this.at('(')) {
      this.next();
      args = [];
      if (!this.at(')')) {
        for (;;) {
          args.push(this.parseTerm());
          if (!this.accept(',')) break;
        }
      }
      this.expect(')');
    }
    const rule = {
      kind: 'rule', default: isDefault, name: nameTok.value, path, args, bracketHead,
      contains: null, value: null, body: [], else: null, module: index,
      line: start.line, col: start.col, text: '',
    };
    this.parseRuleTail(rule);
    if (isDefault) {
      const invalid = rule.value && invalidDefaultTerm(rule.value);
      if (invalid || (args && (args.some((arg) => arg.kind !== 'var') ||
          new Set(args.map((arg) => arg.name)).size !== args.length))) {
        this.fail('illegal default rule');
      }
    }
    // else chains
    let tail = rule;
    while (this.at('else') && !this.keywordRef()) {
      const elseStart = this.next();
      const elseRule = {
        kind: 'rule', default: false, name: rule.name, path: rule.path, args: rule.args,
        contains: null, value: null, body: [], else: null, module: index,
        line: elseStart.line, col: elseStart.col, text: '',
      };
      if (this.accept(':=') || this.accept('=')) elseRule.value = this.parseTerm();
      if (!this.keywordRef() && this.accept('if')) elseRule.body = this.parseRuleBody();
      else if (this.at('{')) this.fail('else body requires if in Rego v1');
      tail.else = elseRule;
      tail = elseRule;
    }
    rule.text = this.sliceFrom(start);
    return rule;
  }

  parseRuleTail(rule) {
    if (!this.keywordRef() && this.accept('contains')) rule.contains = this.parseTerm();
    else if (this.accept(':=') || this.accept('=')) rule.value = this.parseTerm();
    if (!this.keywordRef() && this.accept('if')) {
      if (rule.default) this.fail('default rule cannot have a body');
      rule.body = this.parseRuleBody();
    } else if (this.at('{')) this.fail('rule body requires if in Rego v1');
    else if (!rule.default && !rule.args && !rule.value && !rule.contains) this.fail('rule requires if or a value');
  }

  parseRuleBody() {
    if (this.at('{')) {
      const mark = this.pos;
      this.next();
      try { return this.parseBody('}'); }
      catch (error) {
        // A colon after the first term starts an object expression.
        if (!this.at(':')) throw error;
        this.pos = mark;
      }
    }
    return [this.parseLiteral()];
  }

  // ---- bodies and literals --------------------------------------------------
  parseQuery() {
    const body = this.parseBody(null);
    if (!this.atType('eof')) this.fail(`unexpected ${this.describe(this.peek())}`);
    return body;
  }

  parseBody(close) {
    const literals = [];
    for (;;) {
      if (this.accept(';') && (!literals.length || this.atType('eof'))) this.fail('unexpected separator');
      if (close ? this.at(close) : this.atType('eof')) break;
      if (this.atType('eof')) this.fail(`expected ${close} but got end of input`);
      literals.push(this.parseLiteral());
      const t = this.peek();
      if (close ? this.at(close) : t.type === 'eof') continue;
      if (!close || this.at(';') || t.nl) continue;
      this.fail(`unexpected ${this.describe(t)}`);
    }
    if (close) this.expect(close);
    return literals;
  }

  parseLiteral() {
    const start = this.peek();
    let negated = false;
    if (!this.keywordRef() && this.accept('not')) negated = true;
    let lit;
    if (negated && this.notBodies && this.accept('{')) lit = { kind: 'notBody', body: this.parseBody('}') };
    else if (!negated && this.at('some') && !this.keywordRef()) lit = this.parseSome();
    else if (!negated && this.at('every') && !this.keywordRef()) lit = this.parseEvery();
    else {
      if (negated && (this.at('some') || this.at('every'))) this.fail('not cannot precede some/every');
      lit = { kind: 'expr', term: this.parseExprTerm() };
    }
    lit.negated = negated;
    if (negated) lit.improvedNot = this.notBodies;
    lit.with = [];
    while (this.at('with') && !this.keywordRef()) {
      this.next();
      const target = this.parseDottedPath();
      this.expect('as');
      const value = this.parseTerm();
      lit.with.push({ target, value });
    }
    lit.text = this.sliceFrom(start);
    lit.line = start.line;
    lit.col = start.col;
    return lit;
  }

  // A term, possibly `k, v in xs`, possibly `lhs = rhs` / `lhs := rhs`.
  parseExprTerm() {
    const first = this.parseTerm();
    let term = first;
    if (this.at(',')) {
      const mark = this.pos;
      this.next();
      const second = this.parseTerm(0, 'in');
      if (this.accept('in')) {
        term = this.parseKeyValueMembership(first, second);
      } else {
        this.pos = mark;
      }
    }
    if (this.accept(':=')) return { kind: 'assign', lhs: term, rhs: this.parseTerm() };
    if (this.at('=') && !this.peek().nl) {
      this.next();
      return { kind: 'unify', lhs: term, rhs: this.parseTerm() };
    }
    return term;
  }

  parseKeyValueMembership(key, value) {
    let term = { kind: 'member', key, value, domain: this.parseTerm(1) };
    while (this.accept('in')) {
      term = { kind: 'member', key: null, value: term, domain: this.parseTerm(1) };
    }
    return term;
  }

  parseSome() {
    this.expect('some');
    const first = this.parseTerm(0, 'in');
    if (this.accept('in')) {
      return { kind: 'someIn', key: null, value: first, domain: this.parseTerm() };
    }
    if (this.accept(',')) {
      const second = this.parseTerm(0, 'in');
      if (this.accept('in')) {
        return { kind: 'someIn', key: first, value: second, domain: this.parseTerm() };
      }
      const vars = [first, second];
      while (this.accept(',')) vars.push(this.parseTerm());
      for (const v of vars) if (v.kind !== 'var') this.fail('some expects variables');
      return { kind: 'some', vars: vars.map((v) => v.name) };
    }
    if (first.kind !== 'var') this.fail('some expects a variable');
    return { kind: 'some', vars: [first.name] };
  }

  parseEvery() {
    this.expect('every');
    const first = this.parseTerm(0, 'in');
    let key = null, value = first;
    if (this.accept(',')) { key = first; value = this.parseTerm(0, 'in'); }
    this.expect('in');
    const domain = this.parseTerm();
    this.expect('{');
    const body = this.parseBody('}');
    if (!body.length) this.fail('empty every body');
    return { kind: 'every', key, value, domain, body };
  }

  // ---- terms ----------------------------------------------------------------
  parseTerm(minPower = 0, exclude = null) {
    let left = this.parseOperand();
    for (;;) {
      const t = this.peek();
      if (t.nl && !this.at('-')) break;
      const op = (t.type === 'punct' || (t.type === 'keyword' && t.value === 'in')) ? t.value : null;
      if (!op || !(op in INFIX) || op === exclude) break;
      const [power, fn] = INFIX[op];
      if (power <= minPower) break;
      this.next();
      const right = this.parseTerm(power, exclude);
      if (fn === 'internal.member_2') {
        left = { kind: 'member', key: null, value: left, domain: right };
      } else {
        left = { kind: 'call', fnName: fn, args: [left, right], infix: op };
      }
    }
    return left;
  }

  parseOperand() {
    const t = this.peek();
    if (this.at('-')) {
      this.next();
      const n = this.peek();
      if (n.type === 'number' && !n.nl) {
        this.next();
        return { kind: 'scalar', value: new Num('-' + n.value.text) };
      }
      const operand = this.parseOperand();
      return { kind: 'call', fnName: 'minus', args: [{ kind: 'scalar', value: new Num('0') }, operand], infix: null };
    }
    let node;
    if (t.type === 'number' || t.type === 'string') {
      this.next();
      node = { kind: 'scalar', value: t.value };
    } else if (t.type === 'keyword' && !this.keywordRef() && (t.value === 'true' || t.value === 'false' || t.value === 'null')) {
      this.next();
      node = { kind: 'scalar', value: t.value === 'null' ? null : t.value === 'true' };
    } else if (t.type === 'template') {
      this.next();
      node = {
        kind: 'template',
        parts: t.value.parts.map((p) => {
          if (p.str !== undefined) return { str: p.str };
          const sub = new Parser(p.expr);
          const part = sub.parseLiteral();
          if (part.kind !== 'expr') sub.fail('expected interpolation expression');
          if (!sub.atType('eof')) sub.fail('unexpected token in template interpolation');
          return part;
        }),
      };
    } else if (this.at('[')) {
      node = this.parseArrayLike();
    } else if (this.at('{')) {
      node = this.parseObjectLike();
    } else if (this.at('(')) {
      this.next();
      node = this.parseTerm();
      if (this.at(',')) { // (k, v in xs)
        const mark = this.pos;
        this.next();
        const second = this.parseTerm(0, 'in');
        if (this.accept('in')) {
          node = this.parseKeyValueMembership(node, second);
        } else this.pos = mark;
      }
      this.expect(')');
    } else if (t.type === 'ident' || this.keywordRef() ||
        (t.type === 'keyword' && t.value === 'contains' && this.peek(1).value === '(')) {
      this.next();
      if (t.value === 'set' && this.at('(') && this.peek(1).value === ')') {
        this.next(); this.next();
        node = { kind: 'set', items: [] };
      } else if (t.value === '_') {
        node = { kind: 'var', name: '_$' + (++wildcardCounter), wildcard: true };
      } else {
        node = { kind: 'var', name: t.value };
      }
    } else {
      this.fail(`unexpected ${this.describe(t)}`);
    }
    return this.parseSuffixes(node);
  }

  parseSuffixes(node) {
    for (;;) {
      if (this.at('.') && !this.peek().nl) {
        this.next();
        const seg = this.next();
        if (seg.type !== 'ident' && seg.type !== 'keyword') this.fail('expected field name after .');
        node = this.appendSegment(node, { kind: 'scalar', value: seg.value });
      } else if (this.at('[') && !this.peek().nl) {
        this.next();
        const seg = this.parseTerm();
        this.expect(']');
        node = this.appendSegment(node, seg);
      } else if (this.at('(') && !this.peek().nl && (node.kind === 'var' || node.kind === 'ref')) {
        this.next();
        const args = [];
        if (!this.at(')')) {
          for (;;) {
            args.push(this.parseTerm());
            if (!this.accept(',')) break;
          }
        }
        this.expect(')');
        node = { kind: 'call', fnName: refName(node), fnTerm: node, args, infix: null };
      } else break;
    }
    return node;
  }

  appendSegment(node, seg) {
    if (node.kind === 'ref') { node.path.push(seg); return node; }
    return { kind: 'ref', head: node, path: [seg] };
  }

  parseArrayLike() {
    this.expect('[');
    if (this.accept(']')) return { kind: 'array', items: [] };
    const first = this.parseTerm(0, '|');
    if (this.accept('|')) {
      if (this.at(']') || this.at('}')) this.fail('empty comprehension body');
      const body = this.parseBody(']');
      return { kind: 'compr', form: 'array', term: first, body };
    }
    const items = [first];
    while (this.accept(',')) {
      if (this.at(']')) break;
      items.push(this.parseTerm());
    }
    this.expect(']');
    return { kind: 'array', items };
  }

  parseObjectLike() {
    this.expect('{');
    if (this.accept('}')) return { kind: 'object', entries: [] };
    const firstKey = this.parseTerm(0, '|');
    let firstValue = null;
    if (this.accept(':')) firstValue = this.parseTerm(0, '|');
    if (this.accept('|')) {
      if (this.at(']') || this.at('}')) this.fail('empty comprehension body');
      const body = this.parseBody('}');
      if (firstValue !== null) return { kind: 'compr', form: 'object', key: firstKey, value: firstValue, body };
      return { kind: 'compr', form: 'set', term: firstKey, body };
    }
    if (firstValue !== null) {
      const entries = [[firstKey, firstValue]];
      while (this.accept(',')) {
        if (this.at('}')) break;
        const k = this.parseTerm();
        this.expect(':');
        entries.push([k, this.parseTerm()]);
      }
      this.expect('}');
      return { kind: 'object', entries };
    }
    const items = [firstKey];
    while (this.accept(',')) {
      if (this.at('}')) break;
      const item = this.parseTerm();
      if (this.at(':')) this.fail('cannot mix set and object entries');
      items.push(item);
    }
    this.expect('}');
    return { kind: 'set', items };
  }
}

// Dotted name of a var/ref whose segments are all ground strings, else null.
export function refName(node) {
  if (node.kind === 'var') return node.name;
  if (node.kind === 'ref' && node.head.kind === 'var' &&
      node.path.every((s) => s.kind === 'scalar' && typeof s.value === 'string')) {
    return [node.head.name, ...node.path.map((s) => s.value)].join('.');
  }
  return null;
}

export function parseModule(text, index) {
  return new Parser(text).parseModule(index);
}
export function parseQuery(text) {
  return new Parser(text).parseQuery();
}
