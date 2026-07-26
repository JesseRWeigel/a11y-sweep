// Baseline comparison, which is what makes this usable in CI on a site that is not yet clean.
//
// Failing the build on "any violation" is unusable on an existing project, so the run is compared
// against a recorded baseline and only new violations fail. Fixed ones are reported too, because a
// baseline that is never pruned rots into a permission slip.

import fs from 'node:fs';

import { fingerprint } from './report.mjs';

/**
 * One entry per failing finding, not per report group.
 *
 * The report groups a defect across themes and targets so a human reads it once. The baseline
 * must not: a violation that appears in the dark scheme only, on a page that already fails in
 * light, would merge into the existing group and inherit its fingerprint, and CI would pass a
 * genuine regression. The fingerprint therefore includes target, theme and motion preference.
 */
export function toBaseline(report) {
  const seen = new Map();
  for (const g of report.groups) {
    for (const f of g.findings) {
      if (f.status !== 'fail' && f.status !== 'error') continue;
      const id = fingerprint(f);
      if (seen.has(id)) continue;
      seen.set(id, {
        id, check: f.check, wcag: f.wcag || null, level: f.level,
        selector: f.selector, target: f.target, theme: f.theme, motion: f.motion,
      });
    }
  }
  const entries = [...seen.values()].sort((a, b) => a.id.localeCompare(b.id));
  return { version: 1, recordedAt: report.generatedAt, count: entries.length, entries };
}

export function readBaseline(file) {
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
    throw new Error(`${file} is not a v1 a11y-sweep baseline`);
  }
  return parsed;
}

export function writeBaseline(file, report) {
  fs.writeFileSync(file, `${JSON.stringify(toBaseline(report), null, 2)}\n`);
}

/** { added, removed, unchanged } comparing a report's violations to a baseline. */
export function diffBaseline(baseline, report) {
  const now = toBaseline(report).entries;
  const known = new Set(baseline.entries.map((e) => e.id));
  const current = new Set(now.map((e) => e.id));
  return {
    added: now.filter((e) => !known.has(e.id)),
    removed: baseline.entries.filter((e) => !current.has(e.id)),
    unchanged: now.filter((e) => known.has(e.id)),
  };
}
