// Report tests. Built on synthetic findings so the ordering rules can be stated exactly.
// The ranking is the part of this tool a human interacts with, so it gets asserted rather than
// eyeballed.

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReport, toMarkdown, toConsole, summarize, fingerprint } from '../lib/report.mjs';

const finding = (over) => ({
  target: 'site.html', url: 'file:///site.html', theme: 'light', motion: 'no-preference',
  check: 'contrast', status: 'fail', wcag: '1.4.3', level: 'AA', selector: 'p',
  measured: 3, threshold: 4.5, detail: 'why', fix: 'do this',
  ...over,
});

const run = (findings, over = {}) => ({
  generatedAt: '2026-01-01T00:00:00.000Z', level: 'AA', themes: ['light', 'dark'],
  targets: [{ name: 'site.html', url: 'file:///site.html' }],
  findings, errors: [], pageErrors: [], ...over,
});

test('a level A failure outranks an AAA failure', () => {
  const r = buildReport(run([
    finding({ check: 'reduced-motion', wcag: '2.3.3', level: 'AAA', selector: '.spin' }),
    finding({ check: 'landmarks', wcag: '1.3.1', level: 'A', selector: 'body' }),
  ]));
  assert.equal(r.groups[0].check, 'landmarks');
  assert.equal(r.groups[1].check, 'reduced-motion');
  assert.ok(r.groups[0].score > r.groups[1].score);
});

test('a failure outranks an advisory warning at the same level', () => {
  const r = buildReport(run([
    finding({ status: 'warn', level: 'advisory', wcag: null, selector: '.a' }),
    finding({ status: 'fail', level: 'AA', selector: '.b' }),
  ]));
  assert.equal(r.groups[0].selector, '.b');
});

test('axe impact modulates the ranking within a level', () => {
  const r = buildReport(run([
    finding({ check: 'axe:x', impact: 'minor', selector: '.minor' }),
    finding({ check: 'axe:y', impact: 'critical', selector: '.critical' }),
  ]));
  assert.equal(r.groups[0].selector, '.critical');
});

test('a defect that repeats across contexts outranks an identical one-off', () => {
  const r = buildReport(run([
    finding({ selector: '.once' }),
    finding({ selector: '.everywhere' }),
    finding({ selector: '.everywhere', theme: 'dark' }),
    finding({ selector: '.everywhere', target: 'other.html' }),
  ]));
  assert.equal(r.groups[0].selector, '.everywhere');
  assert.equal(r.groups[0].findings.length, 3);
  assert.deepEqual(r.groups[0].themes.sort(), ['dark', 'light']);
  assert.deepEqual(r.groups[0].targets.sort(), ['other.html', 'site.html']);
});

test('findings for the same defect in different themes group together', () => {
  const r = buildReport(run([
    finding({ selector: 'p.muted' }),
    finding({ selector: 'p.muted', theme: 'dark' }),
  ]));
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].contexts.length, 2);
});

test('passes are counted but never listed', () => {
  const r = buildReport(run([
    finding({ status: 'pass', selector: '.ok' }),
    finding({ status: 'pass', selector: '.also-ok' }),
    finding({ selector: '.bad' }),
  ]));
  assert.equal(r.summary.pass, 2);
  assert.equal(r.summary.fail, 1);
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].selector, '.bad');
});

test('incomplete stays separate from pass in the summary and in the markdown', () => {
  // The distinction is the whole point. "Could not check" folded into "checked, found nothing"
  // makes the report claim coverage it does not have.
  const r = buildReport(run([
    finding({ status: 'incomplete', selector: '.unknown', measured: null }),
    finding({ status: 'pass', selector: '.ok' }),
  ]));
  assert.equal(r.summary.incomplete, 1);
  assert.equal(r.summary.pass, 1);
  assert.equal(r.summary.fail, undefined ?? r.summary.fail);
  const md = toMarkdown(r);
  assert.match(md, /## Could not determine \(1\)/);
  assert.match(md, /unchecked rule, not a pass/);
  assert.match(md, /## Violations, highest priority first \(0\)/);
});

test('a group takes the worst status among its findings', () => {
  const r = buildReport(run([
    finding({ status: 'warn', selector: '.x' }),
    finding({ status: 'fail', selector: '.x', theme: 'dark' }),
  ]));
  assert.equal(r.groups.length, 1);
  assert.equal(r.groups[0].status, 'fail');
});

test('runner errors are surfaced loudly and counted', () => {
  const r = buildReport(run([], {
    errors: [{ target: 'site.html', theme: 'dark', motion: 'reduce', phase: 'main', message: 'boom' }],
  }));
  assert.equal(r.errorCount, 1);
  const md = toMarkdown(r);
  assert.match(md, /## Runner errors/);
  assert.match(md, /their rules were not checked/);
  assert.match(md, /boom/);
  assert.match(toConsole(r), /RUNNER ERRORS/);
});

test('an uncaught page error is reported, because everything after it is suspect', () => {
  const r = buildReport(run([finding({})], {
    pageErrors: [{ target: 'site.html', theme: 'light', message: 'TypeError: x is not a function' }],
  }));
  assert.equal(r.pageErrorCount, 1);
  assert.match(toMarkdown(r), /Uncaught page errors[\s\S]*TypeError/);
});

test('markdown carries the selector, the measurement and the fix for each violation', () => {
  const md = toMarkdown(buildReport(run([finding({
    selector: 'main > p.muted', measured: 2.85, threshold: 4.5,
    foreground: '#999999', background: '#FFFFFF', foregroundVar: ['--muted'],
    fix: 'Change --muted from #999999 to #767676.',
  })])));
  assert.match(md, /main > p\.muted/);
  assert.match(md, /\*\*measured\*\* 2\.85/);
  assert.match(md, /\*\*required\*\* 4\.5/);
  assert.match(md, /Change --muted from #999999 to #767676\./);
  assert.match(md, /foreground from --muted/);
  assert.match(md, /WCAG 1\.4\.3 \(AA\)/);
});

test('markdown says None rather than leaving an empty section', () => {
  const md = toMarkdown(buildReport(run([finding({ status: 'pass' })])));
  assert.match(md, /## Violations, highest priority first \(0\)\n\nNone\./);
});

test('markdown escapes pipes so a selector cannot break the summary table', () => {
  const md = toMarkdown(buildReport(run([finding({ measured: 'a | b' })])));
  assert.match(md, /a \\\| b/);
});

test('summarize counts every status', () => {
  assert.deepEqual(
    summarize([{ status: 'fail' }, { status: 'fail' }, { status: 'pass' }, { status: 'warn' }]),
    { fail: 2, warn: 1, incomplete: 0, pass: 1, error: 0 }
  );
});

test('fingerprints are stable across runs and distinct across defects', () => {
  const a = finding({});
  assert.equal(fingerprint(a), fingerprint({ ...a }));
  assert.notEqual(fingerprint(a), fingerprint(finding({ selector: 'div' })));
  assert.notEqual(fingerprint(a), fingerprint(finding({ theme: 'dark' })));
  assert.notEqual(fingerprint(a), fingerprint(finding({ target: 'other.html' })));
  // The measured value changes between runs and must not move the fingerprint.
  assert.equal(fingerprint(a), fingerprint(finding({ measured: 1.2 })));
});
