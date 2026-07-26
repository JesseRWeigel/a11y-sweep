#!/usr/bin/env node
// CLI entry point. Exit codes are the contract:
//
//   0  ran to completion, nothing failed the configured gate
//   1  violations that fail the gate
//   2  the run itself could not complete (a target unreachable, the bundle failing to install)
//   3  bad usage
//
// Code 2 is separate on purpose. A run that could not load a target has not verified anything, and
// a CI job that treats that as green is worse than no CI job.

import fs from 'node:fs';
import path from 'node:path';

import { audit, DEFAULT_THEMES } from '../lib/audit.mjs';
import { buildReport, toMarkdown, toConsole } from '../lib/report.mjs';
import { readBaseline, writeBaseline, diffBaseline } from '../lib/baseline.mjs';

const USAGE = `a11y-sweep - scripted axe-core plus contrast, focus and reduced-motion audit

usage:
  a11y-sweep [options] <target...>

A target is an http(s) URL or a path to a local HTML file. With no targets, the two
fixtures in fixtures/ are audited, which is also what the test suite does.

options:
  --targets <file>      JSON file: {"targets":[{"name":"...","url":"..."}]}
  --level AA|AAA        conformance level for text contrast (default AA)
  --themes light,dark   colour schemes to emulate (default light,dark)
  --json <file>         write the full report as JSON
  --markdown <file>     write the prioritised report as markdown
  --baseline <file>     compare against a baseline; only new violations fail
  --update-baseline     rewrite the baseline file from this run and exit 0
  --fail-on <what>      fail|incomplete|none  (default fail)
  --quiet               summary only
  -h, --help
`;

function parseArgs(argv) {
  const o = {
    targets: [], level: 'AA', themes: DEFAULT_THEMES, json: null, markdown: null,
    baseline: null, updateBaseline: false, failOn: 'fail', quiet: false, help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error(`${a} needs a value`);
      return argv[i];
    };
    if (a === '-h' || a === '--help') o.help = true;
    else if (a === '--targets') o.targetsFile = next();
    else if (a === '--level') o.level = next().toUpperCase();
    else if (a === '--themes') o.themes = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (a === '--json') o.json = next();
    else if (a === '--markdown') o.markdown = next();
    else if (a === '--baseline') o.baseline = next();
    else if (a === '--update-baseline') o.updateBaseline = true;
    else if (a === '--fail-on') o.failOn = next();
    else if (a === '--quiet') o.quiet = true;
    else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else o.targets.push(a);
  }
  if (!['AA', 'AAA'].includes(o.level)) throw new Error(`--level must be AA or AAA, got ${o.level}`);
  if (!['fail', 'incomplete', 'none'].includes(o.failOn)) {
    throw new Error(`--fail-on must be fail, incomplete or none, got ${o.failOn}`);
  }
  for (const t of o.themes) {
    if (!['light', 'dark'].includes(t)) throw new Error(`--themes accepts light and dark, got ${t}`);
  }
  return o;
}

function defaultTargets() {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'fixtures');
  return ['violations.html', 'clean.html']
    .map((f) => path.join(dir, f))
    .filter((f) => fs.existsSync(f));
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`${e.message}\n\n${USAGE}`);
    return 3;
  }
  if (opts.help) {
    process.stdout.write(USAGE);
    return 0;
  }

  let targets = opts.targets;
  if (opts.targetsFile) {
    const cfg = JSON.parse(fs.readFileSync(opts.targetsFile, 'utf8'));
    if (!Array.isArray(cfg.targets) || !cfg.targets.length) {
      process.stderr.write(`${opts.targetsFile} has no targets array\n`);
      return 3;
    }
    targets = targets.concat(cfg.targets);
  }
  if (!targets.length) targets = defaultTargets();
  if (!targets.length) {
    process.stderr.write('no targets given and no fixtures found\n');
    return 3;
  }

  const run = await audit(targets, { level: opts.level, themes: opts.themes });
  const report = buildReport(run);

  if (opts.json) fs.writeFileSync(opts.json, `${JSON.stringify(report, null, 2)}\n`);
  if (opts.markdown) fs.writeFileSync(opts.markdown, toMarkdown(report));
  if (!opts.quiet) process.stdout.write(`${toConsole(report)}\n`);

  if (opts.updateBaseline) {
    if (!opts.baseline) {
      process.stderr.write('--update-baseline needs --baseline <file>\n');
      return 3;
    }
    writeBaseline(opts.baseline, report);
    process.stdout.write(`baseline written to ${opts.baseline}\n`);
    return 0;
  }

  // A run that could not complete a pass has not checked those rules anywhere.
  if (report.errorCount) return 2;

  const failCount = report.summary.fail || 0;
  const incompleteCount = report.summary.incomplete || 0;

  if (opts.baseline) {
    const base = readBaseline(opts.baseline);
    if (!base) {
      process.stderr.write(`baseline ${opts.baseline} does not exist; create it with `
        + '--baseline <file> --update-baseline\n');
      return 3;
    }
    const d = diffBaseline(base, report);
    process.stdout.write(`baseline: ${d.added.length} new, ${d.removed.length} fixed, `
      + `${d.unchanged.length} carried over\n`);
    const line = (tag, e) => `  ${tag} ${e.check} ${e.wcag || ''} ${e.selector} `
      + `[${e.target} / ${e.theme} / ${e.motion}]\n`;
    for (const e of d.added) process.stdout.write(line('NEW  ', e));
    for (const e of d.removed) process.stdout.write(line('FIXED', e));
    if (opts.failOn === 'none') return 0;
    return d.added.length ? 1 : 0;
  }

  if (opts.failOn === 'none') return 0;
  if (opts.failOn === 'incomplete') return failCount || incompleteCount ? 1 : 0;
  return failCount ? 1 : 0;
}

main().then((code) => process.exit(code), (e) => {
  process.stderr.write(`${e && e.stack ? e.stack : e}\n`);
  process.exit(2);
});
