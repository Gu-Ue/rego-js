// Test suite: node test/run.mjs  (also `npm test`)
import assert from 'node:assert/strict';
import { rego, RegoError } from '../src/index.js';

let passed = 0;
let failed = 0;
const failures = [];
function check(name, fn) {
  try {
    fn();
    passed++;
  } catch (e) {
    failed++;
    failures.push(`${name}: ${e.message}`);
  }
}
const rows = (query, opts = {}) => JSON.parse(rego({ query, ...opts }));
const val = (query, opts) => rows(query, opts)[0].expressions[0].value;
const binds = (query, opts) => rows(query, opts).map((r) => r.bindings);
const one = (query, opts) => rows(query, opts)[0].bindings;
const undef = (query, opts) => assert.equal(rego({ query, ...opts }), '[]');
const errCode = (query, code, opts = {}) => {
  try {
    rego({ query, ...opts });
  } catch (e) {
    assert.ok(e instanceof RegoError, `expected RegoError, got ${e}`);
    assert.equal(e.code, code, `message: ${e.message}`);
    return;
  }
  assert.fail(`expected ${code} error, query succeeded`);
};
const mod = (body, query, opts = {}) => rows(query, { modules: [body], ...opts });
const modVal = (body, query, opts) => mod(body, query, opts)[0].expressions[0].value;

// ---- scalars, arithmetic, exact numbers --------------------------------------
const arith = [
  ['1 + 2', 3], ['7 - 10', -3], ['3 * 4', 12], ['7 / 2', 3.5], ['7 % 3', 1],
  ['-7 % 3', -1], ['2 + 3 * 4', 14], ['(2 + 3) * 4', 20], ['10 - 4 - 3', 3],
  ['2 * 3 % 4', 2], ['-5', -5], ['-(3 + 1)', -4], ['1.5 + 1.5', 3],
  ['0.1 + 0.2', 0.3], ['1000000 * 1000000', 1000000000000],
  ['abs(-3)', 3], ['abs(3)', 3], ['ceil(1.2)', 2], ['ceil(-1.2)', -1],
  ['floor(1.8)', 1], ['floor(-1.2)', -2], ['round(2.5)', 3], ['round(2.4)', 2],
  ['round(-2.5)', -3], ['1e3', 1000], ['1.5e-2', 0.015],
];
for (const [expr, expected] of arith) {
  check(`arith ${expr}`, () => assert.equal(val(`x := ${expr}`) !== undefined && one(`x := ${expr}`).x, expected));
}
check('exact big integer addition', () => {
  assert.ok(rego({ query: 'x := 123456789012345678901234567890 + 1' })
    .includes('123456789012345678901234567891'));
});
check('exact decimal multiplication', () => {
  assert.ok(rego({ query: 'x := 0.1 * 0.1' }).includes('"x":0.01'));
});
check('number equality 1 == 1.0 == 1e0', () => {
  assert.equal(val('1 == 1.0'), true);
  assert.equal(val('1 == 1e0'), true);
  assert.equal(val('{1, 1.0, 1e0} == {1}'), true);
});
check('literal number text preserved', () => {
  assert.ok(rego({ query: 'x := 1.0' }).includes('"x":1.0'));
});
check('division exact terminating', () => assert.equal(one('x := 1 / 8').x, 0.125));
check('division by zero undefined non-strict', () => undef('x := 1 / 0'));
check('division by zero strict', () => errCode('x := 1 / 0', 'eval_builtin_error', { strict: true }));
check('rem by zero strict', () => errCode('x := 1 % 0', 'eval_builtin_error', { strict: true }));

// ---- comparison and ordering ---------------------------------------------------
const comparisons = [
  ['1 < 2', true], ['2 <= 2', true], ['3 > 4', false], ['3 >= 3', true],
  ['1 != 2', true], ['"a" < "b"', true], ['null < false', true],
  ['false < true', true], ['true < 0', true], ['0 < ""', true],
  ['"" < []', true], ['[] < {}', true], ['{} < set()', true],
  ['[1, 2] < [1, 3]', true], ['[1] < [1, 0]', true],
  ['{"a": 1} < {"a": 2}', true], ['{1, 2} < {1, 3}', true],
  ['{1, 2} == {2, 1}', true], ['{"a": 1, "b": 2} == {"b": 2, "a": 1}', true],
  ['[1, [2]] == [1, [2]]', true], ['null == null', true],
];
for (const [expr, expected] of comparisons) {
  check(`compare ${expr}`, () => assert.equal(one(`x := ${expr}`).x, expected));
}
check('sort mixed types OPA order', () => {
  assert.deepEqual(one('x := sort([ "a", 1, null, true, [1], {"a": 1}, {1}, false])').x,
    [null, false, true, 1, 'a', [1], { a: 1 }, [1]]);
});

// ---- collections, refs, iteration ----------------------------------------------
check('array index', () => assert.equal(val('[10, 20, 30][1]'), 20));
check('object ref dot', () => assert.equal(val('{"a": {"b": 2}}.a.b'), 2));
check('object ref bracket', () => assert.equal(val('{"a b": 3}["a b"]'), 3));
check('set membership ref', () => assert.equal(val('{1, 2}[2]'), 2));
check('undefined ref', () => undef('{"a": 1}.b'));
check('undefined index', () => undef('[1][5]'));
check('iterate array', () => assert.deepEqual(binds('x := [3, 1][_]'), [{ x: 1 }, { x: 3 }]));
check('iterate object keys sorted rows', () => {
  assert.deepEqual(binds('v := {"b": 2, "a": 1}[k]'), [{ k: 'a', v: 1 }, { k: 'b', v: 2 }]);
});
check('iterate set', () => assert.deepEqual(binds('x := {3, 1, 2}[_]'), [{ x: 1 }, { x: 2 }, { x: 3 }]));
check('empty set literal', () => assert.deepEqual(one('x := set()').x, []));
check('empty object literal', () => assert.deepEqual(one('x := {}').x, {}));
check('object non-string keys encoding', () => {
  assert.deepEqual(one('x := {1: "a", true: "b"}').x, { true: 'b', 1: 'a' });
});
check('nested collection equality', () => assert.equal(val('{"a": {1, 2}} == {"a": {2, 1}}'), true));
check('object duplicate key same value', () => assert.deepEqual(one('x := {"a": 1, "a": 1}').x, { a: 1 }));
check('object duplicate literal key takes the last value', () => assert.deepEqual(one('x := {"a": 1, "a": 2}').x, { a: 2 }));
check('keyword as field name', () => {
  assert.equal(val('input.default', { input: '{"default": 7}' }), 7);
  assert.equal(val('input.if', { input: '{"if": 8}' }), 8);
});

// ---- unification and destructuring ----------------------------------------------
check('unify var', () => assert.deepEqual(one('x = 42'), { x: 42 }));
check('unify destructure array', () => assert.deepEqual(one('[x, [y, z]] = [1, [2, 3]]'), { x: 1, y: 2, z: 3 }));
check('unify destructure object', () => assert.deepEqual(one('{"a": x, "b": [y]} = {"a": 1, "b": [2]}'), { x: 1, y: 2 }));
check('unify repeated var match', () => assert.deepEqual(one('[x, x] = [3, 3]'), { x: 3 }));
check('unify repeated var mismatch', () => undef('[x, x] = [3, 4]'));
check('unify object key bound by iteration', () =>
  assert.deepEqual(binds('some k in ["a", "b"]; {k:v} = {k: {"a":1,"b":2}[k]}'), [{ k: 'a', v: 1 }, { k: 'b', v: 2 }]));
check('assign destructure', () => assert.deepEqual(one('[x, y] := [1, 2]'), { x: 1, y: 2 }));
check('assign object destructure', () => assert.deepEqual(one('{"a": x} := {"a": 9}'), { x: 9 }));
check('unify both patterns', () => assert.deepEqual(one('[x, 2] = [1, y]'), { x: 1, y: 2 }));
check('unify var var reorder', () => assert.deepEqual(one('x = y; y = 5'), { x: 5, y: 5 }));
check('unify ref iteration', () => {
  assert.deepEqual(binds('x = [10, 20][i]'), [{ i: 0, x: 10 }, { i: 1, x: 20 }]);
});
check('assign twice compile error', () => errCode('x := 1; x := 2', 'rego_compile_error'));
check('referenced before assign', () => errCode('x == 1; x := 1', 'rego_compile_error'));
check('unsafe var comparison', () => errCode('x == 1', 'rego_unsafe_var_error'));
check('unsafe var alone', () => errCode('x', 'rego_unsafe_var_error'));

// ---- membership, some, every, not -------------------------------------------------
check('some in array binds', () => assert.deepEqual(binds('some x in [2, 1]'), [{ x: 1 }, { x: 2 }]));
check('some in object k v', () => assert.deepEqual(binds('some k, v in {"a": 1}'), [{ k: 'a', v: 1 }]));
check('in set ground true', () => assert.equal(val('2 in {1, 2}'), true));
check('in ground false captured as a query value', () => assert.equal(val('3 in [1, 2]'), false));
check('in assigned boolean', () => assert.equal(one('x := 3 in [1, 2]').x, false));
check('some declaration', () => assert.deepEqual(one('some x; x = 4'), { x: 4 }));
check('some multiple', () => assert.deepEqual(one('some x, y; x = 1; y = 2'), { x: 1, y: 2 }));
check('some in', () => assert.deepEqual(binds('some x in [1, 2, 3]; x != 2'), [{ x: 1 }, { x: 3 }]));
check('some k v in', () => assert.deepEqual(binds('some k, v in {"a": 1, "b": 2}; v > 1'), [{ k: 'b', v: 2 }]));
check('some in pattern', () => assert.deepEqual(binds('some [x, y] in [[1, 2], [3, 4]]'),
  [{ x: 1, y: 2 }, { x: 3, y: 4 }]));
check('every true', () => assert.equal(rows('every x in [1, 2] { x > 0 }').length, 1));
check('every false', () => undef('every x in [1, -2] { x > 0 }'));
check('every empty', () => assert.equal(rows('every x in [] { x > 0 }').length, 1));
check('every k v', () => assert.equal(rows('every k, v in {"a": 1} { v == 1 }').length, 1));
check('every captured var', () => {
  assert.equal(rows('limit := 10; every x in [1, 2] { x < limit }').length, 1);
  undef('limit := 1; every x in [1, 2] { x < limit }');
});
check('not undefined', () => assert.equal(rows('not input.x').length, 1));
check('not defined false', () => undef('not true'));
check('not false holds', () => assert.equal(rows('not false').length, 1));
check('not with captured var reorder', () => {
  assert.equal(rows('not data.a[x]; x := "b"', { data: '{"a": {"c": 1}}' }).length, 1);
  undef('not data.a[x]; x := "c"', { data: '{"a": {"c": 1}}' });
});
check('not existential', () => {
  assert.equal(rows('not data.a[_]', { data: '{"a": {}}' }).length, 1);
  undef('not data.a[_]', { data: '{"a": {"b": 1}}' });
});

// ---- comprehensions -----------------------------------------------------------------
check('array compr', () => assert.deepEqual(one('x := [y * 2 | some y in [3, 1, 2]]').x, [6, 2, 4]));
check('set compr', () => assert.deepEqual(one('x := {y % 2 | some y in [1, 2, 3, 4]}').x, [0, 1]));
check('object compr', () => assert.deepEqual(one('x := {k: v * 2 | some k, v in {"a": 1}}').x, { a: 2 }));
check('compr capture', () => assert.deepEqual(one('n := 10; x := [y + n | some y in [1, 2]]').x, [11, 12]));
check('compr shadowing', () => {
  assert.deepEqual(one('x := 99; ys := [x | x := [1, 2][_]]').ys, [1, 2]);
  assert.equal(one('x := 99; ys := [x | x := [1, 2][_]]').x, 99);
});
check('compr empty', () => assert.deepEqual(one('x := [y | some y in []; y > 0]').x, []));
check('object compr conflict', () => errCode('x := {1: y | some y in [1, 2]}', 'eval_conflict_error'));
check('nested compr', () => {
  assert.deepEqual(one('x := [[y | some y in row] | some row in [[1, 2], [3]]]').x, [[1, 2], [3]]);
});

// ---- rules: complete, default, else ---------------------------------------------------
const completeMod = `
package test
p := 1
q if { input.x > 0 }
r := "yes" if { input.x > 0 }
s = 5 if { input.x > 0 }
`;
check('complete rule', () => assert.equal(modVal(completeMod, 'data.test.p'), 1));
check('boolean rule true', () => assert.equal(modVal(completeMod, 'data.test.q', { input: '{"x": 1}' }), true));
check('boolean rule undefined', () => assert.equal(rego({ modules: [completeMod], input: '{"x": 0}', query: 'data.test.q' }), '[]'));
check('complete with body', () => assert.equal(modVal(completeMod, 'data.test.r', { input: '{"x": 1}' }), 'yes'));
check('complete equals form', () => assert.equal(modVal(completeMod, 'data.test.s', { input: '{"x": 1}' }), 5));
check('sibling rule reference', () => {
  assert.equal(modVal('package test\np := 2\nq := p + 1', 'data.test.q'), 3);
});
check('multiple definitions same value', () => {
  assert.equal(modVal('package test\np := 1 if { input.x }\np := 1 if { input.y }', 'data.test.p',
    { input: '{"x": true, "y": true}' }), 1);
});
check('complete conflict', () => {
  errCode('data.test.p', 'eval_conflict_error',
    { modules: ['package test\np := 1\np := 2'] });
});
check('default rule', () => {
  const m = 'package test\ndefault p := false\np if { input.x }';
  assert.equal(modVal(m, 'data.test.p', { input: '{"x": true}' }), true);
  assert.equal(mod('package test\ndefault p := false\np if { input.x }', 'x := data.test.p', { input: '{}' })[0].bindings.x, false);
});
check('default value rule', () => {
  const m = 'package test\ndefault p := "none"\np := "some" if { input.x }';
  assert.equal(modVal(m, 'data.test.p', { input: '{}' }), 'none');
});
check('else chain', () => {
  const m = `package test
p := "big" if { input.x > 10 } else := "medium" if { input.x > 5 } else := "small"`;
  assert.equal(modVal(m, 'data.test.p', { input: '{"x": 20}' }), 'big');
  assert.equal(modVal(m, 'data.test.p', { input: '{"x": 7}' }), 'medium');
  assert.equal(modVal(m, 'data.test.p', { input: '{"x": 1}' }), 'small');
});
check('else boolean', () => {
  const m = 'package test\np if { input.x > 0 } else if { input.x == 0 }';
  assert.equal(modVal(m, 'data.test.p', { input: '{"x": 0}' }), true);
  assert.equal(rego({ modules: [m], input: '{"x": -1}', query: 'data.test.p' }), '[]');
});
check('nested package', () => {
  assert.equal(modVal('package a.b.c\np := 1', 'data.a.b.c.p'), 1);
  assert.deepEqual(modVal('package a.b.c\np := 1', 'data.a'), { b: { c: { p: 1 } } });
});
check('ground multi-key head', () => {
  assert.equal(modVal('package test\np.q.r := 7', 'data.test.p.q.r'), 7);
  assert.deepEqual(modVal('package test\np.q.r := 7', 'data.test.p'), { q: { r: 7 } });
});
check('virtual document extent', () => {
  assert.deepEqual(modVal('package test\np := 1\nq contains 2', 'data.test'), { p: 1, q: [2] });
});
check('empty package extent', () => assert.deepEqual(modVal('package test', 'data.test'), {}));
check('base data merge with rules', () => {
  assert.deepEqual(modVal('package test\np := 1', 'data.test', { data: '{"test": {"base": 2}}' }),
    { base: 2, p: 1 });
});
check('base data only', () => assert.equal(val('data.x.y', { data: '{"x": {"y": 3}}' }), 3));
check('data iteration over virtual', () => {
  assert.deepEqual(binds('v := data.test[k]', { modules: ['package test\np := 1\nq := 2'] }),
    [{ k: 'p', v: 1 }, { k: 'q', v: 2 }]);
});

// ---- partial set / object / ref heads --------------------------------------------------
check('partial set', () => {
  const m = 'package test\np contains x if { some x in [3, 1, 2, 1] }';
  assert.deepEqual(modVal(m, 'data.test.p'), [1, 2, 3]);
});
check('partial set empty defined', () => {
  assert.deepEqual(modVal('package test\np contains 1 if { false }', 'data.test.p'), []);
});
check('partial set multiple rules', () => {
  const m = 'package test\np contains 1\np contains 2 if { input.x }';
  assert.deepEqual(modVal(m, 'data.test.p', { input: '{"x": true}' }), [1, 2]);
  assert.deepEqual(modVal(m, 'data.test.p', { input: '{}' }), [1]);
});
check('partial object', () => {
  const m = 'package test\np[k] := v if { some k, v in {"a": 1, "b": 2} }';
  assert.deepEqual(modVal(m, 'data.test.p'), { a: 1, b: 2 });
  assert.equal(modVal(m, 'data.test.p.b'), 2);
});
check('partial object boolean values', () => {
  const m = 'package test\np[k] if { some k in ["a", "b"] }';
  assert.deepEqual(modVal(m, 'data.test.p'), { a: true, b: true });
});
check('partial object conflict', () => {
  errCode('data.test.p', 'eval_conflict_error',
    { modules: ['package test\np["a"] := 1\np[k] := 2 if { k := "a" }'] });
});
check('partial object lookup avoids other conflict', () => {
  const m = 'package test\np["a"] := 1\np["a"] := 2\np["b"] := 3';
  assert.equal(modVal(m, 'data.test.p.b'), 3);
});
check('ref head rule', () => {
  const m = 'package test\np[x].q := x * 2 if { some x in [1, 2] }';
  assert.deepEqual(modVal(m, 'data.test.p'), { 1: { q: 2 }, 2: { q: 4 } });
});
check('ref head contains', () => {
  const m = 'package test\na.b contains x if { some x in [1, 2] }';
  assert.deepEqual(modVal(m, 'data.test.a'), { b: [1, 2] });
});
check('rule kind conflict compile', () => {
  errCode('data.test.p', 'rego_type_error',
    { modules: ['package test\np := 1\np contains 2'] });
});
check('recursion error', () => {
  errCode('data.test.p', 'rego_recursion_error',
    { modules: ['package test\np := q + 1\nq := p + 1'] });
});

// ---- functions ----------------------------------------------------------------------------
check('function basic', () => {
  assert.equal(modVal('package test\nf(x) := x * 2', 'data.test.f(21)'), 42);
});
check('function sibling call', () => {
  assert.equal(modVal('package test\nf(x) := x + 1\ng(x) := f(x) * 10', 'data.test.g(1)'), 20);
});
check('function pattern args', () => {
  const m = 'package test\nf([x, y]) := x + y\nf({"a": x}) := x';
  assert.equal(modVal(m, 'data.test.f([1, 2])'), 3);
  assert.equal(modVal(m, 'data.test.f({"a": 9})'), 9);
});
check('function literal dispatch', () => {
  const m = 'package test\nf(1) := "one"\nf(2) := "two"';
  assert.equal(modVal(m, 'data.test.f(2)'), 'two');
  assert.equal(rego({ modules: [m], query: 'data.test.f(3)' }), '[]');
});
check('function default', () => {
  const m = 'package test\ndefault f(x) := 0\nf(x) := x if { x > 0 }';
  assert.equal(modVal(m, 'data.test.f(-1)'), 0);
  assert.equal(modVal(m, 'data.test.f(5)'), 5);
});
check('function else', () => {
  const m = 'package test\nf(x) := "pos" if { x > 0 } else := "neg"';
  assert.equal(modVal(m, 'data.test.f(-1)'), 'neg');
});
check('function conflict', () => {
  errCode('data.test.f(1)', 'eval_conflict_error',
    { modules: ['package test\nf(x) := 1\nf(x) := 2'] });
});
check('function output arg', () => {
  assert.deepEqual(one('data.test.f(3, y)', { modules: ['package test\nf(x) := x + 1'] }), { y: 4 });
});
check('builtin output arg', () => assert.deepEqual(one('count([1, 2], n)'), { n: 2 }));
check('undefined function', () => errCode('nosuchfn(1)', 'rego_type_error'));
check('undefined data function', () => errCode('data.test.nope(1)', 'rego_type_error',
  { modules: ['package test\np := 1'] }));
check('arity mismatch', () => errCode('count([1], 2, 3)', 'rego_type_error'));

// ---- imports ---------------------------------------------------------------------------------
check('import data', () => {
  const modules = ['package lib\np := 5', 'package test\nimport data.lib\nq := lib.p + 1'];
  assert.equal(rows('data.test.q', { modules })[0].expressions[0].value, 6);
});
check('import as', () => {
  const modules = ['package lib\np := 5', 'package test\nimport data.lib as l\nq := l.p'];
  assert.equal(rows('data.test.q', { modules })[0].expressions[0].value, 5);
});
check('import input', () => {
  const m = 'package test\nimport input.user\np := user.name';
  assert.equal(modVal(m, 'data.test.p', { input: '{"user": {"name": "zi"}}' }), 'zi');
});
check('import rego.v1 noop', () => {
  assert.equal(modVal('package test\nimport rego.v1\np := 1', 'data.test.p'), 1);
});
check('import future.keywords noop', () => {
  assert.equal(modVal('package test\nimport future.keywords.in\np if { 1 in [1] }', 'data.test.p'), true);
});
check('import function', () => {
  const modules = ['package lib\nf(x) := x * 3', 'package test\nimport data.lib.f\np := f(2)'];
  assert.equal(rows('data.test.p', { modules })[0].expressions[0].value, 6);
});

// ---- with --------------------------------------------------------------------------------------
check('with input', () => {
  const m = 'package test\np := input.x + 1';
  assert.equal(modVal(m, 'data.test.p with input as {"x": 10}'), 11);
});
check('with input partial', () => {
  const m = 'package test\np := input.x + input.y';
  assert.equal(modVal(m, 'data.test.p with input.x as 1', { input: '{"x": 0, "y": 2}' }), 3);
});
check('with data rule', () => {
  const m = 'package test\np := 1\nq := p + 1';
  assert.equal(modVal(m, 'data.test.q with data.test.p as 10'), 11);
});
check('with data merge', () => {
  const m = 'package test\na.b := 1\np := data.test.a';
  assert.deepEqual(modVal(m, 'data.test.p with data.test.a as {"c": 2}'), { b: 1, c: 2 });
});
check('with data merge conflict', () => {
  errCode('data.test.p with data.test.a as {"b": 2}', 'eval_with_merge_error',
    { modules: ['package test\na.b := 1\np := data.test.a'] });
});
check('with function value', () => {
  const m = 'package test\nf(x) := x + 1\np := f(1)';
  assert.equal(modVal(m, 'data.test.p with data.test.f as 99'), 99);
});
check('with function replacement', () => {
  const m = 'package test\nf(x) := x + 1\ng(x) := x * 100\np := f(1)';
  assert.equal(modVal(m, 'data.test.p with data.test.f as data.test.g'), 100);
});
check('with builtin replacement', () => {
  assert.equal(val('count([1, 2, 3]) with count as 42'), 42);
});
check('with in negation', () => {
  const m = 'package test\np if { input.x }';
  assert.equal(rows('not data.test.p with input as {"x": false}', { modules: [m] }).length, 1);
});

// ---- strings, templates ---------------------------------------------------------------------------
check('string escapes', () => assert.equal(one('x := "a\\nb\\u0041"').x, 'a\nbA'));
check('raw string', () => assert.equal(one('x := `a\\nb`').x, 'a\\nb'));
check('unicode string count', () => assert.equal(one('x := count("a😀b")').x, 3));
check('template string', () => assert.equal(one('name := "zi"; x := $"hello {name}!"').x, 'hello zi!'));
check('template expr', () => assert.equal(one('x := $"sum={1 + 2}"').x, 'sum=3'));
check('template collection', () => assert.equal(one('x := $"v={[1, "a"]}"').x, 'v=[1, "a"]'));
check('template literal braces', () => assert.equal(one('x := $"\\{x}"').x, '{x}'));
check('comments', () => assert.equal(one('x := 1 # comment\ny := x + 1').y, 2));

// ---- builtins: collections ---------------------------------------------------------------------------
const builtinCases = [
  ['count([1, 2, 3])', 3], ['count({"a": 1})', 1], ['count({1, 2})', 2], ['count("hello")', 5],
  ['sum([1, 2, 3])', 6], ['sum([])', 0], ['product([2, 3, 4])', 24], ['product([])', 1],
  ['max([1, 9, 3])', 9], ['min({4, 2, 8})', 2], ['sort([3, 1, 2])', [1, 2, 3]],
  ['sort({3, 1})', [1, 3]], ['array.concat([1], [2, 3])', [1, 2, 3]],
  ['array.slice([1, 2, 3, 4], 1, 3)', [2, 3]], ['array.reverse([1, 2])', [2, 1]],
  ['array.flatten([1, [2, [3]], 4])', [1, 2, [3], 4]],
  ['{1, 2} & {2, 3}', [2]], ['{1} | {2}', [1, 2]], ['{1, 2, 3} - {2}', [1, 3]],
  ['intersection({{1, 2}, {2, 3}})', [2]], ['union({{1}, {2, 1}})', [1, 2]],
  ['object.get({"a": 1}, "a", 9)', 1], ['object.get({"a": 1}, "b", 9)', 9],
  ['object.get({"a": {"b": 2}}, ["a", "b"], 9)', 2],
  ['object.keys({"b": 1, "a": 2})', ['a', 'b']],
  ['object.remove({"a": 1, "b": 2}, {"a"})', { b: 2 }],
  ['object.filter({"a": 1, "b": 2}, ["b"])', { b: 2 }],
  ['object.union({"a": {"x": 1}}, {"a": {"y": 2}})', { a: { x: 1, y: 2 } }],
  ['object.union_n([{"a": 1}, {"b": 2}])', { a: 1, b: 2 }],
  ['object.subset({"a": {"b": 1, "c": 2}}, {"a": {"b": 1}})', true],
  ['object.subset({"a": 1}, {"a": 2})', false],
  ['all([true, true])', true], ['all([true, false])', false],
  ['any([false, true])', true], ['any([])', false],
  ['numbers.range(1, 4)', [1, 2, 3, 4]], ['numbers.range(3, 1)', [3, 2, 1]],
  ['numbers.range_step(0, 10, 3)', [0, 3, 6, 9]],
  ['to_number("42")', 42], ['to_number(true)', 1], ['format_int(255, 16)', 'ff'],
  ['format_int(5, 2)', '101'], ['bits.and(6, 3)', 2], ['bits.or(6, 3)', 7],
  ['bits.xor(6, 3)', 5], ['bits.negate(0)', -1], ['bits.lsh(1, 4)', 16], ['bits.rsh(16, 2)', 4],
  ['is_array([])', true], ['is_boolean(true)', true], ['is_null(null)', true],
  ['is_number(1)', true], ['is_object({})', true], ['is_set(set())', true],
  ['is_string("x")', true], ['is_string(1)', false], ['type_name({1})', 'set'],
  ['type_name(null)', 'null'], ['type_name([])', 'array'],
];
for (const [expr, expected] of builtinCases) {
  check(`builtin ${expr}`, () => assert.deepEqual(one(`x := ${expr}`).x, expected));
}
check('max empty undefined', () => undef('x := max([])'));
check('min empty undefined', () => undef('x := min(set())'));

// ---- builtins: strings --------------------------------------------------------------------------------
const stringCases = [
  ['concat("-", ["a", "b"])', 'a-b'], ['split("a,b,c", ",")', ['a', 'b', 'c']],
  ['strings.split_n("a,b,c", ",", 2)', ['a', 'b']],
  ['startswith("hello", "he")', true], ['endswith("hello", "lo")', true],
  ['strings.any_prefix_match("hello", ["x", "he"])', true],
  ['strings.any_suffix_match("hello", ["x", "lo"])', true],
  ['contains("hello", "ell")', true], ['indexof("hello", "l")', 2],
  ['indexof("hello", "z")', -1], ['indexof_n("hello", "l")', [2, 3]],
  ['strings.count("hello", "l")', 2], ['lower("AbC")', 'abc'], ['upper("AbC")', 'ABC'],
  ['trim("xxhixx", "x")', 'hi'], ['trim_left("xxhi", "x")', 'hi'],
  ['trim_right("hixx", "x")', 'hi'], ['trim_prefix("hello", "he")', 'llo'],
  ['trim_suffix("hello", "lo")', 'hel'], ['trim_space("  hi \\n")', 'hi'],
  ['replace("aaa", "a", "b")', 'bbb'],
  ['strings.replace_n({"a": "1", "b": "2"}, "ab")', '12'],
  ['substring("hello", 1, 3)', 'ell'], ['substring("hello", 2, -1)', 'llo'],
  ['strings.reverse("abc")', 'cba'],
  ['sprintf("%d", [42])', '42'], ['sprintf("%05d", [42])', '00042'],
  ['sprintf("%-5d|", [42])', '42   |'], ['sprintf("%s=%v", ["x", 1])', 'x=1'],
  ['sprintf("%q", ["a"])', '"a"'], ['sprintf("%.2f", [3.14159])', '3.14'],
  ['sprintf("%t", [true])', 'true'], ['sprintf("%x", [255])', 'ff'],
  ['sprintf("%%", [])', '%'], ['sprintf("%v", [[1, "a"]])', '[1, "a"]'],
  ['sprintf("%+d", [3])', '+3'], ['sprintf("%[2]s %[1]s", ["a", "b"])', 'b a'],
];
for (const [expr, expected] of stringCases) {
  check(`string builtin ${expr}`, () => assert.deepEqual(one(`x := ${expr}`).x, expected));
}

// ---- builtins: json, walk, graph ------------------------------------------------------------------------
check('json.marshal', () => assert.equal(one('x := json.marshal({"b": 1, "a": [1, 2]})').x, '{"a":[1,2],"b":1}'));
check('json.unmarshal', () => assert.deepEqual(one('x := json.unmarshal("{\\"a\\": 1}")').x, { a: 1 }));
check('json.is_valid true', () => assert.equal(one('x := json.is_valid("[1]")').x, true));
check('json.is_valid false', () => assert.equal(one('x := json.is_valid("[1")').x, false));
check('json.unmarshal invalid undefined', () => undef('x := json.unmarshal("nope")'));
check('json.unmarshal invalid strict', () => errCode('x := json.unmarshal("nope")', 'eval_builtin_error', { strict: true }));
check('json.filter', () => {
  assert.deepEqual(one('x := json.filter({"a": {"b": 1, "c": 2}, "d": 3}, ["/a/b"])').x, { a: { b: 1 } });
});
check('json.remove', () => {
  assert.deepEqual(one('x := json.remove({"a": {"b": 1, "c": 2}}, {["a", "b"]})').x, { a: { c: 2 } });
});
check('json.patch add replace remove', () => {
  const expr = 'json.patch({"a": 1}, [{"op": "add", "path": "/b", "value": 2}, {"op": "replace", "path": "/a", "value": 9}])';
  assert.deepEqual(one(`x := ${expr}`).x, { a: 9, b: 2 });
});
check('json.pointer_escape', () => assert.equal(one('x := json.pointer_escape("a/b~c")').x, 'a~1b~0c'));
check('walk relation', () => {
  const found = binds('walk({"a": [1]}, [path, value])');
  assert.equal(found.length, 3);
  assert.ok(found.some((b) => JSON.stringify(b.path) === '["a",0]' && b.value === 1));
});
check('graph.reachable', () => {
  assert.deepEqual(one('x := graph.reachable({"a": {"b"}, "b": {"c"}, "c": set()}, {"a"})').x, ['a', 'b', 'c']);
});
check('graph.reachable_paths', () => {
  const paths = one('x := graph.reachable_paths({"a": {"b"}, "b": set()}, {"a"})').x;
  assert.deepEqual(paths, [['a', 'b']]);
});

// ---- builtins: encoding, regex, glob, semver, units, net --------------------------------------------------
const wideCases = [
  ['base64.encode("hello")', 'aGVsbG8='], ['base64.decode("aGVsbG8=")', 'hello'],
  ['base64.is_valid("aGVsbG8=")', true], ['base64.is_valid("!!")', false],
  ['base64url.encode("hello?")', 'aGVsbG8_'], ['base64url.decode("aGVsbG8_")', 'hello?'],
  ['base64url.encode_no_pad("hi")', 'aGk'], ['hex.encode("hi")', '6869'],
  ['hex.decode("6869")', 'hi'],
  ['urlquery.encode("a b&c")', 'a+b%26c'], ['urlquery.decode("a+b%26c")', 'a b&c'],
  ['urlquery.encode_object({"a": ["1", "2"]})', 'a=1&a=2'],
  ['urlquery.decode_object("a=1&a=2")', { a: ['1', '2'] }],
  ['uri.is_valid("https://example.com/x")', true],
  ['regex.match("^h.llo$", "hello")', true], ['regex.match("z+", "hello")', false],
  ['regex.is_valid("[a-")', false], ['regex.find_n("[0-9]+", "a1 b22", -1)', ['1', '22']],
  ['regex.find_all_string_submatch_n("(a)(b)", "ab ab", -1)', [['ab', 'a', 'b'], ['ab', 'a', 'b']]],
  ['regex.split("[0-9]+", "a1b22c")', ['a', 'b', 'c']],
  ['regex.replace("hello 123", "[0-9]+", "X")', 'hello X'],
  ['regex.replace("a1", "([a-z])([0-9])", "$2$1")', '1a'],
  ['glob.match("*.txt", null, "a.txt")', true],
  ['glob.match("*.txt", ["."], "a.b.txt")', false],
  ['glob.match("a/*/c", ["/"], "a/b/c")', true],
  ['glob.match("a/**/c", ["/"], "a/b/d/c")', true],
  ['glob.match("{a,b}.txt", null, "b.txt")', true],
  ['glob.quote_meta("a*b")', 'a\\*b'],
  ['semver.is_valid("1.2.3")', true], ['semver.is_valid("1.2")', false],
  ['semver.compare("1.2.3", "1.2.4")', -1], ['semver.compare("2.0.0", "1.9.9")', 1],
  ['semver.compare("1.0.0-alpha", "1.0.0")', -1],
  ['units.parse("1KB")', 1000], ['units.parse("1KiB")', 1024],
  ['units.parse_bytes("1.5KB")', 1500],
  ['net.cidr_is_valid("10.0.0.0/8")', true], ['net.cidr_is_valid("10.0.0.0/33")', false],
  ['net.cidr_contains("10.0.0.0/8", "10.1.2.3")', true],
  ['net.cidr_contains("10.0.0.0/8", "11.0.0.1")', false],
  ['net.cidr_contains("2001:db8::/32", "2001:db8::1")', true],
  ['net.cidr_intersects("10.0.0.0/8", "10.1.0.0/16")', true],
  ['net.cidr_expand("192.168.1.0/30")', ['192.168.1.0', '192.168.1.1', '192.168.1.2', '192.168.1.3']],
  ['net.cidr_merge(["10.0.0.0/25", "10.0.0.128/25"])', ['10.0.0.0/24']],
  ['crypto.md5("abc")', '900150983cd24fb0d6963f7d28e17f72'],
  ['crypto.sha1("abc")', 'a9993e364706816aba3e25717850c26c9cd0d89d'],
  ['crypto.sha256("abc")', 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'],
  ['crypto.hmac.sha256("The quick brown fox jumps over the lazy dog", "key")',
    'f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8'],
  ['crypto.hmac.equal("a", "a")', true],
  ['time.parse_rfc3339_ns("1970-01-01T00:00:01Z")', 1000000000],
  ['time.parse_duration_ns("1h30m")', 5400000000000],
  ['time.date(0)', [1970, 1, 1]], ['time.clock(3661000000000)', [1, 1, 1]],
  ['time.weekday(0)', 'Thursday'],
];
for (const [expr, expected] of wideCases) {
  check(`wide builtin ${expr}`, () => assert.deepEqual(one(`x := ${expr}`).x, expected));
}
check('uri.parse', () => {
  const parsed = one('x := uri.parse("https://example.com:8080/a?b=1#frag")').x;
  assert.equal(parsed.scheme, 'https');
  assert.equal(parsed.hostname, 'example.com');
  assert.equal(parsed.port, '8080');
  assert.equal(parsed.path, '/a');
});
check('net.cidr_contains_matches', () => {
  assert.deepEqual(one('x := net.cidr_contains_matches({"10.0.0.0/8"}, {"10.0.0.1", "1.2.3.4"})').x,
    [['10.0.0.0/8', '10.0.0.1']]);
});
check('io.jwt.decode and verify_hs256', () => {
  // header {"alg":"HS256","typ":"JWT"}, payload {"sub":"1"}, secret "secret"
  const token = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxIn0.' +
    'a3S7Z4bK2vQ0x8YpL5nR9wT1cF6dH3jM8sV2bN4kP7q';
  const decoded = one(`x := io.jwt.decode("${token}")`).x;
  assert.equal(decoded[0].alg, 'HS256');
  assert.equal(decoded[1].sub, '1');
  const verified = one(`x := io.jwt.verify_hs256("${token}", "secret")`).x;
  assert.equal(verified, false);
});

// ---- builtin errors strict vs non-strict ---------------------------------------------------------------------
check('builtin type error non-strict undefined', () => undef('x := count(1)'));
check('builtin type error strict', () => errCode('x := count(1)', 'eval_type_error', { strict: true }));
check('builtin error in other branch strict', () => {
  errCode('x := [1, 2][_]; y := count(x)', 'eval_type_error', { strict: true });
});
check('unknown builtin compile error', () => errCode('x := nosuch.builtin(1)', 'rego_type_error'));
check('parse error code', () => errCode('x := ', 'rego_parse_error'));
check('parse error module', () => errCode('data.test.p', 'rego_parse_error',
  { modules: ['package test\np := '] }));
check('rule body requires if', () => errCode('data.test.p', 'rego_parse_error',
  { modules: ['package test\np { true }'] }));

// ---- input / data handling --------------------------------------------------------------------------------------
check('input absent undefined', () => undef('input'));
check('input value', () => assert.equal(val('input', { input: '[1, 2]' })[0], 1));
check('input exact number', () => {
  assert.ok(rego({ query: 'input', input: '123456789012345678901234567890' })
    .includes('123456789012345678901234567890'));
});
check('data exact number', () => {
  assert.ok(rego({ query: 'data.x', data: '{"x": 1.50}' }).includes('"value":1.50'));
});
check('result row shape', () => {
  const row = rows('x := 1')[0];
  assert.deepEqual(Object.keys(row), ['bindings', 'expressions']);
  assert.equal(row.expressions[0].text, 'x := 1');
  assert.deepEqual(row.expressions[0], { text: 'x := 1', value: true });
});
check('empty query one row', () => assert.equal(rows('').length, 1));
check('false expression captured alone and filtered in a body', () => {
  assert.equal(val('false'), false);
  undef('false; true');
});
check('true expression', () => assert.equal(val('true'), true));
check('multiple literals newline separated', () => {
  assert.deepEqual(one('x := 1\ny := x + 1'), { x: 1, y: 2 });
});
check('semicolon separated', () => assert.deepEqual(one('x := 1; y := 2'), { x: 1, y: 2 }));

check('object compr in rule head over input', () => {
  assert.deepEqual(modVal('package test\np := {k: v | some k, v in input; v > 1}',
    'data.test.p', { input: '{"a":1,"b":2}' }), { b: 2 });
});
check('group by partial object of sets', () => {
  const m = 'package test\nby_dept[dept] contains name if { some e in input.employees; dept := e.dept; name := e.name }';
  assert.deepEqual(modVal(m, 'data.test.by_dept',
    { input: '{"employees":[{"name":"a","dept":"eng"},{"name":"b","dept":"eng"},{"name":"c","dept":"ops"}]}' }),
    { eng: ['a', 'b'], ops: ['c'] });
});
check('authz policy extent', () => {
  const m = `package authz
default allow := false
allow if { some role in input.user.roles; role == "admin" }
deny contains msg if { not allow; msg := sprintf("denied for %s", [input.user.name]) }`;
  assert.deepEqual(mod(m, 'x := data.authz',
    { input: '{"user":{"name":"zi","roles":["viewer"]}}' })[0].bindings.x,
    { allow: false, deny: ['denied for zi'] });
});

// ---- review regressions and boundary cases -----------------------------------
check('single query captures false', () => assert.equal(val('1 == 2'), false));
check('single query captures null', () => assert.equal(val('null'), null));
check('query filters false when the expression iterates', () => {
  assert.deepEqual(binds('input[i]', { input: '[false,true,null]' }), [{ i: 1 }, { i: 2 }]);
});
check('undefined propagates through nested collection terms', () => {
  undef('x := [{"k": input.missing}]', { input: '{}' });
});
check('undefined comprehension output is skipped per iteration', () => {
  assert.deepEqual(one('x := [v.k | some v in input]', { input: '[{},{"k":null},{}]' }).x, [null]);
});
check('implicit locals in all comprehension forms', () => {
  assert.deepEqual(one('a := [x | x = [2,1][_]]; s := {y | y = [2,1][_]}; o := {k: v | v = {"a":1}[k]}'),
    { a: [2, 1], s: [1, 2], o: { a: 1 } });
});
check('nested comprehension captures outer implicit local', () => {
  assert.deepEqual(one('r := [[n + x | x = [1, 2][_]] | n = [10, 20][_]]'), { r: [[11, 12], [21, 22]] });
});
check('head comprehension captures its rule body variable', () => {
  assert.deepEqual(modVal('package p\nr := [x | x = n] if { n = 7 }', 'data.p.r'), [7]);
});
check('comprehension captures an outer assignment reordered after it', () => {
  assert.deepEqual(one('r := [n | true]; n = 2'), { n: 2, r: [2] });
});
check('a later declaration does not capture an earlier comprehension local', () => {
  assert.deepEqual(one('r := [n | n = [1,2][_]]; n := 10'), { n: 10, r: [1, 2] });
});
check('comprehension conflicting object keys still error', () => {
  errCode('r := {"k": x | x = [1,2][_]}', 'eval_conflict_error');
});
check('an unsafe comprehension output reports its variable', () => {
  errCode('r := [x | true]', 'rego_unsafe_var_error');
});
check('array unification resolves variable pairs out of order', () => {
  assert.deepEqual(one('[x, y] = [y, 1]'), { x: 1, y: 1 });
});
check('destructuring unification accepts anonymous placeholders', () => {
  assert.deepEqual(one('[_, _] = input; x := 1', { input: '[1,2]' }), { x: 1 });
});
check('function bodies destructure bound parameters by unification', () => {
  const m = 'package p\nf(a) := x if { [_, x] = a }';
  assert.equal(modVal(m, 'data.p.f([1,2])'), 2);
});
check('unification rejects an ungrounded structural variable cycle', () => {
  errCode('[x] = [y]', 'rego_unsafe_var_error');
});
check('a comparison can read a variable bound by its other operand', () => {
  assert.deepEqual(binds('some i; i == input[i]', { input: '[3,1]' }), [{ i: 1 }]);
});
check('an unbound variable in negation is unsafe', () => {
  errCode('not input[x]', 'rego_unsafe_var_error');
});
check('future not supports explicit bodies with scoped variables', () => {
  const m = 'package p\nimport future.keywords.not\nr if { not { some x in input; x > 2 } }';
  assert.equal(modVal(m, 'data.p.r', { input: '[1,2]' }), true);
  undef('data.p.r', { modules: [m], input: '[1,3]' });
});
check('future not keeps undefined call arguments inside negation', () => {
  const rule = 'r if { not is_number(input.missing) }';
  undef('data.p.r', { modules: ['package p\n' + rule], input: '{}' });
  assert.equal(modVal('package p\nimport future.keywords.not\n' + rule, 'data.p.r', { input: '{}' }), true);
});
check('base JSON paths accept numeric object keys and string array indices', () => {
  const data = '{"1":"one","a":[1,2],"b":{"1.0":"decimal"}}';
  assert.equal(val('data[1]', { data }), 'one');
  assert.equal(val('data.a["01"]', { data }), 2);
  assert.equal(val('data.b[1.0]', { data }), 'decimal');
  undef('data.b[1]', { data });
});
check('local array indexing rejects an exponent spelling', () => {
  undef('[1,2][1e0]');
  assert.equal(val('[1,2][1.0]'), 2);
});
check('a ref head can use a sibling rule as an index', () => {
  const m = 'package p\nk := "a"\nr[k].v := 1';
  assert.deepEqual(modVal(m, 'data.p.r'), { a: { v: 1 } });
});
check('ground numeric rule refs keep their index spelling', () => {
  const modules = ['package p\nr[1] := "one"'];
  assert.equal(val('data.p.r[1]', { modules }), 'one');
  undef('data.p.r[1.0]', { modules });
});
check('known dynamic dispatch avoids an unrelated recursion edge', () => {
  const modules = [
    'package p\nr := data[k].v if k := "q"',
    'package q\nv := 7',
  ];
  assert.equal(val('data.p.r', { modules }), 7);
});
check('a ref-head expression still participates in recursion checking', () => {
  errCode('true', 'rego_recursion_error', { modules: ['package p\nr[r.a].a := 1'] });
});
check('an unbound ref-head key is unsafe', () => {
  errCode('data.p.r', 'rego_unsafe_var_error', { modules: ['package p\nr[k] := 1'] });
});
check('dynamic and ground ref heads accumulate the same set', () => {
  const m = 'package p\nr[k] contains 1 if { k := "a" }\nr.a contains 2';
  assert.deepEqual(modVal(m, 'data.p.r'), { a: [1, 2] });
});
check('overlapping dynamic ref-head paths report an object key conflict', () => {
  const modules = ['package p\nr[k].v := 1 if k := "a"\nr[k].v.x := 2 if k := "a"'];
  assert.throws(() => rows('data.p.r', { modules }), {
    code: 'eval_conflict_error', message: 'object keys must be unique',
  });
});
check('partial object and general ref heads can define disjoint subpaths', () => {
  const m = 'package p\nr[k] := 1 if k := "a"\nr[k].x := 2 if k := "b"';
  assert.deepEqual(modVal(m, 'data.p.r'), { a: 1, b: { x: 2 } });
});
check('ground lookup skips conflicting sibling keys in a dynamic ref', () => {
  const m = 'package p\nr[k].x := 1 if k := "a"\nr[k].x := 2 if k := "a"\nr[k].x := 3 if k := "b"';
  assert.equal(modVal(m, 'data.p.r.b.x'), 3);
});
check('virtual extent keeps base data on a colliding key', () => {
  const m = 'package p\nk := "virtual"';
  assert.deepEqual(modVal(m, 'data.p', { data: '{"p":{"k":"base"}}' }), { k: 'base' });
});
check('a direct virtual lookup is independent of its base-backed extent', () => {
  const modules = ['package p\nk := "virtual"'];
  const data = '{"p":{"k":"base"}}';
  assert.equal(val('data.p.k', { modules, data }), 'virtual');
  assert.deepEqual(one('a := data.p; b := data.p.k', { modules, data }), { a: { k: 'base' }, b: 'virtual' });
});
check('with a base leaf replacement updates ancestor lookups', () => {
  assert.deepEqual(val('data.b with data.b.a as 3 with data.b.c as 4', { data: '{"b":{"a":1,"b":2}}' }),
    { a: 3, b: 2, c: 4 });
});
check('with replaces a virtual object with ground bracket heads', () => {
  const m = 'package p\nr["a"] := 1\nr["b"] := 2';
  assert.deepEqual(modVal(m, 'data.p.r with data.p.r as {"a":3}'), { a: 3 });
});
check('with preserves sets in data replacements', () => {
  assert.equal(val('data.b[1] with data.b as {1}'), 1);
});
check('with rejects a descendant of a complete virtual document', () => {
  const modules = ['package p\nr := {"a":1}'];
  assert.throws(() => rows('data.p.r with data.p.r.a as 3', { modules }), {
    code: 'rego_compile_error', message: 'with keyword cannot partially replace virtual document(s)',
  });
});
check('with rejects mocking the walk relation', () => {
  errCode('walk([1], x) with walk as 2', 'rego_compile_error');
});
check('a replacement function calls originals under other mocks', () => {
  const modules = ['package p\nf(x) := count(x)'];
  assert.equal(val('sum([1,2]) with sum as data.p.f with count as 9', { modules }), 2);
});
check('with a mock still evaluates undefined function arguments', () => {
  undef('count(input.missing) with count as 42', { input: '{}' });
});
check('with a mock preserves bindings from function arguments', () => {
  assert.deepEqual(binds('r := count(input[i]) with count as 42', { input: '[[],[]]' }),
    [{ i: 0, r: 42 }, { i: 1, r: 42 }]);
});
check('with a replacement function requires matching arity', () => {
  errCode('count([]) with count as array.concat', 'rego_type_error');
});
check('with value refs bind indices in the original context', () => {
  assert.deepEqual(binds('r := input with input as input[i]', { input: '["a","b"]' }),
    [{ i: 0, r: 'a' }, { i: 1, r: 'b' }]);
});
check('complete conflict lists values and source lines', () => {
  assert.throws(() => mod('package p\nr := 1\nr := 2', 'data.p.r'), {
    code: 'eval_conflict_error',
    message: 'rule data.p.r produced conflicting values:\n  1 at module-0.rego:2\n  2 at module-0.rego:3',
  });
});
check('an undefined primary rule value falls through else', () => {
  assert.equal(modVal('package p\ndefault r := 0\nr := input.missing else := 2', 'data.p.r'), 2);
});
check('an undefined default-function argument short-circuits', () => {
  undef('data.p.f(input.x)', { modules: ['package p\ndefault f(_) := 1'], input: '{}' });
});
check('a function pattern matches a nested argument', () => {
  assert.equal(modVal('package p\nf({"a": [_, x]}) := x', 'data.p.f({"a": [1, 2]})'), 2);
});
check('a ref inside a default value is invalid', () => {
  errCode('data.p.r', 'rego_parse_error', { modules: ['package p\ndefault r := [input.x]'] });
});
check('conflicting defaults report their locations', () => {
  assert.throws(() => mod('package p\ndefault r := 1\ndefault r := 2', 'data.p.r'), {
    code: 'rego_type_error', message: 'multiple default rules data.p.r found at module-0.rego:2, module-0.rego:3',
  });
});
check('overloaded functions report a conflicting rule', () => {
  errCode('true', 'rego_type_error', { modules: ['package p\nf(x) := 1\nf(x, y) := 2'] });
});
check('function conflict includes the producing definitions', () => {
  assert.throws(() => mod('package p\nf(x) := 1\nf(x) := 2', 'data.p.f(0)'), {
    code: 'eval_conflict_error',
    message: 'function data.p.f produced conflicting values for the same inputs:\n  1 at module-0.rego:2\n  2 at module-0.rego:3',
  });
});
check('mixed rule kinds report a type error', () => {
  assert.throws(() => mod('package p\nr := 1\nr contains 2', 'data.p.r'), {
    code: 'rego_type_error', message: 'conflicting rules data.p.r found',
  });
});
check('a keyword can head a dotted rule reference', () => {
  const m = 'package p\nnot.a := 1\nr := not.a';
  assert.equal(modVal(m, 'data.p.r'), 1);
});
check('keyword references can immediately follow a rule or literal', () => {
  const m = 'package p\nx := 1\nif.a := 2\nwith.a := 2\nr if { if.a == x + 1\nwith.a == 2 }';
  assert.equal(modVal(m, 'data.p.r'), true);
});
check('key-value membership chains associate to the left', () => {
  assert.equal(val('1, 2 in [2] in [false, true]'), true);
});
check('v1 imports can coexist with aliased bracket imports', () => {
  const m = 'package p\nimport rego.v1\nimport future.keywords.every\nimport input["rule-name"] as rule\nr if every x in rule { x > 0 }';
  assert.equal(modVal(m, 'data.p.r', { input: '{"rule-name":[1,2]}' }), true);
});
check('special imports reject unknown paths and aliases', () => {
  for (const statement of ['import rego.v42', 'import rego.v1 as v', 'import future.other',
    'import future.keywords.missing', 'import future.keywords.in as i', 'import data.m as input']) {
    errCode('true', 'rego_parse_error', { modules: ['package p\n' + statement] });
  }
});
check('unknown builtin reports its fully qualified name', () => {
  assert.throws(() => rows('x := missing.library(1)'), {
    code: 'rego_type_error', message: 'undefined function missing.library',
  });
});
check('strict keeps the first builtin failure across alternatives', () => {
  assert.throws(() => rows('x := input[_]; y := 1 / x; z := count(x)', { input: '[0,1]', strict: true }), {
    code: 'eval_builtin_error', message: 'div: divide by zero',
  });
});
check('remainder rejects fractional operands and identifies modulo by zero', () => {
  assert.throws(() => rows('x := 1.5 % 1', { strict: true }), {
    code: 'eval_builtin_error', message: 'rem: modulo on floating-point number',
  });
  assert.throws(() => rows('x := 1 % 0', { strict: true }), {
    code: 'eval_builtin_error', message: 'rem: modulo by zero',
  });
});
check('division reduces a terminating fraction before rounding', () => {
  assert.equal(one('x := 3 / 6').x, 0.5);
  assert.ok(rego({ query: 'x := 3 / 3e40' }).includes('"x":0.0000000000000000000000000000000000000001'));
});
check('recurring division uses 34 significant digits', () => {
  assert.ok(rego({ query: 'x := 2 / 3' }).includes('"x":0.6666666666666666666666666666666667'));
});
check('regex validity follows RE2 for backreferences and lookahead', () => {
  assert.deepEqual(one('a := regex.is_valid(`(a)\\1`); b := regex.is_valid("(?=a)"); c := regex.is_valid(input)',
    { input: '1', strict: true }), { a: false, b: false, c: false });
});
check('regex replace omits empty matches adjacent to a match and uses named groups', () => {
  assert.equal(one('x := regex.replace("ab", "(?P<letter>a*)", "<$letter>")').x, '<a>b<>');
});
check('regex split excludes captured delimiters', () => {
  assert.deepEqual(one('x := regex.split("(-)", "a-b")').x, ['a', 'b']);
});
check('glob delimiters must be single Unicode code points', () => {
  errCode('x := glob.match("*", input, "abc")', 'eval_type_error', { input: '["ab"]', strict: true });
  assert.equal(val('glob.match("?", ["😀"], "é")'), true);
});
check('glob uses Unicode code points for wildcard matching', () => {
  assert.equal(val('glob.match("?", null, "😀")'), true);
});
check('a decimal can begin with a dot', () => {
  assert.equal(one('x := .25 + .25').x, 0.5);
});
check('json unmarshal rejects numbers outside the Rego exponent range', () => {
  undef('x := json.unmarshal(`{"a":[1e40000]}`)');
  assert.equal(val('json.is_valid(`{"a":[1e40000]}`)'), true);
});
check('negative halfway values round away from zero', () => {
  assert.equal(one('x := round(-0.5)').x, -1);
});
check('positive range step works in both directions', () => {
  assert.deepEqual(one('x := numbers.range_step(6, 1, 2)').x, [6, 4, 2]);
  assert.throws(() => rows('x := numbers.range_step(6, 1, -2)', { strict: true }), {
    code: 'eval_builtin_error', message: 'numbers.range_step: step must be a positive integer',
  });
});
check('builtin operand errors match OPA codes and messages', () => {
  assert.throws(() => rows('x := {1} - input', { input: '1', strict: true }), {
    code: 'eval_type_error', message: 'minus: operand 2 must be set but got number',
  });
  assert.throws(() => rows('x := numbers.range(0, input)', { input: '1.5', strict: true }), {
    code: 'eval_type_error', message: 'numbers.range: operand 2 must be integer number but got floating-point number',
  });
  assert.throws(() => rows('x := object.filter({}, input)', { input: 'null', strict: true }), {
    code: 'eval_type_error', message: 'object.filter: operand 2 must be one of {object, set, array} but got null',
  });
});
check('to_number accepts null and distinguishes invalid and non-finite strings', () => {
  assert.equal(one('x := to_number(null)').x, 0);
  assert.throws(() => rows('x := to_number("bad")', { strict: true }), {
    code: 'eval_builtin_error', message: 'to_number: strconv.ParseFloat: parsing "bad": invalid syntax',
  });
  errCode('x := to_number("iNf")', 'eval_type_error', { strict: true });
});
check('format_int truncates toward zero and reports an invalid base', () => {
  assert.equal(one('x := format_int(-15.9, 16)').x, '-f');
  assert.equal(one('x := format_int(18446744073709551617, 16)').x, '10000000000000001');
  assert.throws(() => rows('x := format_int(1.5, 3)', { strict: true }), {
    code: 'eval_type_error', message: 'format_int: operand 2 must be one of {2, 8, 10, 16}',
  });
});
check('index searches reject an empty needle', () => {
  for (const name of ['indexof', 'indexof_n']) {
    undef('x := ' + name + '("abc", "")');
    assert.throws(() => rows('x := ' + name + '("abc", "")', { strict: true }), {
      code: 'eval_builtin_error', message: name + ': empty search character',
    });
  }
});
check('E is an exa suffix when no exponent digits follow it', () => {
  assert.deepEqual(one('a := units.parse("5E") == 5e18; b := units.parse_bytes("5e") == 5e18'),
    { a: true, b: true });
});
check('array.slice clamps negative indices at zero', () => {
  assert.deepEqual(one('x := array.slice([1,2,3], -1, 2); y := array.slice([1,2,3], -2, -1)'),
    { x: [1, 2], y: [] });
});
check('array.flatten removes one layer', () => {
  assert.deepEqual(one('x := array.flatten([[[1]], [2, [3]]])').x, [[1], 2, [3]]);
});
check('object filter and remove accept object keys', () => {
  assert.deepEqual(one('x := object.filter({"a": 1, "b": 2}, {"b": false}); y := object.remove({"a": 1}, {})'),
    { x: { b: 2 }, y: { a: 1 } });
});
check('object.subset recognizes contiguous arrays and sets of array elements', () => {
  assert.deepEqual(one('a := object.subset([1,2,3], [2,3]); b := object.subset([1,2,3], [1,3]); c := object.subset([1,2,3], {1,3})'),
    { a: true, b: false, c: true });
});
check('walk enumerates nested paths with anonymous output', () => {
  assert.deepEqual(one('r := [x | walk({"a":[null]}, [_, x])]').r, [{ a: [null] }, [null], null]);
});
check('ordering over unicode strings uses code points', () => {
  assert.deepEqual(one('x := sort(["😀", "\\uE000", "a"])').x, ['a', '\uE000', '😀']);
});
check('composite object keys support refs and semantic equality', () => {
  assert.equal(val('{[1,"a"]: 7}[[1.0,"a"]]'), 7);
  assert.equal(val('{[1]: {true}} == {[1e0]: {true}}'), true);
});
check('literal duplicate keys take the last value and retain the first spelling', () => {
  assert.ok(rego({ query: 'x := {1.0: "first", 1: "last"}' }).includes('"1.0":"last"'));
});
check('object keys that collide only during evaluation still conflict', () => {
  errCode('k := "a"; x := {k: 1, "a": 2}', 'eval_conflict_error');
});
check('sprintf hex precision counts bytes and string width counts runes', () => {
  assert.equal(one('x := sprintf("%.2X|%2s", ["é日", "😀"])').x, 'C3A9| 😀');
});
check('regex find count zero returns zero results', () => {
  assert.deepEqual(one('x := regex.find_n("a", "abc", 0)').x, []);
});
check('regex template uses delimited regular expressions', () => {
  assert.deepEqual(one('a := regex.template_match("id:{[0-9]+}", "id:12", "{", "}"); b := regex.template_match("id:{[0-9]+}", "id:ab", "{", "}")'),
    { a: true, b: false });
});
check('empty glob delimiter list uses dot and null disables delimiters', () => {
  assert.deepEqual(one('a := glob.match("*", [], "a.b"); b := glob.match("*", null, "a.b")'), { a: false, b: true });
});
check('json.is_valid returns false for a non-string dynamic value', () => {
  assert.equal(one('x := json.is_valid(input)', { input: '1', strict: true }).x, false);
});
check('json marshal indent enables pretty output and prefix applies to first line', () => {
  assert.equal(one('x := json.marshal_with_options([1], {"indent":"  ","prefix":">"})').x, '>[\n>  1\n>]');
});
check('json marshal uses compact JSON text for composite keys', () => {
  assert.equal(one('x := json.marshal({[1,2]: "array", {"a":1,"b":2}: "object"})').x,
    '{"[1,2]":"array","{\\"a\\":1,\\"b\\":2}":"object"}');
});
check('json marshal options rejects an unknown key', () => {
  errCode('x := json.marshal_with_options([], input)', 'eval_type_error',
    { input: '{"unknown":true}', strict: true });
});
check('json filter rejects a non-path operand', () => {
  errCode('x := json.filter({"a": 1}, input)', 'eval_type_error', { input: '{"a":{}}', strict: true });
});
check('json filter and remove parse slash paths against original array indices', () => {
  const input = '{"a":[0,1,2,3],"b":{"a/b":9}}';
  assert.deepEqual(one('x := json.filter(input, ["/a/1", "/a/3", "/b/a~1b"])', { input }).x,
    { a: [1, 3], b: { 'a/b': 9 } });
  assert.deepEqual(one('x := json.remove(input, ["/a/1", "/a/2"])', { input }).x, { a: [0, 3], b: { 'a/b': 9 } });
});
check('json patch inserts at an array offset and appends at dash', () => {
  assert.deepEqual(one('x := json.patch([1,3], [{"op":"add","path":"/1","value":2},{"op":"add","path":"/-","value":4}])').x,
    [1, 2, 3, 4]);
});
check('json patch missing values and missing remove paths are undefined', () => {
  undef('x := json.patch({}, [{"op":"add","path":"/a"}])');
  undef('x := json.patch({}, [{"op":"remove","path":"/a"}])');
});
check('json patch accepts path arrays to locate a set member', () => {
  assert.deepEqual(one('x := json.patch({"s":{1,2}}, [{"op":"remove","path":["s",1]}])').x, { s: [2] });
});

// Second review. Expected values from the campaign design and public examples.
const examples = (cases) => {
  for (const [query, expected, opts] of cases) {
    check(query, () => assert.deepEqual(val(query, opts), expected));
  }
};
examples([
  ['strings.split_n("a.b.c", ".", -2)', ['b', 'c']],
  ['strings.split_n("😀ab", "", 1)', ['😀']],
  ['strings.any_prefix_match(["abc","def"], "de")', true],
  ['strings.any_suffix_match({"abc","def"}, {"bc"})', true],
  ['strings.replace_n({"foo":"B","f":"A"}, "foo")', 'Aoo'],
  ['strings.replace_n({"":"-","é":"e"}, "aéb")', '-a-e-b-'],
  ['replace("", "", "-")', '-'],
  ['lower("İΟΣ")', 'iοσ'],
  ['upper("straße")', 'STRAßE'],
  ['trim_space("\uFEFFa\u0085")', '\uFEFFa'],
  ['sprintf("%c", [128512])', '😀'],
  ['sprintf("%#o/%#b", [8, 5])', '010/0b101'],
  ['sprintf("%.2e", [12.5])', '1.25e+01'],
  ['sprintf("%.2q", ["a😀z"])', '"a😀"'],
  ['json.marshal("\u2028\u2029")', '"\\u2028\\u2029"'],
  ['graph.reachable({}, ["absent"])', []],
  ['graph.reachable_paths({}, ["absent"])', []],
  ['graph.reachable_paths({"a":["b","c"],"b":[],"c":[]}, ["a"])', [['a','b'],['a','c']]],
]);
const builtinFailure = (query, code = 'eval_builtin_error', input) => {
  check(query + ' non-strict', () => undef(query, { input }));
  check(query + ' strict', () => errCode(query, code, { input, strict: true }));
};
builtinFailure('substring("abc", -1, 2)');
builtinFailure('bits.lsh(7,-1)', 'eval_type_error');
builtinFailure('bits.rsh(7,-1)', 'eval_type_error');

check('canonical result omits empty bindings and locations', () =>
  assert.equal(rego({query: 'false'}), '[{"expressions":[{"text":"false","value":false}]}]'));
check('canonical result keeps repeated solutions sorted by row text', () =>
  assert.deepEqual(binds('x := [2,10,2][_]'), [{x:10},{x:2},{x:2}]));
check('composite keys are JSON text, sorted after conversion', () =>
  assert.equal(rego({query: '{[1]:2, 10:3, 2:4}'}),
    '[{"expressions":[{"text":"{[1]:2, 10:3, 2:4}","value":{"10":3,"2":4,"[1]":2}}]}]'));
check('set terms prefer literals over refs', () =>
  assert.match(rego({query:'{input, 1}', input:'1.0'}), /"value":\[1\]/));
check('set terms order refs by path before deduplication', () =>
  assert.match(rego({query:'{input.z, input.a}', input:'{"a":1.0,"z":1}'}), /"value":\[1.0\]/));
check('object terms evaluate keys in term order', () =>
  assert.throws(() => rows('{"z": 1/0, "a": 1%0}', {strict:true}), /rem:/));
check('adjacent query literals', () => assert.deepEqual(one('x := 1 y := 2'), {x:1,y:2}));
check('adjacent rules', () => assert.deepEqual(modVal('package p\na := 1 b := 2', 'data.p'), {a:1,b:2}));
check('minus on next line', () => assert.equal(one('x := 9\n- 4').x, 5));
check('consecutive bracket import segments', () =>
  assert.equal(modVal('package p\nimport input["a"]["b"] as c\nv := c','data.p.v',{input:'{"a":{"b":5}}'}),5));
for (const q of ['01', '-01', 'true;', 'true;;false']) {
  check('invalid syntax ' + q, () => errCode(q,'rego_parse_error'));
}
for (const q of ['[a,1] := [2,1]', '{"v": [null]} := {"v":[null]}', '[x,input.a] := [1,2]']) {
  check('invalid target ' + q, () => errCode(q, 'rego_compile_error'));
}
for (const q of ['input := 3','data := 3']) {
  check('reserved local ' + q, () => errCode('true','rego_compile_error',{modules:['package p\nr if { '+q+' }']}));
}
check('query can declare document names', () => assert.deepEqual(one('input := 1; data := 2'), {input:1,data:2}));

for (const query of ['x = x + 1', 'x = [x]', 'n = count([n])', '{"a": x} = {"a": y}',
  'x in [1,2]', 'k,v in {"a":1}', 'not x in [1,2]', 'count([], x + 1)']) {
  check('unsafe ' + query, () => errCode(query, 'rego_unsafe_var_error'));
}
check('membership with an iterated operand returns booleans', () =>
  assert.deepEqual(one('r := [input[i] in {1} | i = [0,1][_]]', {input:'[1,2]'}).r, [true,false]));
check('membership respects undefined document operands', () => undef('input in [1]'));
check('membership can consume an index bound later', () =>
  assert.deepEqual(binds('x in [2,2]; x = 2'), [{x:2}]));
check('object unification waits for its later pair', () =>
  assert.deepEqual(one('{"a": x, "b": y} = {"b": 4, "a": y}'), {x:4,y:4}));
check('objects must have equal key sets', () => undef('{"a":x} = input',{input:'{"a":1,"b":2}'}));
check('array elements consume indices bound later in the array', () =>
  assert.deepEqual(binds('x := [i, input[i]]',{input:'[7,8]'}), [{i:0,x:[0,7]},{i:1,x:[1,8]}]));
check('a ref index cannot overwrite its own unification constraint', () =>
  assert.deepEqual(binds('i = input[i]', {input:'[9,1,0]'}), [{i:1}]));
check('nested comprehensions propagate outer requirements', () =>
  assert.deepEqual(one('r := [[n | true] | true]; n = 2'), {n:2,r:[[2]]}));
check('nested every propagates captures', () =>
  undef('every a in [1] { every b in [1] { a+b < n } }; n = 1'));
check('negated unification never binds the outer variable', () =>
  assert.deepEqual(one('not x = 1; x = 3'), {x:3}));
check('some inside a comprehension shadows an outer name', () =>
  assert.deepEqual(one('x := 7; r := [x | some x; x = 1]'), {x:7,r:[1]}));
check('repeated local in some-in pattern constrains the match', () =>
  assert.deepEqual(binds('some [x,x] in [[1,2],[3,3]]'), [{x:3}]));
check('every on an undefined domain is undefined', () => undef('every x in input { true }'));
check('unused some declaration is an error', () => errCode('some x; true', 'rego_compile_error'));
check('assignment after a nested local read is invalid', () =>
  errCode('[x | x == 3; x := 3]', 'rego_compile_error'));
check('partial object remains visible when a dynamic sibling has no matches', () =>
  assert.deepEqual(modVal('package p\nr[k].x := 1 if k := input.missing\nr.b := 2','data.p.r'), {b:2}));
check('extending an object-valued ref head is a conflict', () =>
  errCode('data.p.r','eval_conflict_error',{modules:['package p\nr[k].x := {"a":1} if k := "b"\nr.b.x.y := 2']}));
check('general ref head cannot mix scalar and set leaves', () =>
  errCode('data.p.r','eval_conflict_error',{modules:['package p\nr[k].x := 1 if k := "b"\nr[k].x contains 2 if k := "b"']}));
check('with replaces base data even under an existing package', () =>
  assert.deepEqual(modVal('package p\nv := 2','data.p with data.p.a as 4',{data:'{"p":{"a":3}}'}),{v:2,a:4}));
check('overriding base data preserves non-string object keys', () =>
  assert.equal(val('data.m[true] with data.m as {true: 7}'),7));
check('a function used as a document is a type error', () =>
  errCode('data.p.f', 'rego_type_error', {modules:['package p\nf(x) := x']}));
check('a call in a dynamic head must be defined', () =>
  errCode('true','rego_type_error',{modules:['package p\nr[data.p.missing(1)] := 3']}));
check('default and else respect false values', () =>
  assert.equal(modVal('package p\ndefault r := 1\nr := false if true else := 2','data.p.r'), false));

examples([
  ['units.parse("500m")', 0.5],
  ['units.parse("-3.5E2m")', -0.35],
  ['units.parse_bytes(".5KB")', 500],
  ['units.parse_bytes("\\"10TiB\\"")',10995116277760],
  ['units.parse("1Pi")',1125899906842624],
  ['units.parse_bytes("1e-2KB")',10],
  ['units.parse("1e30000") > 0',true],
  ['units.parse_bytes("10EiB") == 11529215046068469760',true],
  ['semver.is_valid("1.0.0-rc.01")',false],
  ['semver.is_valid("1.0.0+a..b")',false],
  ['semver.is_valid(input)',false,{input:'1'}],
  ['semver.compare("1.2.3+01","1.2.3+02")',0],
  ['net.cidr_contains_matches(["10.0.0.0/8"], ["10.1.2.3","1.1.1.1"])',[[0,0]]],
  ['net.cidr_contains_matches({"n":["10.0.0.0/8",1]}, "10.0.0.0/24")',[['n','10.0.0.0/24']]],
  ['net.cidr_contains_matches("10.0.0.0/8", {["10.0.0.1",42]})',[['10.0.0.0/8',['10.0.0.1',42]]]],
  ['net.cidr_is_valid("fe80::1%eth0/64")', false],
  ['net.cidr_is_valid("1.2.3.4::1/64")',false],
  ['net.cidr_merge(["::ffff:10.0.0.0/104","11.0.0.0/8"])',['10.0.0.0/7']],
  ['net.cidr_merge(["192.0.2.112","192.0.3.99"])',['192.0.2.0/23']],
  ['net.cidr_contains("10.0.0.0/8","::ffff:10.0.0.1")',true],
]);
builtinFailure('units.parse("1 K")');
builtinFailure('units.parse_bytes(" 1KiB")');
builtinFailure('semver.compare("1.2.3","1.2.3-01")');
builtinFailure('net.cidr_contains_matches(["10.0.0.0/8"],[[]])');
for (const [query, message] of [
  ['units.parse("1e999999")',/exponent too large/],
  ['units.parse_bytes("foo")', /no byte amount provided/],
  ['units.parse("0.0.0")', /could not parse amount/],
  ['net.cidr_intersects("10.0.0.1/32","1.2.3.4")', /invalid CIDR address: 1.2.3.4/],
  ['net.cidr_merge(["::1"])', /needs prefix length/],
]) check(query + ' error detail', () => assert.throws(() => rows(query,{strict:true}), message));

examples([
  ['crypto.hmac.md5("foo","bar")', '31b6db9e5eb4addb42f1a6ca07367adc'],
  ['crypto.hmac.sha1("foo","bar")', '85d155c55ed286a300bd1cf124de08d87e914f3a'],
  ['io.jwt.decode("e30.e30.AQID")', [{}, {}, '010203']],
  ['io.jwt.decode("eyJjdHkiOiJKV1QifQ.ImUzMC5lMzAuQVFJRCI.")', [{},{},'010203']],
  ['base64.is_valid("====")',false],
  ['base64.decode("YQ==\\n")','a'],
  ['hex.decode("c080")','��'],
  ['hex.decode("f09f")','��'],
  ['urlquery.decode("😀+%2B")', '😀 +'],
  ['urlquery.encode_object({"p":{"y","x"}})', 'p=x&p=y'],
  ['urlquery.decode_object("&&a=1&&")', {a:['1']}],
  ['uri.parse("https://[::1]:123/a%2Fb?q=1#top")',
    {scheme:'https',hostname:'::1',port:'123',path:'/a/b',raw_path:'/a%2Fb',raw_query:'q=1',fragment:'top'}],
  ['uri.parse("relative/a%21")',{path:'relative/a!',raw_path:'relative/a!'}],
  ['uri.parse("mailto:a@b")',{scheme:'mailto'}],
  ['uri.parse("")',{}],
  ['uri.is_valid("http://[bad")',false],
  ['uri.is_valid("http://a<b@example.org")',false],
  ['uri.is_valid("http://example.org:abc")',false],
  ['uri.is_valid("http://ex%61mple.org")',false],
  ['uri.is_valid("/bad%zz")',false],
]);
builtinFailure('base64.decode("YQ")');
builtinFailure('urlquery.decode_object("b=2;a=1")');
builtinFailure('io.jwt.decode("e30.e30.!!!")');
builtinFailure('io.jwt.decode("eyJlbmMiOiJhIn0.e30.")');
check('JWT retains integer precision', () =>
  assert.match(rego({query:'io.jwt.decode("e30.eyJuIjo5MDA3MTk5MjU0NzQwOTkzfQ.")'}), /"n":9007199254740993/));
check('malformed JWT error', () => assert.throws(() => val('io.jwt.verify_hs256("a.b","key")',{strict:true}),/3 sections/));
check('bad hex identifies the invalid byte', () =>
  assert.throws(() => val('hex.decode("1g")',{strict:true}), /invalid byte: U\+0067/));
check('verify HS256', () => assert.equal(val('io.jwt.verify_hs256("eyJhbGciOiJIUzI1NiJ9.e30.HPEtGdBfCLlAOYpKodUOLixujC6D_LKfrEy4mmfQ3Ok","test")'), true));
check('verify HS384', () => assert.equal(val('io.jwt.verify_hs384("eyJhbGciOiJIUzM4NCJ9.e30.5owEhXPQ-IAhEEEjrCqwRNHEwGvxSeI0opHV1Gf4AS4Zx4EbDZh9M_x1TLo3ld7B","test")'), true));
check('verify HS512', () => assert.equal(val('io.jwt.verify_hs512("eyJhbGciOiJIUzUxMiJ9.e30.QKQHcQB5MamBt7S-EHiMoMWiz6dpeIXZtFYmahudEtm49Ec45sPbV5hOaqxlnokL8ZLHQ5PS9vd07AZ3jampQg","test")'), true));

examples([
  ['uri.is_valid("")',false],
  ['time.parse_duration_ns("1w2d3h")',788400000000000],
  ['time.parse_duration_ns("1y")',31536000000000000],
  ['time.parse_duration_ns("+.5s")',500000000],
  ['time.parse_duration_ns("2μs")',2000],
  ['time.weekday([0,"UTC"])','Thursday'],
  ['time.date([-1,""])',[1969,12,31]],
  ['time.clock([-1,"UTC"])',[23,59,59]],
  ['time.add_date(0,0,1,0)',2678400000000000],
  ['time.diff(1000000000,0)',[0,0,0,0,0,1]],
  ['time.diff(0, time.parse_rfc3339_ns("1971-03-04T05:06:07Z"))',[1,2,3,5,6,7]],
  ['time.parse_ns("2006-01-02","1970-01-02")',86400000000000],
  ['time.parse_ns("RFC822Z","02 Jun 17 19:00 -0700")',1496455200000000000],
  ['time.parse_ns("01/02 03:04:05PM \'06 -0700","06/02 07:00:00PM \'17 -0700")',1496455200000000000],
  ['time.parse_ns("RFC3339","1970-01-01T00:00:00.000000001Z")',1],
  ['time.format(0)','1970-01-01T00:00:00Z'],
  ['time.format([-1,"UTC","RFC3339Nano"])','1969-12-31T23:59:59.999999999Z'],
  ['time.format([100000000,"","Mon, 02 Jan 2006 15:04:05.000 -0700"])','Thu, 01 Jan 1970 00:00:00.100 +0000'],
  ['time.parse_rfc3339_ns("1970-01-01T00:00:00,1Z")',100000000],
]);
for (const query of [
  'time.parse_duration_ns("")', 'time.parse_duration_ns("9223372036854775808ns")',
  'time.parse_rfc3339_ns("2023-02-29T00:00:00Z")', 'time.parse_rfc3339_ns("1970-01-01T24:00:00Z")',
  'time.parse_rfc3339_ns("2262-04-11T23:47:16.854775808Z")',
  'time.parse_rfc3339_ns("1677-09-21T00:12:43.145224191Z")',
  'time.add_date(-9223372036854775808,0,0,-1)', 'time.clock(9223372036854775808)',
  'time.parse_ns("2006-01-02T15:04:05.000Z07:00","2000-01-01T00:00:00.1Z")',
]) builtinFailure(query);

examples([
  ['$"foo {input.no} {false} {null}"', 'foo <undefined> false null'],
  ['$"{{42}} {{}} {{"a": 1}}"','{42} {} {"a": 1}'],
  ['$"{{x | some x in [3,1]}}"','{1, 3}'],
  ['$"\\{1} {2}"','{1} 2'],
  ['$"{input.a with input as {"a":42}} {input.a}"','42 <undefined>'],
  ['$"{input with input as false}"','false'],
  ['$"\\uD83D\\uDE00"', '😀'],
  ['data.p.f("hello!")', 7, {modules:['package p\nf($"{x}!") := 7 if x = "hello"']}],
  ['data.p.v',true,{modules:['package p\nv if {x:x | some x in [1]}']}],
  ['regex.globs_match("a.a.[0-9]+z",".b.b23*4z")',true],
  ['regex.globs_match("a.*z","a[0-9]+z")',true],
  ['regex.globs_match("foo","foobar")',false],
  ['regex.globs_match("[a-z]+","[0-9]*")',false],
  ['regex.globs_match("[a-z]*","[0-9]*")',true],
  ['regex.globs_match("[a-z]+\\\\[[0-9]+\\\\]","foo\\\\[1\\\\]")',true],
  ['regex.split("", "a😀")',['a','😀']],
  ['glob.match("a{b,c}?", null, "ac😀")',true],
]);
builtinFailure('regex.globs_match("pqrs]", "[a-b]+")');
builtinFailure('glob.match("[abc",null,"a")');
builtinFailure('json.patch({"a":1},[{"op":"test","path":"/a","value":2}])');
check('JSON patch preserves empty object keys within paths', () =>
  assert.deepEqual(val('json.patch({"":{"a":1}},[{"op":"replace","path":"//a","value":2}])'), {'':{a:2}}));

// Interactions between safety, output patterns, and document caches.
check('reading data does not hide base siblings in a subsequent package lookup', () =>
  assert.deepEqual(one('a := data; b := data.p', {modules:['package p\nr := 1'],data:'{"p":{"s":2}}'}).b,{r:1,s:2}));
check('reading a nested extent after its ancestor retains base keys', () =>
  assert.deepEqual(one('a := data.p; b := data.p.q', {modules:['package p.q\nr := 1'],data:'{"p":{"q":{"s":2}}}'}).b,{r:1,s:2}));
check('unification reorders an input needed before a call output', () =>
  assert.deepEqual(one('count([n],n); n = 1'), {n:1}));
check('a call cannot produce its own input', () => errCode('count([n],n)', 'rego_unsafe_var_error'));
check('a call output can check an input ref', () => undef('count([1],input)', {input:'2'}));
check('a call output checks a sibling rule', () =>
  undef('data.p.r', {modules:['package p\nn := 3\nr if count([],n)']}));
check('a set pattern cannot generate a variable', () =>
  errCode('{x} = input','rego_unsafe_var_error',{input:'[1]'}));
check('negation with a captured index waits for a binding', () =>
  assert.deepEqual(one('not input[x]; x = 1',{input:'[true,false]'}),{x:1}));
check('with requires its replacement before evaluating the literal', () =>
  assert.deepEqual(one('x = input with input as x; x = 1'), {x:1}));
check('unsafe with dependency cycle', () => errCode('x = input with input as x','rego_unsafe_var_error'));
check('with input can replace a scalar root with an object', () =>
  assert.deepEqual(val('input with input.a as 1',{input:'3'}), {a:1}));
check('function reference through a bracketed package name', () =>
  assert.equal(modVal('package p["name.with.dot"]\nf(x) := x','data.p["name.with.dot"].f(2)'),2));
check('reserved root cannot be a function parameter', () =>
  errCode('true','rego_compile_error',{modules:['package p\nf(input) := 1']}));
check('input cannot be a rule name', () =>
  errCode('true','rego_compile_error',{modules:['package p\ninput := 1']}));
check('else cannot follow a partial object', () =>
  errCode('true','rego_parse_error',{modules:['package p\nr[k] := 1 if k := "a" else := 2']}));
check('default cannot have a body', () =>
  errCode('true','rego_parse_error',{modules:['package p\ndefault r := 1 if true']}));
check('bare rule names require a body or value', () =>
  errCode('true','rego_parse_error',{modules:['package p\nr']}));
check('legacy partial set requires contains', () =>
  errCode('true','rego_parse_error',{modules:['package p\nr[1]']}));
check('legacy partial set with if becomes an object', () =>
  assert.deepEqual(modVal('package p\nr[k] if k = "a"', 'data.p.r'), {a:true}));
check('rule shorthand remains legal', () =>
  assert.deepEqual(modVal('package p\nf(x)\ndefault a\nb if {}\nc := f(1)','data.p'), {a:true,b:true,c:true}));
check('empty comprehension body is a parse error', () => errCode('[1 | ]','rego_parse_error'));
check('empty every needs a body', () => errCode('every x in [1] {}','rego_parse_error'));
check('no negated output capture', () => errCode('not count([],n)','rego_unsafe_var_error'));
check('strict builtin errors in templates surface', () =>
  errCode('$"{1/0}"','eval_builtin_error',{strict:true}));
check('first strict failure survives with replacements', () =>
  assert.throws(() => rows('v := 1/input with input as 0',{strict:true}),/div: divide by zero/));

check('named eq unifies', () => assert.deepEqual(one('eq(x, 42)'),{x:42}));
check('named assign declares', () => assert.deepEqual(one('assign(x, 42)'),{x:42}));
check('special membership calls check values', () =>
  assert.deepEqual(one('a := internal.member_2(1,[2]); b := internal.member_3("k",1,{"k":1})'), {a:false,b:true}));
check('wildcard cannot supply an unbound value', () => errCode('x = _','rego_unsafe_var_error'));
check('wildcard inside an array can wait for its partner', () =>
  assert.deepEqual(one('[x,x] = [_,1]'), {x:1}));
check('negating a unification checks existence', () => assert.equal(val('not input.a = 1'),true));
check('unification uses exact object size in either direction', () => undef('{"a":1, "b":2} = {"a":x}'));
check('numeric spelling retained for evaluated duplicate keys', () =>
  assert.equal(val('json.marshal({input:1,1:1})',{input:'1.0'}),'{"1":1}'));
check('reserved direct input query stays out of bindings', () =>
  assert.equal(Object.hasOwn(rows('input', {input:'0'})[0], 'bindings'),false));
check('a ref head can bind the index used by its value', () =>
  assert.deepEqual(modVal('package p\nr[input[i]] := i','data.p.r',{input:'["a","b"]'}),{a:0,b:1}));
check('a comprehension output key can bind its value index', () =>
  assert.deepEqual(val('{input[i]:i | true}',{input:'["a","b"]'}),{a:0,b:1}));
check('comprehension body cannot reference an unsafe output', () =>
  errCode('[x | x > 1]', 'rego_unsafe_var_error'));
check('separate comprehension local bindings do not leak', () =>
  assert.deepEqual(one('a := [x | x = 2]; b := [x | x = 3]'),{a:[2],b:[3]}));
check('a repeated argument matches only equal values', () =>
  assert.equal(modVal('package p\nf(x,x) := x','data.p.f(3,3)'),3));
check('repeated argument rejects distinct values', () =>
  undef('data.p.f(2,3)',{modules:['package p\nf(x,x) := x']}));
check('an unbound variable in a set cannot bind via an array', () => errCode('[{x}] = input','rego_unsafe_var_error'));
check('undefined negated refs respect scope under every', () =>
  assert.equal(val('every x in ["a", "b"] { not input[x] }',{input:'{}'}),true));
check('with input creates an object through scalar ancestors', () =>
  assert.deepEqual(val('input with input.a as "x" with input.a.b as "y"'),{a:{b:'y'}}));
examples([
  ['array.slice([1,2,3], 3, 1)',[]],
  ['array.concat([null,false],[])',[null,false]],
  ['object.get({"a":[{"b":null}]},["a",0,"b"],7)',null],
  ['object.get({"a":false},["a"],true)',false],
  ['object.union_n([{"a":{"x":1}},{"a":{"y":2}}])',{a:{x:1,y:2}}],
  ['{1.0, 1e0, -0} == {0,1}',true],
  ['intersection({{1,2},{2,3},{2}})',[2]],
  ['union({{1,2},{2,3},{2}})',[1,2,3]],
  ['1.2e-18 + 3e-19 == 0.0000000000000000015', true],
  ['100000000000000000000000000001 % 10',1],
  ['(1e32 + 1) - 1e32',1],
  ['9007199254740993.01 > 9007199254740993',true],
  ['[1,2] < [1,2,0]',true],
  ['{"a":2} > {"a":1,"b":3}',true],
  ['{1,3} > {1,2,4}',true],
  ['sprintf("%q", ["a\\b\\f"])','"a\\b\\f"'],
  ['sprintf("%q", ["x\u200By"])','"x\\u200by"'],
]);

check('named template helper formats mixed values', () =>
  assert.equal(val('internal.template_string(["n=", 2, " ", true])'), 'n=2 true'));
check('with uses the original context to compute all values', () =>
  assert.deepEqual(val('input with input.a as 2 with input.b as input.a', {input:'{"a":1}'}), {a:2,b:1}));
check('partial objects can have false or null keys', () =>
  assert.deepEqual(modVal('package p\nr[k] := k if some k in [false,null]', 'data.p.r'),{false:false,null:null}));
check('module imports do not leak across files', () =>
  assert.deepEqual(val('data.p',{modules:['package p\nimport input.a as x\na := x','package p\nimport input.b as x\nb := x'],input:'{"a":2,"b":3}'}),{a:2,b:3}));
check('shadowed imports are compile errors', () =>
  errCode('true','rego_compile_error',{modules:['package p\nimport data.q as x\nimport input.v as x']}));
check('function mock can call the original without recursion', () =>
  assert.equal(modVal('package p\nf(x) := x+1\ng(x) := f(x)*2','data.p.f(2) with data.p.f as data.p.g'),6));
check('function overloading and else do not override matched false', () =>
  assert.equal(modVal('package p\nf(1) := false else := true\nf(2) := 3','data.p.f(1)'),false));
check('ordered comparison still uses exact numbers across exponents', () =>
  assert.equal(val('1e-1000 < 1e-999'),true));
check('negative zero indexes as zero', () => assert.equal(val('[42][-0]'),42));
check('array ref with a ref index can bind an outer variable', () =>
  assert.deepEqual(binds('r := ["a","b"][input[i]]', {input:'[1,0]'}), [{i:0,r:'b'},{i:1,r:'a'}]));
check('only one unbound wildcard in set comprehension output', () =>
  assert.deepEqual(val('{input[_] | true}',{input:'[1,1,2]'}),[1,2]));
check('ground object key patterns are matched at their actual size', () =>
  undef('{"a": x} := input',{input:'{"a":1,"b":2}'}));
check('strict first error survives a later conflict', () =>
  assert.throws(() => mod('package p\nr := 1/0\nr := 2\nr := 3', 'data.p.r',{strict:true}), /divide by zero/));
check('strict error from a failing branch does not leak to the next query', () => {
  errCode('count(input)', 'eval_type_error', {strict:true,input:'false'});
  assert.equal(val('count(input)',{strict:true,input:'[]'}),0);
});
check('zero precision integer printing', () => assert.equal(val('sprintf("%.0d", [0])'),''));
check('integer precision disables width zero padding', () => assert.equal(val('sprintf("%06.3d", [7])'),'   007'));
check('float precision rounds ties to even', () => assert.equal(val('sprintf("%.0f", [2.5])'),'2'));
check('general float precision', () => assert.equal(val('sprintf("%.3g", [12345.6])'),'1.23e+04'));
check('normalization of the civil date handles a leap day', () =>
  assert.deepEqual(val('time.date(time.add_date(time.parse_rfc3339_ns("2024-02-29T12:34:56Z"),1,0,0))'),[2025,3,1]));
builtinFailure('union(input)', 'eval_type_error', '[]');
builtinFailure('intersection(input)', 'eval_type_error', '[]');
builtinFailure('time.add_date(input,0,0,1)', 'eval_type_error', '[0,"UTC"]');
builtinFailure('time.date(input)', 'eval_builtin_error', '[0,"UTC","RFC3339"]');
builtinFailure('time.parse_ns("2006-01-02 Mon","2020-01-01 Bad")');

console.log(`\n${passed} passed, ${failed} failed, ${passed + failed} total assertions`);
if (failures.length) {
  console.log('\nFailures:');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
