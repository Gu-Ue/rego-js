[![make.fun · desk-spec-rego-20261211](https://make.fun/badge/desk-spec-rego-20261211.svg)](https://make.fun/bounty/desk-spec-rego-20261211?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-rego-20261211)
[![rank](https://make.fun/badge/desk-spec-rego-20261211/Gu-Ue/rego-js/rank.svg)](https://make.fun/bounty/desk-spec-rego-20261211/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-rego-20261211)
[![reward](https://make.fun/badge/desk-spec-rego-20261211/Gu-Ue/rego-js/reward.svg)](https://make.fun/bounty/desk-spec-rego-20261211?utm_source=github&utm_medium=readme&utm_campaign=desk-spec-rego-20261211)

# rego-js

A Rego (Open Policy Agent policy language, v1 syntax) evaluator written from
scratch in plain JavaScript: ES modules, Node 22+, zero dependencies, no I/O
in the library.

This repository is the implementation workbench for the make.fun bounty
[desk-spec-rego-20261211](https://make.fun/bounty/desk-spec-rego-20261211).
The entry is `DESK.json`; the work is done via desk leaves, and this repo is
where the implementation lives.

## API

`src/index.js` exports `rego` and `RegoError`. `main.ts` at the repo root
re-exports both and runs a small self-demo when executed directly
(`node main.ts`).

```js
import { rego, RegoError } from './src/index.js';

const result = rego({
  modules: ['package test\np := input.x + 1'], // array of Rego v1 sources (default [])
  data: '{}',        // JSON text of the base document object (default "{}")
  input: '{"x": 41}', // JSON text of any value; absent => input is undefined
  query: 'x := data.test.p', // Rego query text (required)
  strict: false,     // strict builtin errors (default false)
});
// result is a string of canonical JSON text (see below)
```

`data` and `input` are JSON *texts*, not JavaScript values, so numbers keep
their exact text (`1.50`, a 30-digit integer) just as OPA reads them.

### Result format

The return value is a string: canonical JSON text of the result set, modeled
on `opa eval --format json` and simplified as follows.

- An array of rows, sorted canonically (by bindings, then expression values,
  in OPA's total order). Duplicate rows are removed.
- An undefined query is `"[]"`.
- Each row is
  `{"expressions":[{"value":...,"text":...,"location":{"row":n,"column":n}}, ...],"bindings":{...}}`
  with one expression entry per top-level query literal (its value, source
  text, and 1-based start location) and the bindings of every variable the
  query names (wildcards excluded).
- Sets encode as JSON arrays sorted in OPA order.
- Objects whose keys are all strings encode as JSON objects with keys sorted
  in OPA order. Any other object encodes as
  `{"$object":[[key, value], ...]}` with pairs in OPA key order.
- Numbers encode with their exact decimal text; a literal `1.0` stays `1.0`,
  while computed numbers are normalized (`0.1 + 0.2` is `0.3`).

### Errors

Failures throw `RegoError` (`err.name === 'RegoError'`) with `.code` and
`.message`, using OPA's codes where feasible: `rego_parse_error`,
`rego_compile_error`, `rego_type_error` (including undefined functions and
arity mismatches), `rego_unsafe_var_error`, `rego_recursion_error`,
`eval_conflict_error`, `eval_builtin_error`, `eval_type_error`, and
`eval_with_merge_error`. Messages are close to OPA's but not guaranteed
letter-for-letter.

Builtin errors follow OPA: in non-strict mode a failing builtin call is
undefined; with `strict: true` the whole query throws the first builtin
error encountered. Conflict, `with`-merge, and compile errors always throw.

## Feature coverage

| Area | Coverage |
|---|---|
| Lexer | identifiers, keywords (also as ref segments), string escapes incl. `\uXXXX` surrogate pairs, raw strings, exact decimal number literals, comments, template strings `$"...{expr}..."` and raw `` $`...` `` with `{{`/`}}` escapes |
| Parser | `package`, `import` (`data.`/`input.`, `as`, `rego.v1`/`future.keywords.*` no-ops), complete rules (`:=`, `=`, `if` with braced or single-literal bodies), `default`, `else` chains, partial set (`contains`), partial object (`p[k] := v`, `p[k]`), functions with pattern arguments, general ref heads (`p.q[x].r := v`, `a.b contains x`), bodies separated by newline/semicolon |
| Expressions | refs (`a.b`, `a["b"]`, `a[x]`, `input`/`data` roots), calls incl. output-argument form `count(xs, n)`, infix operators with OPA precedence (`in`, relations, `\|`, `&`, `+ -`, `* / %`), `=` unification, `:=` assignment, unary minus, `in` membership (`x in xs`, `k, v in xs`), `some x, y`, `some x in xs`, `every x in xs {...}`, `not expr`, array/set/object comprehensions, `with input as v` / `with data.x as v` / function and builtin replacement |
| Evaluation | backtracking iteration over refs into arrays/objects/sets (variables in refs enumerate), undefined semantics (`not undefined` holds), unification with nested destructuring patterns and repeated variables, complete-rule and function conflict detection, partial set/object collection with key conflicts, defaults, else chains, virtual documents (`data.pkg` extent merging rules and base data), body reordering for safety, recursion detection |
| Values | null/bool/exact-decimal number/string/array/object (any value as key)/set, OPA total order (null < bool < number < string < array < object < set), value equality (`1 == 1.0 == 1e0`), canonical iteration order, exact `BigInt`-based decimal `+ - *`, comparisons, and terminating division |
| Builtins | comparison, arithmetic, `abs/ceil/floor/round`, `numbers.range(_step)`, `to_number`, `format_int`, `bits.*`, `count/sum/product/max/min/sort/sort_by/all/any`, `array.concat/slice/reverse/flatten`, set `& \| -`, `intersection`, `union`, `object.get/keys/remove/filter/union/union_n/subset`, type checks and `type_name`, string family (`concat`, `split`, `strings.split_n`, affixes, `trim*`, `lower/upper`, `contains`, `indexof(_n)`, `strings.count`, `replace`, `strings.replace_n`, `substring`, `strings.reverse`), `sprintf` (common verbs, flags, width/precision, `%[n]` indexes), `json.marshal(_with_options)/unmarshal/is_valid/filter/remove/patch/pointer_escape`, `walk` as a relation, `graph.reachable(_paths)`, `base64/base64url/hex` (hand-rolled, no host codecs), `urlquery.*`, `uri.parse/is_valid`, `regex.match/is_valid/find_n/find_all_string_submatch_n/split/replace/template_match/globs_match` (basic), `glob.match/quote_meta`, `semver.is_valid/compare`, `units.parse/parse_bytes`, `net.cidr_is_valid/contains/intersects/contains_matches/expand/merge` (IPv4 + IPv6), `crypto.md5/sha1/sha256`, `crypto.hmac.*`, `io.jwt.decode/verify_hs256/384/512`, `time.parse_rfc3339_ns/parse_duration_ns/date/clock/weekday/add_date`, `trace`, `print` |
| Safety | locals declared by `:=`/`some`/`some ... in` are renamed apart (shadowing in comprehensions, `every`, negation); assigned-twice and referenced-above are compile errors; variables that cannot be bound before use in negation/`every`/comparisons/builtin arguments raise `rego_unsafe_var_error`; bodies are reordered so binders run before consumers |

Unknown builtins/functions are compile/type errors, never silent undefined.

## Tests

```
node test/run.mjs     # or: npm test
node main.ts          # smoke demo
```

The suite (466 assertions) covers language features, undefined propagation,
conflicts, defaults, else, comprehensions and shadowing, `with` modifiers,
imports, destructuring, ordering/equality, exact numbers, builtin families,
error codes, and strict vs non-strict builtin errors.

## Known limitations

Honest shortfalls relative to OPA v1.23:

- Error messages approximate OPA's wording; they are not letter-for-letter,
  and only the first error is reported (no multi-error lists, no locations
  in errors).
- No static type checker beyond undefined-function and arity checks: a
  builtin given a wrongly-typed literal (e.g. `count(1)`) is a runtime
  builtin error (undefined non-strict, `eval_type_error` strict) rather than
  OPA's compile-time `rego_type_error`.
- Division that does not terminate is rounded to 34 significant digits;
  OPA's `big.Float` text may differ in the last digits.
- Regex uses the host `RegExp` engine, not RE2: some RE2 syntax (e.g.
  `(?P<name>...)` is translated, but POSIX classes and RE2-only flags) and
  matching semantics differ; `regex.globs_match` is a basic approximation.
- `sprintf` covers common verbs/flags; exotic Go formatting (e.g. `%#v`
  Go-syntax output, `%U`) is approximated.
- Nondeterministic / host builtins are absent and raise undefined-function
  errors: `http.send`, `time.now_ns`, `rand.intn`, `uuid.rfc4122`,
  `net.lookup_ip_addr`, `opa.runtime`, `rego.metadata.*`.
- `and`/`or` logic operators (behind `import rego.v2` /
  `future.keywords.and`) are not implemented.
- Annotations (METADATA blocks) are parsed as comments and ignored.
- `with` on a partial-object key that conflicts with a complete sub-rule is
  reported as a key conflict at extent materialization; a few base/virtual
  merge corners may differ from OPA.
- Safety analysis is a practical approximation: some exotic programs OPA
  accepts may be reported unsafe, and vice versa.
- Performance is that of a straightforward tree-walking evaluator with
  per-context rule caching; no indexing or partial evaluation.

## Owner

- GitHub: Gu-Ue
- make.fun: @gu-ue

## License

MIT (see `LICENSE`).

Verified locally on 2026-12-12: `node test/run.mjs` — 466 passed, 0 failed.
