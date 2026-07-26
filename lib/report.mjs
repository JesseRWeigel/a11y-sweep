// Turns raw findings into one prioritised report.
//
// The ordering matters more than it looks. An audit that dumps 400 findings in DOM order gets
// closed unread. The ranking here answers "what do I fix first" with three inputs:
//
//   conformance level   a level A failure locks someone out; an AAA one degrades their day
//   axe impact          axe's own critical/serious/moderate/minor judgement, when present
//   spread              a finding that repeats across targets and themes is a systemic cause
//
// Incomplete findings are ranked and printed separately, never folded into the pass count.
// "Could not check" and "checked, found nothing" have to stay distinguishable, otherwise the
// report claims coverage it does not have.

import crypto from 'node:crypto';

const LEVEL_WEIGHT = { A: 100, AA: 70, robustness: 55, AAA: 35, advisory: 12 };
const IMPACT_WEIGHT = { critical: 1.0, serious: 0.85, moderate: 0.6, minor: 0.4 };
const STATUS_WEIGHT = { fail: 1, error: 1.2, incomplete: 0.45, warn: 0.3, pass: 0 };

export function fingerprint(f) {
  const key = [f.check, f.wcag || '', f.selector || '', f.target || '', f.theme || '', f.motion || ''].join('|');
  return crypto.createHash('sha1').update(key).digest('hex').slice(0, 12);
}

/** Findings that describe the same defect in the same place, across themes and targets. */
function groupKey(f) {
  return [f.check, f.wcag || '', f.selector || ''].join('|');
}

export function score(group) {
  const f = group.findings[0];
  const level = LEVEL_WEIGHT[f.level] ?? LEVEL_WEIGHT.advisory;
  const impact = IMPACT_WEIGHT[f.impact] ?? 0.75;
  const status = STATUS_WEIGHT[f.status] ?? 0.5;
  const spread = 1 + Math.log2(group.findings.length);
  return Math.round(level * impact * status * spread * 100) / 100;
}

export function summarize(findings) {
  const s = { fail: 0, warn: 0, incomplete: 0, pass: 0, error: 0 };
  for (const f of findings) s[f.status] = (s[f.status] || 0) + 1;
  return s;
}

/**
 * Build the report model. Groups equivalent findings, scores each group, sorts descending.
 * Pass findings are counted but not listed: a report of what already works is noise.
 */
export function buildReport(run) {
  const actionable = run.findings.filter((f) => f.status !== 'pass');
  const groups = new Map();
  for (const f of actionable) {
    const k = groupKey(f);
    if (!groups.has(k)) {
      groups.set(k, {
        key: k, check: f.check, wcag: f.wcag, level: f.level, status: f.status,
        selector: f.selector, findings: [],
      });
    }
    const g = groups.get(k);
    g.findings.push(f);
    // A group's severity is the worst status in it.
    if ((STATUS_WEIGHT[f.status] ?? 0) > (STATUS_WEIGHT[g.status] ?? 0)) g.status = f.status;
  }
  const ranked = [...groups.values()].map((g) => ({
    ...g,
    id: fingerprint(g.findings[0]),
    score: score(g),
    contexts: [...new Set(g.findings.map((f) => `${f.target} / ${f.theme} / ${f.motion}`))],
    targets: [...new Set(g.findings.map((f) => f.target))],
    themes: [...new Set(g.findings.map((f) => f.theme))],
  })).sort((a, b) => b.score - a.score
    || String(a.check).localeCompare(String(b.check))
    || String(a.selector).localeCompare(String(b.selector)));

  return {
    generatedAt: run.generatedAt,
    level: run.level,
    themes: run.themes,
    targets: run.targets,
    summary: summarize(run.findings),
    errorCount: (run.errors || []).length,
    pageErrorCount: (run.pageErrors || []).length,
    errors: run.errors || [],
    pageErrors: run.pageErrors || [],
    groups: ranked,
  };
}

const BADGE = { fail: 'FAIL', error: 'ERROR', incomplete: 'INCOMPLETE', warn: 'WARN' };

function md(s) {
  return String(s == null ? '' : s).replace(/\|/g, '\\|').replace(/\n+/g, ' ');
}

export function toMarkdown(report) {
  const L = [];
  L.push('# Accessibility sweep');
  L.push('');
  L.push(`Generated ${report.generatedAt} at conformance level ${report.level}, themes: ${report.themes.join(', ')}.`);
  L.push('');
  L.push('| targets | fail | warn | incomplete | pass | runner errors |');
  L.push('|---|---|---|---|---|---|');
  L.push(`| ${report.targets.length} | ${report.summary.fail || 0} | ${report.summary.warn || 0} `
    + `| ${report.summary.incomplete || 0} | ${report.summary.pass || 0} | ${report.errorCount} |`);
  L.push('');
  L.push('Targets audited:');
  L.push('');
  for (const t of report.targets) L.push(`- \`${t.name}\` (${t.url})`);
  L.push('');

  if (report.errorCount) {
    L.push('## Runner errors');
    L.push('');
    L.push('These passes did not complete, so their rules were not checked anywhere in this run.');
    L.push('');
    for (const e of report.errors) {
      L.push(`- \`${e.target}\` / ${e.theme} / ${e.motion} / ${e.phase}: ${md(e.message.split('\n')[0])}`);
    }
    L.push('');
  }

  if (report.pageErrorCount) {
    L.push('## Uncaught page errors');
    L.push('');
    L.push('The page itself threw while loading. Anything below this line was measured on a '
      + 'partially initialised page.');
    L.push('');
    for (const e of report.pageErrors) L.push(`- \`${e.target}\` / ${e.theme}: ${md(e.message)}`);
    L.push('');
  }

  const actionable = report.groups.filter((g) => g.status === 'fail' || g.status === 'error');
  const advisory = report.groups.filter((g) => g.status === 'warn');
  const unknown = report.groups.filter((g) => g.status === 'incomplete');

  L.push(`## Violations, highest priority first (${actionable.length})`);
  L.push('');
  if (!actionable.length) L.push('None.');
  for (const g of actionable) L.push(...groupBlock(g));
  L.push('');

  L.push(`## Could not determine (${unknown.length})`);
  L.push('');
  L.push('Each of these is an unchecked rule, not a pass. They need a human look.');
  L.push('');
  if (!unknown.length) L.push('None.');
  for (const g of unknown) L.push(...groupBlock(g));
  L.push('');

  L.push(`## Advisory (${advisory.length})`);
  L.push('');
  if (!advisory.length) L.push('None.');
  for (const g of advisory) L.push(...groupBlock(g));
  L.push('');
  return L.join('\n');
}

function groupBlock(g) {
  const f = g.findings[0];
  const L = [];
  const wcag = g.wcag ? `WCAG ${g.wcag} (${g.level})` : g.level;
  L.push(`### ${BADGE[g.status] || g.status} · ${g.check} · ${wcag} · score ${g.score}`);
  L.push('');
  L.push(`- **id** \`${g.id}\``);
  L.push(`- **selector** \`${g.selector}\``);
  if (f.text) L.push(`- **content** ${md(f.text)}`);
  L.push(`- **measured** ${md(f.measured)}`);
  L.push(`- **required** ${md(f.threshold)}`);
  L.push(`- **seen in** ${g.contexts.map((c) => `\`${c}\``).join(', ')}`);
  if (f.foreground || f.background) {
    L.push(`- **colours** foreground ${f.foreground || '?'} on background ${f.background || '?'}`
      + (f.foregroundVar ? ` (foreground from ${f.foregroundVar.join(', ')})` : ''));
  }
  if (f.detail) L.push(`- **why** ${md(f.detail)}`);
  if (f.fix) L.push(`- **fix** ${md(f.fix)}`);
  if (f.helpUrl) L.push(`- **reference** ${f.helpUrl}`);
  L.push('');
  return L;
}

export function toConsole(report) {
  const L = [];
  const s = report.summary;
  L.push(`a11y-sweep: ${report.targets.length} target(s), level ${report.level}, `
    + `themes ${report.themes.join('/')}`);
  for (const t of report.targets) L.push(`  target ${t.name}  ${t.url}`);
  L.push(`  fail ${s.fail || 0}  warn ${s.warn || 0}  incomplete ${s.incomplete || 0}  `
    + `pass ${s.pass || 0}  runner-errors ${report.errorCount}`);
  const top = report.groups.filter((g) => g.status === 'fail' || g.status === 'error').slice(0, 15);
  for (const g of top) {
    L.push(`  [${g.score.toFixed(0)}] ${g.check} ${g.wcag ? g.wcag + ' ' : ''}${g.selector}`);
    L.push(`        ${String(g.findings[0].fix || '').slice(0, 150)}`);
  }
  if (report.errorCount) {
    L.push('  RUNNER ERRORS (rules below were not checked):');
    for (const e of report.errors) L.push(`    ${e.target}/${e.theme}/${e.phase}: ${e.message.split('\n')[0]}`);
  }
  return L.join('\n');
}
