import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';

// Exercise pure source modules without a browser or a frontend build: each
// module is transpiled on its own and its relative imports (TypeScript or
// JSON) are loaded the same way. A bare import fails: these are the modules
// that need no framework.
const SRC = fileURLToPath(new URL('../../src/', import.meta.url));

function resolveSpec(from, spec) {
  if (!spec.startsWith('.')) throw new Error(`${from} imports ${spec}: not a pure module`);
  const base = resolve(dirname(from), spec);
  const candidates = base.endsWith('.json') ? [base] : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`];
  const found = candidates.find((p) => existsSync(p));
  if (!found) throw new Error(`${from} imports ${spec}: not found`);
  return found;
}

const modules = new Map();

function load(file) {
  if (modules.has(file)) return modules.get(file).exports;
  if (file.endsWith('.json')) {
    const module = { exports: JSON.parse(readFileSync(file, 'utf8')) };
    modules.set(file, module);
    return module.exports;
  }
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
      jsx: ts.JsxEmit.ReactJSX,
    },
    fileName: file,
  });
  const module = { exports: {} };
  modules.set(file, module);
  const run = vm.runInThisContext(`(function (exports, require, module) {${outputText}\n})`, {
    filename: file,
  });
  run(module.exports, (spec) => load(resolveSpec(file, spec)), module);
  return module.exports;
}

/** The exports of `src/<path>`, e.g. `loadSource('shared/lib/metrics.ts')`. */
export function loadSource(path) {
  return load(resolve(SRC, path));
}
