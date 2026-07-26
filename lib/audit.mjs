// The audit driver. Opens a real Chromium, loads each target under each theme and each motion
// preference, and collects findings from three sources:
//
//   1. axe-core, run in page, for the large catalogue of rules it already covers well
//   2. lib/page-checks.js, for contrast maths axe reports as "incomplete" and for the
//      structural checks this audit wants stated with a concrete fix
//   3. lib/focus.mjs, for keyboard behaviour, which needs real Tab presses from outside the page
//
// Every finding carries the target, theme and motion preference it came from, because "fails in
// dark mode only" is the common case on a themed site and a report that flattens the two loses it.

import { pathToFileURL } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

import { chromium } from 'playwright-core';

import { buildInjectSource, buildProbeSource } from './inject.mjs';
import { focusWalk } from './focus.mjs';

const require = createRequire(import.meta.url);
const AXE_PATH = require.resolve('axe-core/axe.min.js');

export const DEFAULT_THEMES = ['light', 'dark'];

/** Turn a CLI argument into { name, url }. Local paths become file:// URLs. */
export function normalizeTarget(spec) {
  if (typeof spec === 'object' && spec) {
    return { name: spec.name || spec.url, url: spec.url };
  }
  const s = String(spec);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    let name = s;
    try {
      const u = new URL(s);
      name = u.protocol === 'file:' ? path.basename(u.pathname) : u.host + (u.pathname === '/' ? '' : u.pathname);
    } catch { /* keep the raw string as the name */ }
    return { name, url: s };
  }
  const abs = path.resolve(s);
  if (!fs.existsSync(abs)) {
    throw new Error(`target is neither a URL nor an existing file: ${s}`);
  }
  return { name: path.basename(abs), url: pathToFileURL(abs).href };
}

function axeLevel(tags) {
  if (tags.includes('wcag2aaa') || tags.includes('wcag21aaa') || tags.includes('wcag22aaa')) return 'AAA';
  if (tags.some((t) => /^wcag\d*aa$/.test(t))) return 'AA';
  if (tags.some((t) => /^wcag\d*a$/.test(t))) return 'A';
  if (tags.includes('best-practice')) return 'advisory';
  return 'advisory';
}

function axeCriterion(tags) {
  for (const t of tags) {
    const m = /^wcag(\d)(\d)(\d+)$/.exec(t);
    if (m) return `${m[1]}.${m[2]}.${m[3]}`;
  }
  return null;
}

function axeFindings(results, context) {
  const out = [];
  const emit = (rule, node, status) => {
    out.push({
      ...context,
      check: `axe:${rule.id}`,
      status,
      wcag: axeCriterion(rule.tags || []),
      level: axeLevel(rule.tags || []),
      impact: node.impact || rule.impact || null,
      selector: Array.isArray(node.target) ? node.target.flat().join(', ') : String(node.target),
      measured: (node.failureSummary || rule.help || '').split('\n')[0] || rule.help,
      threshold: rule.help,
      text: (node.html || '').replace(/\s+/g, ' ').slice(0, 120),
      detail: rule.description,
      fix: node.failureSummary
        ? node.failureSummary.replace(/\s*\n\s*/g, ' ')
        : `${rule.help}. See ${rule.helpUrl}`,
      helpUrl: rule.helpUrl,
    });
  };
  for (const rule of results.violations || []) {
    for (const node of rule.nodes || []) emit(rule, node, 'fail');
  }
  for (const rule of results.incomplete || []) {
    for (const node of rule.nodes || []) emit(rule, node, 'incomplete');
  }
  return out;
}

async function preparePage(context, url, injectSrc, probeSrc, timeoutMs) {
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e && e.message ? e.message : e)));
  await page.addInitScript({ content: probeSrc });
  const resp = await page.goto(url, { waitUntil: 'load', timeout: timeoutMs });
  if (resp && !resp.ok() && !url.startsWith('file:')) {
    throw new Error(`${url} responded ${resp.status()} ${resp.statusText()}`);
  }
  await page.addScriptTag({ content: injectSrc });
  const ready = await page.evaluate(() => typeof window.__a11ySweep === 'object' && !!window.__a11ySweep.contrast);
  if (!ready) throw new Error(`checks bundle did not install on ${url}`);
  return { page, pageErrors };
}

/**
 * Audit one target. Returns { target, findings, errors, pageErrors, contexts }.
 * A thrown error inside any pass is caught and turned into a status 'error' finding, so one bad
 * target cannot silently shrink the report: the caller treats errors as a nonzero exit.
 */
export async function auditTarget(browser, target, opts = {}) {
  const {
    themes = DEFAULT_THEMES,
    level = 'AA',
    viewport = { width: 1280, height: 900 },
    timeoutMs = 30000,
    motionSettleMs = 700,
  } = opts;

  const injectSrc = await buildInjectSource();
  const probeSrc = await buildProbeSource();
  const axeSrc = fs.readFileSync(AXE_PATH, 'utf8');

  const findings = [];
  const errors = [];
  const pageErrors = [];
  const contextsRun = [];

  for (const theme of themes) {
    // Pass 1: no motion preference. Structure, contrast, links, landmarks, axe, keyboard focus.
    const ctxKey = { target: target.name, url: target.url, theme, motion: 'no-preference' };
    contextsRun.push(ctxKey);
    let ctx;
    try {
      ctx = await browser.newContext({ colorScheme: theme, reducedMotion: 'no-preference', viewport });
      const { page, pageErrors: pe } = await preparePage(ctx, target.url, injectSrc, probeSrc, timeoutMs);
      pageErrors.push(...pe.map((m) => ({ ...ctxKey, message: m })));

      await page.addScriptTag({ content: axeSrc });
      const axeResults = await page.evaluate(async (lvl) => window.axe.run(document, {
        resultTypes: ['violations', 'incomplete'],
        runOnly: {
          type: 'tag',
          values: lvl === 'AAA'
            ? ['wcag2a', 'wcag2aa', 'wcag2aaa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice']
            : ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
        },
      }), level);
      findings.push(...axeFindings(axeResults, ctxKey));

      const own = await page.evaluate((lvl) => {
        const s = window.__a11ySweep;
        return [].concat(
          s.documentStructure(),
          s.contrast({ level: lvl }),
          s.nonTextContrast(),
          s.headingOrder(),
          s.landmarks(),
          s.linkText()
        );
      }, level);
      findings.push(...own.map((f) => ({ ...ctxKey, ...f })));

      const focus = await focusWalk(page, ctxKey);
      findings.push(...focus.findings);

      await page.close();
    } catch (e) {
      errors.push({ ...ctxKey, phase: 'main', message: String(e && e.stack ? e.stack : e) });
    } finally {
      if (ctx) await ctx.close().catch(() => {});
    }

    // Pass 2: prefers-reduced-motion: reduce. A separate context because emulation is fixed at
    // context creation and the page must be loaded with the preference already in effect.
    const reduceKey = { target: target.name, url: target.url, theme, motion: 'reduce' };
    contextsRun.push(reduceKey);
    let rctx;
    try {
      rctx = await browser.newContext({ colorScheme: theme, reducedMotion: 'reduce', viewport });
      const { page, pageErrors: pe } = await preparePage(rctx, target.url, injectSrc, probeSrc, timeoutMs);
      pageErrors.push(...pe.map((m) => ({ ...reduceKey, message: m })));
      // Give a script-driven animation loop time to accumulate frames before counting them.
      await page.waitForTimeout(motionSettleMs);
      const motion = await page.evaluate(() => window.__a11ySweep.reducedMotion());
      findings.push(...motion.map((f) => ({ ...reduceKey, ...f })));
      await page.close();
    } catch (e) {
      errors.push({ ...reduceKey, phase: 'reduced-motion', message: String(e && e.stack ? e.stack : e) });
    } finally {
      if (rctx) await rctx.close().catch(() => {});
    }
  }

  return { target, findings, errors, pageErrors, contexts: contextsRun };
}

/** Audit every target with one browser. */
export async function audit(targets, opts = {}) {
  const normalized = targets.map(normalizeTarget);
  const browser = await chromium.launch({
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const results = [];
  try {
    for (const t of normalized) {
      // eslint-disable-next-line no-await-in-loop
      results.push(await auditTarget(browser, t, opts));
    }
  } finally {
    await browser.close();
  }
  const findings = results.flatMap((r) => r.findings);
  const errors = results.flatMap((r) => r.errors);
  const pageErrors = results.flatMap((r) => r.pageErrors);
  return {
    generatedAt: new Date().toISOString(),
    level: opts.level || 'AA',
    themes: opts.themes || DEFAULT_THEMES,
    targets: normalized,
    findings,
    errors,
    pageErrors,
  };
}
