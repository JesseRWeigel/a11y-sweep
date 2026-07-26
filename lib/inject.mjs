// Builds the classic-script source that gets injected into every audited page.
//
// lib/color.mjs is an ES module because node's test suite imports it directly and asserts
// published WCAG reference values against it. The in-page checks need the same functions, and
// a page script cannot import from the audit runner's filesystem. So the module's source text
// is read, its `export` keywords are removed, and it is concatenated with lib/page-checks.js
// into one classic script. Top-level function declarations in a classic script become globals,
// which is how the IIFE in page-checks.js sees parseColor, contrastRatio and the rest.
//
// The consequence, stated here because it is easy to break: lib/color.mjs must never gain an
// `import` statement. buildInjectSource throws if one appears rather than shipping a script
// that fails silently in the browser.

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const COLOR_PATH = path.join(HERE, 'color.mjs');
const CHECKS_PATH = path.join(HERE, 'page-checks.js');
const PROBES_PATH = path.join(HERE, 'probes.js');

export function stripExports(src, file) {
  if (/^\s*import\s/m.test(src)) {
    throw new Error(
      `${file} contains an import statement. It is injected into the browser as a classic `
      + 'script and cannot have imports. See the comment at the top of lib/inject.mjs.'
    );
  }
  return src.replace(/^export\s+/gm, '');
}

let cached = null;

/** Source of the checks bundle, to be added to a loaded page with addScriptTag. */
export async function buildInjectSource() {
  if (cached) return cached;
  const [color, checks] = await Promise.all([
    readFile(COLOR_PATH, 'utf8'),
    readFile(CHECKS_PATH, 'utf8'),
  ]);
  cached = `${stripExports(color, 'lib/color.mjs')}\n;\n${checks}\n`;
  return cached;
}

/** Source of the probe bundle, to be added with addInitScript before navigation. */
export async function buildProbeSource() {
  return readFile(PROBES_PATH, 'utf8');
}

export const paths = { COLOR_PATH, CHECKS_PATH, PROBES_PATH };
