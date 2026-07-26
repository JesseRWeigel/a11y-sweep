// Baseline tests. The baseline is what lets CI fail on regressions without demanding a clean
// slate first, so its diff has to be right in both directions: a new violation must be caught,
// and a fixed one must be reported so the baseline does not quietly accumulate debt.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { buildReport } from '../lib/report.mjs';
import { toBaseline, diffBaseline, readBaseline, writeBaseline } from '../lib/baseline.mjs';

const finding = (over) => ({
  target: 'site.html', url: 'file:///site.html', theme: 'light', motion: 'no-preference',
  check: 'contrast', status: 'fail', wcag: '1.4.3', level: 'AA', selector: 'p',
  measured: 3, threshold: 4.5, fix: 'do this', ...over,
});

const report = (findings) => buildReport({
  generatedAt: '2026-01-01T00:00:00.000Z', level: 'AA', themes: ['light'],
  targets: [{ name: 'site.html', url: 'file:///site.html' }],
  findings, errors: [], pageErrors: [],
});

test('a baseline records only violations, not warnings or passes', () => {
  const b = toBaseline(report([
    finding({ selector: '.bad' }),
    finding({ selector: '.warned', status: 'warn' }),
    finding({ selector: '.fine', status: 'pass' }),
    finding({ selector: '.unknown', status: 'incomplete' }),
  ]));
  assert.equal(b.count, 1);
  assert.equal(b.entries[0].selector, '.bad');
});

test('an unchanged run produces no new violations', () => {
  const r = report([finding({ selector: '.a' }), finding({ selector: '.b' })]);
  const d = diffBaseline(toBaseline(r), r);
  assert.equal(d.added.length, 0);
  assert.equal(d.removed.length, 0);
  assert.equal(d.unchanged.length, 2);
});

test('a new violation is detected', () => {
  const before = toBaseline(report([finding({ selector: '.a' })]));
  const after = report([finding({ selector: '.a' }), finding({ selector: '.b' })]);
  const d = diffBaseline(before, after);
  assert.equal(d.added.length, 1);
  assert.equal(d.added[0].selector, '.b');
  assert.equal(d.removed.length, 0);
});

test('a fixed violation is reported as removed', () => {
  const before = toBaseline(report([finding({ selector: '.a' }), finding({ selector: '.b' })]));
  const after = report([finding({ selector: '.a' })]);
  const d = diffBaseline(before, after);
  assert.equal(d.added.length, 0);
  assert.equal(d.removed.length, 1);
  assert.equal(d.removed[0].selector, '.b');
});

test('the same defect appearing in a second theme counts as new', () => {
  // A regression that only shows up in dark mode has to fail the build. If theme were dropped
  // from the fingerprint this would be invisible.
  const before = toBaseline(report([finding({ selector: '.a' })]));
  const after = report([finding({ selector: '.a' }), finding({ selector: '.a', theme: 'dark' })]);
  assert.equal(diffBaseline(before, after).added.length, 1);
});

test('a changed measurement on a known defect is not a new violation', () => {
  const before = toBaseline(report([finding({ selector: '.a', measured: 2.8 })]));
  const after = report([finding({ selector: '.a', measured: 3.1 })]);
  assert.equal(diffBaseline(before, after).added.length, 0);
});

test('baselines round-trip through the filesystem', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-'));
  const file = path.join(dir, 'baseline.json');
  try {
    assert.equal(readBaseline(file), null, 'a missing baseline reads as null, not an error');
    const r = report([finding({ selector: '.a' })]);
    writeBaseline(file, r);
    const back = readBaseline(file);
    assert.equal(back.version, 1);
    assert.equal(back.entries.length, 1);
    assert.equal(diffBaseline(back, r).added.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a baseline in an unknown format is rejected instead of ignored', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-'));
  const file = path.join(dir, 'baseline.json');
  try {
    fs.writeFileSync(file, '{"version": 99, "entries": []}');
    assert.throws(() => readBaseline(file), /not a v1 a11y-sweep baseline/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
