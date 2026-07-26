// The injection bundle is the seam between the node-side unit tests and the in-page checks.
// If it silently produces a script that cannot run, every in-page check returns nothing and the
// audit reports a clean page. These tests exist because that failure is invisible from the outside.

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

import { buildInjectSource, buildProbeSource, stripExports, paths } from '../lib/inject.mjs';

/**
 * Parse without running. vm.Script compiles the source the same way a browser does when it
 * loads a classic script, and throws on a syntax error, but nothing in the source executes.
 */
function assertParses(src, what) {
  assert.doesNotThrow(() => new vm.Script(src, { filename: what }), `${what} must parse`);
}

test('the bundle contains both halves and no module syntax', async () => {
  const src = await buildInjectSource();
  assert.match(src, /function relativeLuminance/);
  assert.match(src, /function contrastRatio/);
  assert.match(src, /window\.__a11ySweep/);
  assert.doesNotMatch(src, /^export\s/m, 'export keywords must be stripped for a classic script');
  assert.doesNotMatch(src, /^import\s/m);
});

test('the bundle parses as a classic script', async () => {
  // lib/color.mjs shipped with `a ?? b || c`, which is a SyntaxError, and nothing caught it until
  // a browser refused to load the bundle. This is the test that would have caught it.
  assertParses(await buildInjectSource(), 'inject bundle');
});

test('the probe bundle parses and installs a probe object', async () => {
  const src = await buildProbeSource();
  assertParses(src, 'probe bundle');
  assert.match(src, /window\.__a11yProbes/);
  assert.match(src, /requestAnimationFrame/);
  assert.match(src, /matchMedia/);
});

test('every exported colour function survives the strip', async () => {
  const raw = await readFile(paths.COLOR_PATH, 'utf8');
  const exported = [...raw.matchAll(/^export function (\w+)/gm)].map((m) => m[1]);
  assert.ok(exported.length >= 8, `expected several exports, found ${exported.length}`);
  const src = await buildInjectSource();
  for (const name of exported) {
    assert.match(src, new RegExp(`function ${name}\\s*\\(`), `${name} missing from the bundle`);
  }
});

test('stripExports removes only the export keyword', () => {
  const out = stripExports('export function f() { return 1; }\nexport const K = 2;\n', 'x');
  assert.equal(out, 'function f() { return 1; }\nconst K = 2;\n');
  assertParses(out, 'stripped source');
});

test('an import in the injected source is a hard error, not a broken bundle', () => {
  // Guarding the trap described at the top of lib/inject.mjs: an import statement would make the
  // browser reject the classic script, every in-page check would return nothing, and the audit
  // would report a clean page. Refusing loudly is the only safe behaviour.
  assert.throws(
    () => stripExports("import x from 'nowhere';\nexport function f() {}\n", 'lib/color.mjs'),
    /contains an import statement/
  );
});
