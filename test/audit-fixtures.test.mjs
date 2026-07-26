// The matched-pair test. This is the one that decides whether the tool works.
//
// fixtures/violations.html breaks every rule the sweep implements. fixtures/clean.html satisfies
// every one of them, in both colour schemes. For each rule the assertion is two-sided:
//
//   the rule must FAIL on violations.html   (so a rule that never fires is caught)
//   the rule must NOT fail on clean.html    (so a rule that fires on everything is caught)
//
// A one-sided suite would pass on a checker that flags every element on every page, which is
// exactly as useless as one that flags nothing.

import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { chromium } from 'playwright-core';

import { audit } from '../lib/audit.mjs';
import { buildReport } from '../lib/report.mjs';
import { parseColor, contrastRatio } from '../lib/color.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures');
const VIOLATIONS = path.join(FIXTURES, 'violations.html');
const CLEAN = path.join(FIXTURES, 'clean.html');
const TRAP = path.join(FIXTURES, 'trap.html');

// Rules implemented in lib/page-checks.js and lib/focus.mjs.
const OWN_RULES = [
  'doctype', 'quirks-mode', 'html-lang', 'document-title', 'meta-viewport',
  'contrast', 'non-text-contrast', 'heading-order', 'landmarks', 'link-text',
  'reduced-motion', 'focus-visible', 'focus-appearance', 'focus-order',
];

// Rules that come from axe-core. Listed explicitly so a broken axe injection is caught: if the
// script tag failed, every one of these would report zero failures on a page that breaks them all.
const AXE_RULES = [
  'axe:image-alt', 'axe:label', 'axe:link-name', 'axe:color-contrast',
  'axe:html-has-lang', 'axe:document-title', 'axe:heading-order', 'axe:empty-heading',
  'axe:landmark-one-main', 'axe:page-has-heading-one', 'axe:region',
  'axe:meta-viewport', 'axe:tabindex',
];

let run;
let report;

before(async () => {
  run = await audit([VIOLATIONS, CLEAN], { themes: ['light', 'dark'], level: 'AA' });
  report = buildReport(run);
}, { timeout: 120000 });

const on = (target, pred = () => true) => run.findings.filter((f) => f.target === target && pred(f));
const failsOn = (target, check) => on(target, (f) => f.check === check && f.status === 'fail');

test('the run completed without runner errors', () => {
  // A pass that could not execute has not verified anything. This has to be checked before
  // anything below is meaningful.
  assert.deepEqual(run.errors, [], 'no pass may fail to complete');
  assert.deepEqual(run.pageErrors, [], 'no fixture may throw while loading');
});

test('both colour schemes were actually exercised', () => {
  const themes = new Set(run.findings.map((f) => f.theme));
  assert.deepEqual([...themes].sort(), ['dark', 'light']);
  const motions = new Set(run.findings.map((f) => f.motion));
  assert.deepEqual([...motions].sort(), ['no-preference', 'reduce']);
});

for (const check of [...OWN_RULES, ...AXE_RULES]) {
  test(`${check}: fires on violations.html`, () => {
    const hits = failsOn('violations.html', check);
    assert.ok(hits.length > 0,
      `${check} produced no failure on the negative control. Checks seen there: `
      + `${[...new Set(on('violations.html').map((f) => f.check))].sort().join(', ')}`);
  });

  test(`${check}: stays quiet on clean.html`, () => {
    const hits = failsOn('clean.html', check);
    assert.deepEqual(hits.map((f) => `${f.theme}:${f.selector}: ${f.measured}`), [],
      `${check} produced a false positive on the positive control`);
  });
}

test('clean.html produces no failures at all, in either scheme', () => {
  const fails = on('clean.html', (f) => f.status === 'fail');
  assert.deepEqual(fails.map((f) => `${f.check} ${f.theme} ${f.selector}`), []);
});

test('clean.html was genuinely inspected rather than skipped', () => {
  // A checker that returns nothing would also produce zero failures. Pass records prove the
  // checks ran and reached a determination.
  const passes = on('clean.html', (f) => f.status === 'pass');
  assert.ok(passes.length >= 20, `expected many pass records, got ${passes.length}`);
  const contrastPasses = on('clean.html', (f) => f.check === 'contrast' && f.status === 'pass');
  assert.ok(contrastPasses.length >= 12,
    `expected contrast to measure text in both schemes, got ${contrastPasses.length}`);
  const focusPasses = on('clean.html', (f) => f.check === 'focus-visible' && f.status === 'pass');
  assert.ok(focusPasses.length >= 8,
    `expected the Tab walk to clear every control in both schemes, got ${focusPasses.length}`);
});

test('clean.html leaves no contrast pair undetermined', () => {
  // Every text node there sits on an explicit background, so "could not measure" would mean the
  // background resolver gave up somewhere it should not have.
  const unknown = on('clean.html', (f) => f.check === 'contrast' && f.status === 'incomplete');
  assert.deepEqual(unknown.map((f) => `${f.theme} ${f.selector}: ${f.detail}`), []);
});

test('a violation that only exists in the dark scheme is found only in the dark scheme', () => {
  // This is the reason the sweep loads every page twice. .dark-only is #333333 on #ffffff in the
  // light scheme, which passes, and #333333 on #2a2a2a in the dark one, which is 1.14:1.
  const darkOnly = run.findings.filter((f) => f.check === 'contrast'
    && f.selector.includes('dark-only') && f.status === 'fail');
  assert.equal(darkOnly.length, 1, 'expected exactly one scheme to fail');
  assert.equal(darkOnly[0].theme, 'dark');
  assert.equal(darkOnly[0].measured, 1.14);
  assert.equal(darkOnly[0].background, '#2A2A2A');

  const lightPass = run.findings.find((f) => f.check === 'contrast' && f.theme === 'light'
    && f.selector.includes('dark-only'));
  assert.equal(lightPass.status, 'pass');
  assert.equal(lightPass.background, '#FFFFFF');
});

test('contrast failures name the CSS custom property that caused them', () => {
  const muted = failsOn('violations.html', 'contrast').find((f) => f.selector.includes('muted'));
  assert.ok(muted, 'expected the muted paragraph to fail');
  assert.deepEqual(muted.foregroundVar, ['--muted']);
  assert.equal(muted.foreground, '#999999');
  assert.equal(muted.measured, 2.85);
  assert.equal(muted.threshold, 4.5);
  assert.match(muted.fix, /--muted/);
});

test('every suggested replacement colour actually clears its threshold', () => {
  const withFix = run.findings.filter((f) => f.check === 'contrast' && f.status === 'fail' && f.suggestion);
  assert.ok(withFix.length >= 2, `expected suggestions to be produced, got ${withFix.length}`);
  for (const f of withFix) {
    const measured = contrastRatio(parseColor(f.suggestion.color), parseColor(f.background));
    assert.ok(measured >= f.threshold,
      `${f.selector}: suggested ${f.suggestion.color} on ${f.background} measures ${measured}, `
      + `below the required ${f.threshold}`);
  }
});

test('large text gets the 3:1 threshold and body text gets 4.5:1', () => {
  const byThreshold = new Set(on('clean.html', (f) => f.check === 'contrast').map((f) => f.threshold));
  assert.ok(byThreshold.has(4.5), 'body text must be held to 4.5:1');
  assert.ok(byThreshold.has(3), 'large headings must be held to 3:1');
  const large = on('clean.html', (f) => f.check === 'contrast' && f.threshold === 3);
  for (const f of large) {
    assert.equal(f.largeText, true);
    assert.ok(f.fontSizePx >= 18.6667, `${f.selector} at ${f.fontSizePx}px is not large text`);
  }
});

test('reduced-motion findings come only from the reduce pass', () => {
  const motion = run.findings.filter((f) => f.check === 'reduced-motion');
  assert.ok(motion.length > 0);
  for (const f of motion) assert.equal(f.motion, 'reduce');
});

test('the reduce pass catches CSS animation, autoplay media and ungated script motion', () => {
  const measured = failsOn('violations.html', 'reduced-motion').map((f) => f.measured);
  assert.ok(measured.some((m) => /animation spin still runs/.test(m)),
    `expected the CSS keyframe animation to be caught, got ${JSON.stringify(measured)}`);
  assert.ok(measured.some((m) => /video\[autoplay\]/.test(m)),
    `expected autoplay media to be caught, got ${JSON.stringify(measured)}`);
  assert.ok(measured.some((m) => /requestAnimationFrame callbacks/.test(m)),
    `expected ungated script motion to be caught, got ${JSON.stringify(measured)}`);
});

test('the probe distinguishes script motion that asks from script motion that does not', () => {
  // clean.html runs the same kind of animation loop, gated on matchMedia. If the probe were
  // simply counting frames, this would be a false positive.
  const cleanRaf = failsOn('clean.html', 'reduced-motion');
  assert.deepEqual(cleanRaf.map((f) => f.measured), []);
});

test('the missing focus indicator and the invisible one are reported separately', () => {
  const invisible = failsOn('violations.html', 'focus-visible');
  const tooPale = failsOn('violations.html', 'focus-appearance');
  assert.ok(invisible.length >= 2, 'outline: none with no replacement must fail 2.4.7');
  for (const f of invisible) {
    assert.equal(f.wcag, '2.4.7');
    assert.equal(f.indicator, 'none');
  }
  assert.ok(tooPale.length >= 1, 'a 1.12:1 ring must fail 2.4.11');
  for (const f of tooPale) {
    assert.equal(f.wcag, '2.4.11');
    assert.equal(f.selector, '#weak-focus');
    assert.equal(f.measured, 1.12);
  }
});

test('a positive tabindex is caught as a focus order failure', () => {
  const order = failsOn('violations.html', 'focus-order');
  assert.ok(order.length >= 1);
  assert.match(order[0].measured, /comes earlier in the document/);
});

test('non-text contrast separates "no boundary at all" from "boundary too faint"', () => {
  const hits = failsOn('violations.html', 'non-text-contrast');
  assert.ok(hits.some((f) => f.measured === 'no border and no background'),
    'the ghost button has no visible boundary');
  assert.ok(hits.some((f) => typeof f.measured === 'number' && f.measured < 3),
    `the faint input boundary should be measured, got ${JSON.stringify(hits.map((f) => f.measured))}`);
});

test('heading failures cover the missing h1, the skipped level and the empty heading', () => {
  const measured = failsOn('violations.html', 'heading-order').map((f) => f.measured);
  assert.ok(measured.some((m) => /first heading is h3/.test(m)), JSON.stringify(measured));
  assert.ok(measured.some((m) => /h3 followed by h5/.test(m)), JSON.stringify(measured));
  assert.ok(measured.some((m) => /empty heading/.test(m)), JSON.stringify(measured));
});

test('link text failures cover generic text, an empty name and a duplicated name', () => {
  const hits = failsOn('violations.html', 'link-text');
  assert.ok(hits.some((f) => f.measured === '"click here"'), 'generic link text');
  assert.ok(hits.some((f) => f.measured === 'empty accessible name'), 'image link with no alt');
  assert.ok(hits.some((f) => /pointing at different targets/.test(f.measured)), 'duplicated name');
});

test('landmark failures cover the missing main and the orphaned content', () => {
  const measured = failsOn('violations.html', 'landmarks').map((f) => f.measured);
  assert.ok(measured.includes('no main landmark'), JSON.stringify(measured));
  assert.ok(measured.some((m) => /outside any landmark/.test(m)), JSON.stringify(measured));
});

test('the missing doctype is reported as both a doctype and a quirks mode failure', () => {
  assert.equal(failsOn('violations.html', 'doctype').length > 0, true);
  const quirks = failsOn('violations.html', 'quirks-mode');
  assert.ok(quirks.length > 0);
  assert.match(quirks[0].detail, /Quirks mode/);
});

test('every finding carries a selector and an actionable fix', () => {
  const actionable = run.findings.filter((f) => f.status === 'fail');
  assert.ok(actionable.length > 40, `expected a substantial report, got ${actionable.length}`);
  for (const f of actionable) {
    assert.ok(f.selector && String(f.selector).length, `${f.check} has no selector`);
    assert.ok(f.fix && String(f.fix).length > 10, `${f.check} on ${f.selector} has no usable fix`);
    assert.ok(f.threshold != null, `${f.check} on ${f.selector} states no threshold`);
    assert.ok(['A', 'AA', 'AAA', 'advisory', 'robustness'].includes(f.level),
      `${f.check} has an unexpected level ${f.level}`);
  }
});

test('every selector this audit reports resolves to a real element in the page', () => {
  // A report full of selectors that match nothing cannot be acted on. Element-scoped checks are
  // held to this; document-scoped ones (a missing title, the window object) are not.
  const DOCUMENT_SCOPED = new Set(['document-title', 'html-lang', 'doctype', 'quirks-mode',
    'meta-viewport', 'landmarks', 'reduced-motion']);
  const own = run.findings.filter((f) => !f.check.startsWith('axe:')
    && f.status === 'fail'
    && f.theme === 'light'
    && !DOCUMENT_SCOPED.has(f.check)
    && f.selector !== 'window');
  assert.ok(own.length >= 8, `expected element-scoped findings, got ${own.length}`);
  return withPage(async (page, load) => {
    for (const f of own) {
      // eslint-disable-next-line no-await-in-loop
      await load(f.target);
      // eslint-disable-next-line no-await-in-loop
      const n = await page.evaluate((sel) => {
        try { return document.querySelectorAll(sel).length; } catch { return -1; }
      }, f.selector);
      assert.ok(n > 0, `${f.check} reported selector ${JSON.stringify(f.selector)} on ${f.target}, `
        + `which matches ${n === -1 ? 'is not valid CSS' : `${n} elements`}`);
    }
  });
});

test('a keyboard trap is detected, and a page without one is not accused of having it', () => {
  return (async () => {
    const trapRun = await audit([TRAP], { themes: ['light'] });
    assert.deepEqual(trapRun.errors, []);
    const traps = trapRun.findings.filter((f) => f.check === 'keyboard-trap' && f.status === 'fail');
    assert.equal(traps.length, 1, JSON.stringify(trapRun.findings.map((f) => [f.check, f.status])));
    assert.equal(traps[0].selector, '#trap');
    assert.equal(traps[0].wcag, '2.1.2');
    // Negative control for the same rule.
    assert.deepEqual(on('clean.html', (f) => f.check === 'keyboard-trap'), []);
  })();
});

test('the prioritised report puts a level A failure above an AAA one', () => {
  const levels = report.groups
    .filter((g) => g.status === 'fail' && g.targets.includes('violations.html'))
    .map((g) => g.level);
  const firstA = levels.indexOf('A');
  const firstAAA = levels.indexOf('AAA');
  assert.ok(firstA >= 0 && firstAAA >= 0, `expected both levels present, got ${levels.join(',')}`);
  assert.ok(firstA < firstAAA, 'level A failures must be ranked above AAA ones');
});

// -------------------------------------------------------------------- helpers

let browser;
let page;
let loaded = null;

async function withPage(fn) {
  if (!browser) {
    browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    page = await browser.newPage();
  }
  const load = async (name) => {
    if (loaded === name) return;
    await page.goto(pathToFileURL(path.join(FIXTURES, name)).href);
    loaded = name;
  };
  return fn(page, load);
}

after(async () => {
  if (browser) await browser.close();
});
