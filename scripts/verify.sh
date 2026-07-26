#!/usr/bin/env bash
# Verify a11y-sweep. Exits 0 only when everything below actually ran and actually passed.
#
# Design rule taken from the fleet's operating notes: a skipped section is "could not verify",
# never "verified". Every precondition below exits nonzero rather than warning and continuing,
# because a suite that quietly skips the browser tests would pass on a syntax error in the
# module that does all the work. That is not hypothetical: lib/color.mjs shipped with a
# SyntaxError, and only loading it in a browser surfaced it.

set -euo pipefail

cd "$(dirname "$0")/.."
ROOT="$PWD"

step() { printf '\n== %s\n' "$1"; }
die() { printf 'VERIFY FAILED: %s\n' "$1" >&2; exit 1; }

step "environment"
command -v node >/dev/null 2>&1 || die "node is not on PATH"
node --version
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 18 ] || die "node 18 or newer is required, found $(node --version)"

step "dependencies"
[ -d node_modules/axe-core ] || die "axe-core is not installed; run npm ci"
[ -d node_modules/playwright-core ] || die "playwright-core is not installed; run npm ci"
node -e 'console.log("axe-core", require("axe-core/package.json").version)'
node -e 'console.log("playwright-core", require("playwright-core/package.json").version)'

step "browser"
# playwright-core does not download browsers. If the revision this version expects is missing,
# stop here with the install command rather than skipping every browser-backed test.
BROWSER="$(node -e 'const{chromium}=require("playwright-core");process.stdout.write(chromium.executablePath())')"
printf 'chromium: %s\n' "$BROWSER"
[ -x "$BROWSER" ] || die "chromium is missing at $BROWSER; run: npx playwright install chromium"
"$BROWSER" --version

step "no committed secrets"
# Cheap independent check: nothing that looks like a credential file may be tracked, and no
# fixture may carry a complete key-shaped string.
if git -C "$ROOT" rev-parse --git-dir >/dev/null 2>&1; then
  if git -C "$ROOT" ls-files | grep -Ei '(^|/)\.env($|\.)|\.pem$|\.key$|credential|secret' ; then
    die "a credential-shaped file is tracked by git"
  fi
  if git -C "$ROOT" grep -nIE '(sk-[A-Za-z0-9]{20,}|ghp_[A-Za-z0-9]{30,}|AKIA[0-9A-Z]{16})' -- . ; then
    die "a key-shaped string is present in tracked files"
  fi
  echo "clean"
else
  die "not a git repository, so the secret check cannot run"
fi

step "unit and integration tests"
# --test-force-exit because a leaked browser handle should not turn a failure into a hang.
node --test --test-reporter=spec --test-force-exit test/*.test.mjs

step "end to end: the clean fixture must exit 0"
node bin/a11y-sweep.mjs fixtures/clean.html
echo "exit 0 as required"

step "end to end: the violations fixture must exit 1"
set +e
node bin/a11y-sweep.mjs fixtures/violations.html --quiet --json /tmp/a11y-sweep-verify.json
E2E_CODE=$?
set -e
[ "$E2E_CODE" -eq 1 ] || die "the violations fixture exited $E2E_CODE, expected 1"
echo "exit 1 as required"

step "end to end: the report must name enough distinct rules to be real"
# A rule engine stubbed to return nothing, or one collapsed to a single rule, fails here even if
# every unit test were somehow satisfied.
node -e '
const fs = require("fs");
const r = JSON.parse(fs.readFileSync("/tmp/a11y-sweep-verify.json", "utf8"));
const fails = r.groups.filter(g => g.status === "fail");
const rules = new Set(fails.map(g => g.check));
const own = [...rules].filter(c => !c.startsWith("axe:"));
const axe = [...rules].filter(c => c.startsWith("axe:"));
const problems = [];
if (r.errorCount) problems.push(`${r.errorCount} runner error(s)`);
if (own.length < 12) problems.push(`only ${own.length} of this project’s own rules fired: ${own.join(", ")}`);
if (axe.length < 10) problems.push(`only ${axe.length} axe rules fired: ${axe.join(", ")}`);
if (fails.length < 25) problems.push(`only ${fails.length} violation groups found`);
for (const g of fails) {
  if (!g.selector) problems.push(`${g.check} reported no selector`);
  if (!g.findings[0].fix) problems.push(`${g.check} reported no fix`);
}
if (problems.length) { console.error("VERIFY FAILED: " + problems.join("; ")); process.exit(1); }
console.log(`${fails.length} violation groups, ${own.length} own rules, ${axe.length} axe rules`);
'
rm -f /tmp/a11y-sweep-verify.json

step "end to end: a target that cannot be loaded must exit 2, not 0"
set +e
node bin/a11y-sweep.mjs http://127.0.0.1:1/ --themes light --quiet >/dev/null 2>&1
UNREACH_CODE=$?
set -e
[ "$UNREACH_CODE" -eq 2 ] || die "an unreachable target exited $UNREACH_CODE, expected 2"
echo "exit 2 as required"

printf '\nALL CHECKS PASSED\n'
