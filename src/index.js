// Public API: rego({modules, data, input, query, strict}) and RegoError.
//
// Returns canonical JSON text of the result set: an array of rows sorted
// canonically (by bindings, then expression values, in OPA order), each row
//   {"expressions":[{"value":...,"text":...,"location":{"row":n,"column":n}}],
//    "bindings":{...}}
// An undefined query is "[]". Sets encode as arrays in OPA order. Objects
// with all-string keys encode as JSON objects with sorted keys; other
// objects encode as {"$object":[[key,value],...]} in OPA key order.
import {
  UNDEF, Obj, objOf, parseJSON, jsonTextOf, compare, RegoError,
  parseErr, compileErr,
} from './value.js';
import { parseModule, parseQuery } from './parser.js';
import { compileProgram } from './compile.js';
import { Context, rootEnv, evalBodyTracked } from './eval.js';

export { RegoError };

export function rego(options = {}) {
  const {
    modules = [],
    data = '{}',
    input = undefined,
    query,
    strict = false,
  } = options;
  if (typeof query !== 'string') throw compileErr('query is required');
  if (!Array.isArray(modules) || modules.some((m) => typeof m !== 'string')) {
    throw compileErr('modules must be an array of strings');
  }
  const parsedModules = modules.map((text, i) => parseModule(text, i));
  const queryBody = parseQuery(query);
  const program = compileProgram(parsedModules, queryBody);

  let baseData;
  try {
    baseData = parseJSON(data);
  } catch (e) {
    throw parseErr(`could not parse data JSON: ${e.message}`);
  }
  if (!(baseData instanceof Obj)) throw compileErr('data must be a JSON object');
  let inputValue = UNDEF;
  if (input !== undefined) {
    try {
      inputValue = parseJSON(input);
    } catch (e) {
      throw parseErr(`could not parse input JSON: ${e.message}`);
    }
  }

  const ctx = new Context(program, baseData, inputValue, strict);
  const rows = [];
  try {
    for (const { env, values } of evalBodyTracked(program.query, rootEnv(ctx))) {
      const bindings = [];
      for (const { original, renamed } of program.queryVars) {
        if (env.vars.has(renamed)) bindings.push([original, env.vars.get(renamed)]);
      }
      const expressions = program.query.map((lit, index) => ({
        value: values.get(index) ?? true,
        text: lit.text,
        row: lit.line,
        column: lit.col,
      }));
      rows.push({ bindings: objOf(bindings), expressions });
    }
  } catch (e) {
    if (strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];
    throw e;
  }
  if (strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];

  rows.sort((a, b) => {
    const byBindings = compare(a.bindings, b.bindings);
    if (byBindings !== 0) return byBindings;
    return compare(
      a.expressions.map((e) => e.value),
      b.expressions.map((e) => e.value));
  });
  const rowTexts = [];
  const seen = new Set();
  for (const row of rows) {
    const expressionsText = row.expressions.map((e) =>
      '{"value":' + jsonTextOf(e.value) +
      ',"text":' + JSON.stringify(e.text) +
      ',"location":{"row":' + e.row + ',"column":' + e.column + '}}').join(',');
    const text = '{"expressions":[' + expressionsText + '],"bindings":' +
      jsonTextOf(row.bindings) + '}';
    if (!seen.has(text)) { seen.add(text); rowTexts.push(text); }
  }
  return '[' + rowTexts.join(',') + ']';
}
