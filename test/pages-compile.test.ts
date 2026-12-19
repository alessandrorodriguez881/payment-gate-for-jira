// The two pages (src/frontend/*.jsx) are bundled only by "forge deploy", so before 19-dec a page that did
// not compile still passed npm test: a second "const money" in admin.jsx was found by the deploy. Here the
// TypeScript compiler reads both pages as the bundler would (JSX, ES modules) and fails on any error but an
// import it is not asked to resolve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const dir = fileURLToPath(new URL('../src/frontend/', import.meta.url));
const pages = readdirSync(dir).filter((f) => f.endsWith('.jsx')).map((f) => dir + f);
const UNRESOLVED = new Set([2307, 7016]); // "Cannot find module" and "no declaration file": not asked here

test('the Jira pages compile: no syntax error and no name declared twice', () => {
  assert.ok(pages.length >= 2, `pages found: ${pages.join(', ')}`);
  const program = ts.createProgram(pages, {
    allowJs: true, noEmit: true, noResolve: true, skipLibCheck: true,
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler, target: ts.ScriptTarget.ES2022,
    types: [],
  });
  const errors = [...program.getSyntacticDiagnostics(), ...program.getSemanticDiagnostics()]
    .filter((d) => d.category === ts.DiagnosticCategory.Error && !UNRESOLVED.has(d.code))
    .map((d) => {
      const where = d.file && d.start !== undefined ? d.file.getLineAndCharacterOfPosition(d.start) : undefined;
      return `${d.file?.fileName.split('/').pop()}:${where ? where.line + 1 : '?'} TS${d.code} ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`;
    });
  assert.deepEqual(errors, []);
});
