// Entry point: re-exports the public API from src/index.js and, when run
// directly (`node main.ts`), prints a small self-demo. Plain JavaScript in a
// .ts file so Node's type stripping accepts it without transformation.
import { rego, RegoError } from './src/index.js';

export { rego, RegoError };

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  const modules = [`
package authz

default allow := false

allow if {
  some role in input.user.roles
  role == "admin"
}

greeting := $"hello {input.user.name}, allow={allow}"
`];
  const result = rego({
    modules,
    input: '{"user": {"name": "zi", "roles": ["admin"]}}',
    query: 'x := data.authz',
  });
  console.log(result);
}
