// Public API: rego({modules, data, input, query, strict}) and RegoError.
//
// Rows are sorted by canonical JSON text, including repeated solutions.
import { marshalJSON } from './builtins.js';
import {
  UNDEF, Obj, objOf, parseJSON, compare, RegoError,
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
      const expressions = program.query.map((lit, index) =>
        objOf([['text', lit.text], ['value', values.get(index)]]));
      const fields = [['expressions', expressions]];
      if (bindings.length) fields.push(['bindings', objOf(bindings)]);
      rows.push(marshalJSON(objOf(fields), false));
    }
  } catch (e) {
    if (strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];
    throw e;
  }
  if (strict && ctx.builtinErrors.length > 0) throw ctx.builtinErrors[0];

  return '[' + rows.sort(compare).join(',') + ']';
}
