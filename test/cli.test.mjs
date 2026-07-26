// CLI tests. The exit code is the contract with CI, so each documented code gets exercised.
//
// The code that matters most is 2. A run that could not load a target has verified nothing, and a
// build that treats that as green is worse than having no check at all.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'bin', 'a11y-sweep.mjs');
const FIXTURES = path.join(ROOT, 'fixtures');

function sweep(args) {
  return new Promise((resolve) => {
    execFile(process.execPath, [CLI, ...args], { cwd: ROOT, timeout: 120000 },
      (err, stdout, stderr) => resolve({
        code: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        stdout, stderr,
      }));
  });
}

/** Serve one fixture file over loopback HTTP. Returns { url, close }. */
async function serve(file, { status = 200 } = {}) {
  const body = fs.readFileSync(path.join(FIXTURES, file));
  const server = http.createServer((req, res) => {
    res.writeHead(status, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address();
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () => new Promise((r) => server.close(r)),
  };
}

/** A port nothing is listening on, obtained by binding and immediately releasing it. */
async function deadPort() {
  const s = http.createServer();
  await new Promise((r) => s.listen(0, '127.0.0.1', r));
  const { port } = s.address();
  await new Promise((r) => s.close(r));
  return port;
}

test('--help exits 0 and documents the exit codes', async () => {
  const r = await sweep(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /usage:/);
  assert.match(r.stdout, /--baseline/);
});

test('a clean page exits 0', async () => {
  const r = await sweep([path.join(FIXTURES, 'clean.html')]);
  assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout, /fail 0/);
});

test('a page with violations exits 1 and names them', async () => {
  const r = await sweep([path.join(FIXTURES, 'violations.html')]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /heading-order/);
  assert.match(r.stdout, /fail \d\d+/, 'the summary must report a nonzero failure count');
});

test('--fail-on none reports the same violations but exits 0', async () => {
  const r = await sweep([path.join(FIXTURES, 'violations.html'), '--fail-on', 'none']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /heading-order/);
  assert.match(r.stdout, /fail \d\d+/, 'violations are still reported, only the gate changes');
});

test('an unknown option exits 3 without launching a browser', async () => {
  const r = await sweep(['--nonsense']);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /unknown option --nonsense/);
});

test('an invalid level exits 3', async () => {
  const r = await sweep(['--level', 'AAAA', path.join(FIXTURES, 'clean.html')]);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /--level must be AA or AAA/);
});

test('a target that does not exist exits 2 rather than reporting a clean page', async () => {
  const r = await sweep([path.join(FIXTURES, 'no-such-file.html')]);
  assert.equal(r.code, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stderr, /neither a URL nor an existing file/);
});

test('an unreachable URL exits 2 rather than reporting a clean page', async () => {
  const port = await deadPort();
  const r = await sweep([`http://127.0.0.1:${port}/`]);
  assert.equal(r.code, 2, `${r.stdout}\n${r.stderr}`);
  assert.match(r.stdout + r.stderr, /RUNNER ERRORS|ECONNREFUSED|net::ERR_CONNECTION_REFUSED/);
});

test('an HTTP error response exits 2 rather than auditing the error page', async () => {
  const s = await serve('clean.html', { status: 500 });
  try {
    const r = await sweep([s.url]);
    assert.equal(r.code, 2, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /responded 500/);
  } finally {
    await s.close();
  }
});

test('the audit works over HTTP, not only on local files', async () => {
  // The brief is about deployed sites, so the URL path has to be exercised for real.
  const clean = await serve('clean.html');
  try {
    const r = await sweep([clean.url]);
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /127\.0\.0\.1/);
    assert.match(r.stdout, /fail 0/);
  } finally {
    await clean.close();
  }
});

test('violations are found over HTTP too', async () => {
  const bad = await serve('violations.html');
  try {
    const r = await sweep([bad.url]);
    assert.equal(r.code, 1);
    assert.match(r.stdout, /html-lang|contrast/);
  } finally {
    await bad.close();
  }
});

test('--markdown and --json write usable files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-cli-'));
  try {
    const md = path.join(dir, 'report.md');
    const js = path.join(dir, 'report.json');
    const r = await sweep([path.join(FIXTURES, 'violations.html'), '--markdown', md,
      '--json', js, '--quiet']);
    assert.equal(r.code, 1);
    assert.equal(r.stdout, '', '--quiet must not print the summary');
    const text = fs.readFileSync(md, 'utf8');
    assert.match(text, /# Accessibility sweep/);
    assert.match(text, /## Violations, highest priority first/);
    assert.match(text, /\*\*selector\*\*/);
    assert.match(text, /\*\*fix\*\*/);
    const parsed = JSON.parse(fs.readFileSync(js, 'utf8'));
    assert.ok(parsed.groups.length > 10);
    assert.ok(parsed.summary.fail > 10);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the baseline workflow lets a known-bad page pass and a regression fail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-base-'));
  const base = path.join(dir, 'baseline.json');
  const bad = path.join(FIXTURES, 'violations.html');
  try {
    let r = await sweep([bad, '--baseline', base, '--update-baseline', '--quiet']);
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    const recorded = JSON.parse(fs.readFileSync(base, 'utf8'));
    assert.ok(recorded.count > 20, `expected a substantial baseline, got ${recorded.count}`);

    // Same page, same violations: the build passes.
    r = await sweep([bad, '--baseline', base, '--quiet']);
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /0 new, 0 fixed/);

    // Drop an entry to simulate a violation that was not there before. The build must fail.
    const trimmed = { ...recorded, entries: recorded.entries.slice(1) };
    trimmed.count = trimmed.entries.length;
    fs.writeFileSync(base, JSON.stringify(trimmed, null, 2));
    r = await sweep([bad, '--baseline', base, '--quiet']);
    assert.equal(r.code, 1, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /1 new, 0 fixed/);
    assert.match(r.stdout, /^ {2}NEW/m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--baseline without an existing file exits 3 instead of inventing an empty one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-base-'));
  try {
    const r = await sweep([path.join(FIXTURES, 'clean.html'), '--baseline',
      path.join(dir, 'missing.json'), '--quiet']);
    assert.equal(r.code, 3);
    assert.match(r.stderr, /does not exist/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a targets file is read and audited', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'a11y-sweep-tgt-'));
  const s = await serve('clean.html');
  try {
    const cfg = path.join(dir, 'targets.json');
    fs.writeFileSync(cfg, JSON.stringify({ targets: [{ name: 'served-clean', url: s.url }] }));
    const r = await sweep(['--targets', cfg, '--themes', 'light']);
    assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
    assert.match(r.stdout, /1 target/);
  } finally {
    await s.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--themes light halves the work and still finds the light-scheme violations', async () => {
  const r = await sweep([path.join(FIXTURES, 'violations.html'), '--themes', 'light']);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /themes light/);
});

test('--level AAA raises the text contrast threshold', async () => {
  // clean.html is built for AA. Under AAA its muted body text needs 7:1, which it does not have,
  // so the same page must fail. A level flag that changed nothing would pass here.
  const aa = await sweep([path.join(FIXTURES, 'clean.html'), '--themes', 'light']);
  assert.equal(aa.code, 0, `${aa.stdout}\n${aa.stderr}`);
  const aaa = await sweep([path.join(FIXTURES, 'clean.html'), '--themes', 'light', '--level', 'AAA']);
  assert.equal(aaa.code, 1, `AAA should be stricter than AA:\n${aaa.stdout}\n${aaa.stderr}`);
  assert.match(aaa.stdout, /contrast/);
});
