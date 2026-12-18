// "npm run web" (15-dec): builds docs/try/index.html, the page where anyone tries Payment Gate in a browser,
// with no Jira site, no account and no install. It runs the app's own code: the same files of src/ that the
// Forge app and "npm run demo" run (the gate, the ticket reader, the panel, can-pay, the payment-file check,
// the two approvals, the signature, "Verify before upload", since 16-dec the bank's export forwarded as a ticket and, since 18-dec,
// the panel's "What the team knows" on an in-memory Jira search and Teamwork Graph), on an in-memory store, compiled from
// TypeScript here. Node's crypto and url modules are replaced by web/shims/, which test/web.test.ts checks
// against Node's own. The page is one file, so it also opens from disk.
//   npm run web            writes docs/try/index.html
//   npm run web -- --check fails if docs/try/index.html is not what the sources give (the tests run it too)
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const OUT = 'docs/try/index.html';

/** The modules the page calls; whatever they import comes along. */
const ENTRIES = {
  store: 'src/forge/store.ts',
  handlers: 'src/forge/handlers.ts',
  site: 'src/forge/site.ts',
  releases: 'src/forge/releases.ts',
  panel: 'src/forge/panel-model.ts',
  draft: 'src/core/request-draft.ts',
  iban: 'src/core/iban.ts',
  demo: 'src/core/demo-data.ts',
  policy: 'src/core/policy-text.ts',
  jira: 'web/page-jira.ts',
  context: 'src/forge/supplier-context.ts',
  graph: 'web/page-graph.ts',
};
/** Node's modules, as the page has them. Any other import outside src/ stops the build. */
const SHIMS = { 'node:crypto': 'web/shims/node-crypto.ts', 'node:url': 'web/shims/node-url.ts' };
const BUFFER = 'web/shims/buffer.ts';

const read = (file) => readFileSync(join(ROOT, file), 'utf8').replace(/\r\n?/g, '\n');

function compile(file) {
  const out = ts.transpileModule(read(file), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, isolatedModules: true, esModuleInterop: false, sourceMap: false },
  });
  return out.outputText.replace(/\n\/\/# sourceMappingURL=.*$/, '').trimEnd();
}

function resolveImport(from, spec) {
  if (SHIMS[spec]) return SHIMS[spec];
  if (!spec.startsWith('.')) throw new Error(`${from} imports "${spec}", which the browser page does not have.`);
  const base = posix.join(posix.dirname(from), spec);
  for (const file of [base, `${base}.ts`, `${base}/index.ts`]) if (/\.ts$/.test(file) && existsSync(join(ROOT, file))) return file;
  throw new Error(`${from} imports "${spec}", which is not a file of the repository.`);
}

/** Every module the entries need, compiled, with where each of its imports points. */
function modules() {
  const found = new Map();
  const todo = [BUFFER, ...Object.values(ENTRIES)];
  while (todo.length) {
    const file = todo.shift();
    if (found.has(file)) continue;
    const code = compile(file);
    const deps = {};
    for (const [, spec] of code.matchAll(/\brequire\("([^"]+)"\)/g)) deps[spec] = resolveImport(file, spec);
    found.set(file, { code, deps });
    todo.push(...Object.values(deps));
  }
  return new Map([...found].sort(([a], [b]) => a.localeCompare(b)));
}

/** The app's code as one script: it defines globalThis.PaymentGate. */
export function bundle() {
  const mods = modules();
  const parts = [...mods].map(([file, { code, deps }]) =>
    `${JSON.stringify(file)}: [${JSON.stringify(deps)}, function (require, module, exports) {\n${code}\n}],`);
  return [
    `// Payment Gate for Jira: the app's own code for the browser page, built by scripts/build-web.mjs (do not edit).`,
    `// From: ${[...mods.keys()].join(', ')}.`,
    '(function () {',
    '"use strict";',
    'let Buffer;',
    'const defs = {',
    ...parts,
    '};',
    'const done = {};',
    'function load(file) {',
    '  if (done[file]) return done[file].exports;',
    '  const [deps, run] = defs[file];',
    '  const module = (done[file] = { exports: {} });',
    '  run((spec) => load(deps[spec]), module, module.exports);',
    '  return module.exports;',
    '}',
    `Buffer = load(${JSON.stringify(BUFFER)}).Buffer;`,
    `globalThis.PaymentGate = {${Object.entries(ENTRIES).map(([k, f]) => ` ${k}: load(${JSON.stringify(f)})`).join(',')}, sources: ${JSON.stringify([...mods.keys()])} };`,
    '})();',
  ].join('\n');
}

/** Inline script text must not close or comment out the script element. */
const inline = (js) => js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');

export function page() {
  const html = read('web/page.html');
  const fill = { '/* STYLE */': read('web/page.css'), '/* APP CODE */': inline(bundle()), '/* PAGE */': inline(read('web/page.js')) };
  return Object.entries(fill).reduce((h, [mark, text]) => {
    if (h.split(mark).length !== 2) throw new Error(`web/page.html needs exactly one ${mark}`);
    return h.replace(mark, () => text);
  }, html);
}

if (process.argv[1]?.endsWith('build-web.mjs')) {
  const html = page();
  const target = join(ROOT, OUT);
  if (process.argv.includes('--check')) {
    const now = existsSync(target) ? readFileSync(target, 'utf8') : '';
    if (now !== html) {
      console.error(`${OUT} is not what the sources give: run "npm run web" and commit it.`);
      process.exit(1);
    }
    console.log(`${OUT} is up to date.`);
  } else {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, html);
    console.log(`Wrote ${OUT} (${Math.round(html.length / 1024)} KB).`);
  }
}
