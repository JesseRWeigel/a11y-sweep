# a11y-sweep

Live page: <https://jesserweigel.github.io/a11y-sweep/>, built from `docs/`. It runs this project's
contrast maths in your browser, so you can check a suggested fix yourself instead of taking the
report's word for it. That page is audited by this repository's own auditor, and the result is
under [Auditing its own page](#auditing-its-own-page).

An accessibility audit you can point at any set of URLs or local HTML files. It runs axe-core in a
real Chromium, adds its own WCAG colour contrast, keyboard focus and reduced-motion checks, loads
every page twice (light scheme and dark scheme), and prints one prioritised report where each
finding carries a CSS selector, the measured value, the threshold it missed, and a concrete fix.

Catalog task: `HLTH-046`. Part of [722 things to build](https://github.com/JesseRWeigel/722-things-to-build).

## What the brief asked for, and what this actually does

The catalog brief reads:

> A scripted axe-core plus contrast and reduced-motion audit across every deployed Jesse project,
> output as one prioritized report with the specific selector and fix for each violation. Wire it
> into CI so regressions fail the build. Done when the first run's critical violations are all
> fixed.

Two corrections, so the README does not claim more than the code does.

1. **There is no built-in list of deployed sites.** Targets are supplied on the command line or in
   a `targets.json` you create from `targets.example.json`, and that file is gitignored so a list
   of staging URLs never lands in a public repo. The HTTP path is exercised for real by the test
   suite, which serves a fixture over loopback and audits it. What ships in the repo is the tool
   plus three fixture pages, and the fixtures are what the verify command runs against. A run with
   no arguments targets two of them, `violations.html` and `clean.html`; `trap.html` is used by the
   keyboard-trap tests.
2. **"The first run's critical violations are all fixed" is not satisfied here.** That clause is
   about other repositories. This project delivers the audit, the CI wiring and the baseline
   mechanism. Running it against a specific site and fixing what it finds is separate work on that
   site.

Everything else in the brief is implemented: axe-core, contrast, reduced motion, one prioritised
report, selector and fix per violation, and a CI workflow that fails the build on new violations.

## What this adds on top of axe-core

axe-core is genuinely good and is used here for the rule catalogue it already covers. Three things
it does not do are the reason this project exists.

**Contrast that axe reports as "incomplete".** axe declines to judge a pair when the background is
a gradient, an image, a translucent stack, or otherwise not a single flat colour. `lib/color.mjs`
implements the WCAG relative-luminance and contrast-ratio definitions from the specification and
walks the ancestor chain compositing translucent background layers in float precision, so it
returns a number in cases axe skips. Where no flat backdrop exists it reports `incomplete` with the
reason, rather than guessing a background, because a guessed background silently converts an
unknown into a pass.

It also does something axe cannot: because the same source text is injected into the page, a
contrast failure can name the CSS custom property responsible.

```
### FAIL · contrast · WCAG 1.4.3 (AA) · score 52.5

- **selector** `body > p.muted:nth-of-type(1)`
- **content** Muted body text at 2.85:1 against the page background.
- **measured** 2.85
- **required** 4.5
- **colours** foreground #999999 on background #FFFFFF (foreground from --muted)
- **fix** Change --muted from #999999 to #767676 (4.54:1 against #FFFFFF).
```

That fix names one line of a design token file instead of one paragraph on one page.

**Keyboard focus, driven from outside the page.** Static analysis cannot tell whether a focus
indicator appears, because the answer depends on `:focus-visible` matching, on the UA stylesheet,
and on what the element looked like before. `lib/focus.mjs` snapshots every focusable element
unfocused, then presses Tab through the document for real and re-snapshots whatever has focus,
comparing ten computed properties. It reports the missing indicator (2.4.7), the indicator that is
present but under 3:1 against its surroundings (2.4.11), a tab order that disagrees with document
order (2.4.3), and a control that will not release focus (2.1.2) separately, because those have
different fixes.

**Two colour schemes.** Every page is loaded under `prefers-color-scheme: light` and `dark`, and
again under `prefers-reduced-motion: reduce`. A token that passes in one scheme and fails in the
other is a common defect and a single-pass audit cannot see it. The fixture `violations.html`
contains exactly that case (`#333333` on `#ffffff` in light, `#333333` on `#2a2a2a` in dark), and
the test suite asserts the finding appears for dark and does not appear for light.

The reduced-motion pass also probes `requestAnimationFrame` and `matchMedia` before any page script
runs, so it can tell script-driven animation that consults the user's preference from script-driven
animation that ignores it. No CSS-level check can see that difference.

## Rules implemented in this repo

| Check | WCAG | Level | What it measures |
|---|---|---|---|
| `contrast` | 1.4.3 / 1.4.6 | AA / AAA | Text contrast, with translucency composited and the size threshold applied |
| `non-text-contrast` | 1.4.11 | AA | Whether a control has a visible boundary at 3:1 against what is next to it |
| `focus-visible` | 2.4.7 | AA | Whether focusing a control changes anything visible |
| `focus-appearance` | 2.4.11 | AAA | Whether the focus indicator reaches 3:1 against its surroundings |
| `focus-order` | 2.4.3 | A | Whether Tab order follows document order |
| `keyboard-trap` | 2.1.2 | A | Whether Tab can always leave a control |
| `heading-order` | 1.3.1 | A | Missing h1, skipped levels, empty headings |
| `landmarks` | 1.3.1 | A | Missing or duplicated landmarks, and content outside all of them |
| `link-text` | 2.4.4 | A | Empty names, generic names, one name pointing at several targets |
| `reduced-motion` | 2.3.3 / 1.4.2 | AAA / A | CSS animation, autoplay media and ungated script motion under `reduce` |
| `html-lang` | 3.1.1 | A | A usable language tag on the root element |
| `document-title` | 2.4.2 | A | A non-empty title |
| `meta-viewport` | 1.4.4 | AA | Whether zoom to 200% is blocked |
| `doctype`, `quirks-mode` | none | robustness | Whether the page renders in standards mode |

A further 100 rules come from axe-core, prefixed `axe:` in the report. That is the count axe
reports for the default tag set this tool requests (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`,
`wcag22aa`, `best-practice`); `--level AAA` adds the AAA tags on top.

## Running it

```bash
npm ci
npx playwright install chromium   # playwright-core does not download browsers itself
```

```bash
# The two fixtures, both schemes. Exits 1 because violations.html is meant to fail.
node bin/a11y-sweep.mjs

# Your own pages, as URLs or local files.
node bin/a11y-sweep.mjs https://example.com/ ./dist/index.html

# A saved target list, with a written report.
cp targets.example.json targets.json   # then edit it
node bin/a11y-sweep.mjs --targets targets.json --markdown a11y-report.md --json a11y-report.json

# Stricter text contrast.
node bin/a11y-sweep.mjs --level AAA https://example.com/

# One scheme only, to halve the work.
node bin/a11y-sweep.mjs --themes light https://example.com/
```

Run the whole verification suite with:

```bash
bash scripts/verify.sh
```

### Exit codes

| Code | Meaning |
|---|---|
| 0 | Ran to completion, nothing failed the configured gate |
| 1 | Violations that fail the gate |
| 2 | The run itself could not complete, so nothing was verified |
| 3 | Bad usage |

Code 2 is separate on purpose. A target that would not load has had none of its rules checked, and
a CI job that reports that as green is worse than having no CI job.

### CI and the baseline

An existing site fails hundreds of checks on day one, so gating on "zero violations" is unusable.
Record what is already broken, then fail the build only on additions:

```bash
node bin/a11y-sweep.mjs --targets targets.json --baseline a11y-baseline.json --update-baseline
git add a11y-baseline.json && git commit -m "record a11y baseline"
```

Later runs compare against it, print what is new and what has been fixed, and exit 1 only when
something new appears:

```
baseline: 1 new, 0 fixed, 52 carried over
  NEW   contrast 1.4.3 main > p.notice [site / dark / no-preference]
```

Baseline fingerprints include the target, the colour scheme and the motion preference, so a
regression that only shows up in dark mode still fails the build. The measured value is deliberately
excluded, so a contrast ratio drifting from 2.85 to 2.81 is not reported as a new defect.

`.github/workflows/a11y-sweep.yml` has two jobs: one runs `scripts/verify.sh` to check the audit
itself, the other sweeps `targets.json` if the checkout has one and attaches the markdown report to
the run summary.

## Status

`bash scripts/verify.sh`, exit code **0**. Real output, with the home directory shortened to `~`
and the repository path replaced by `<repo>`, and the 154 individual `✔` test lines elided for
length:

```
== environment
v24.13.0

== dependencies
axe-core 4.12.1
playwright-core 1.58.2

== browser
chromium: ~/.cache/ms-playwright/chromium-1208/chrome-linux64/chrome
Google Chrome for Testing 145.0.7632.6

== no committed secrets
clean

== unit and integration tests
ℹ tests 154
ℹ suites 0
ℹ pass 154
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 28434.305218

== end to end: the clean fixture must exit 0
a11y-sweep: 1 target(s), level AA, themes light/dark
  target clean.html  file://<repo>/fixtures/clean.html
  fail 0  warn 0  incomplete 0  pass 44  runner-errors 0
exit 0 as required

== end to end: the violations fixture must exit 1
exit 1 as required

== end to end: the report must name enough distinct rules to be real
53 violation groups, 14 own rules, 13 axe rules

== the published docs page
self-contained: no external src, link, url(), @import, iframe or remote script
themes: media query plus both data-theme overrides, and a reduced-motion block
palette: all 11 measured custom properties defined
demo: 15 ported functions defined and the three load-time routines called

== end to end: a target that cannot be loaded must exit 2, not 0
exit 2 as required

ALL CHECKS PASSED
```

### How the tests are built to be able to fail

Every rule is asserted from both sides against a matched pair of fixtures:

- `fixtures/violations.html` breaks every rule at least once. Each rule must produce a failure
  there, so a rule that never fires is caught.
- `fixtures/clean.html` satisfies every rule, in both colour schemes. No rule may produce a failure
  there, so a rule that fires on everything is caught.

A one-sided suite would pass on a checker that flags every element on every page, which is as
useless as one that flags nothing. The suite also asserts a floor on the positive determinations
`clean.html` produces, so a checker that silently examines nothing cannot pass: at least 20 overall,
at least 12 from the contrast check and at least 8 from the Tab walk. The current run produces 44.
It further asserts that zero contrast pairs on that page came back `incomplete`, and that every
reported selector resolves to an element in the page it was reported against.

### The verify command was attacked before being trusted

Four deliberate breakages, each applied to working code, verify run, then reverted:

| Breakage | verify exit | What caught it |
|---|---|---|
| Every in-page rule stubbed to return `[]` | 1 | 31 of 154 tests failed, including all 14 "fires on violations.html" checks and the browser-side rule-count gate |
| `axeFindings()` made to return `[]` | 1 | 13 tests failed, all of them `axe:*` rules that stopped firing |
| The original `??`/`||` SyntaxError reintroduced into `lib/color.mjs` | 1 | Both browser test files aborted on module load; the classic-script parse test failed |
| The `nearestPassing` quantise fix reverted | 1 | 3 colour tests failed, including the sweep that re-measures every suggested hex string |

After restoring, all three touched files were byte-compared against their pre-attack copies and
verify was re-run to exit 0.

The docs step was attacked the same way, on `docs/index.html`, after it was added:

| Breakage | verify exit | What caught it |
|---|---|---|
| `<script src="https://cdn.example.com/thing.js">` added | 1 | the self-contained check on `src` |
| A remote stylesheet added through `<link>` | 1 | the self-contained check on `<link href>` |
| `background-image: url(https://img.example.com/bg.png)` added | 1 | the self-contained check on CSS `url()` |
| `:root[data-theme="light"]` block deleted | 1 | the both-directions theme check |
| `@media (prefers-color-scheme: dark)` renamed | 1 | the theme check |
| `--edge-strong` renamed | 1 | the palette token check |
| `docs/index.html` deleted | 1 | the existence check |
| `nearestPassing` renamed to `nearestPassingXX` | **0 at first** | nothing. A bare substring grep still matched. The check now requires `function nearestPassing(` and the retried attack exits 1 |
| `runSelfChecks();` commented out | **0 at first** | nothing. `// runSelfChecks();` still contains the substring. The check is now anchored to the start of the line and the retried attack exits 1 |
| `composite()` deleted from the page | 1 | the ported-function check |
| `@import` with a quoted URL added | 1 | the import check |
| `@import url(...)` added | 1 | the CSS `url()` check reached it first |
| A protocol-relative `url("//cdn...")` added | 1 | the CSS `url()` check |
| An `iframe` added | 1 | the `src` check reached it first |

Two of those fourteen got through on the first attempt, which is the reason for attacking a check
instead of reading it. `docs/index.html` was byte-compared against its pre-attack copy after every
run.

The check also failed twice on the unmodified page, which is the same problem from the other side.
`docs/index.html` quotes verify's own output, and that output lists the things the check forbids, so
a plain search for `@import` matched the word inside the quoted transcript and a plain search for
`url()` matched the row of the mutation table describing the check. Both patterns now match the real
construct rather than its name: `@import` followed by a string or a `url(`, and `url()` with
something between the brackets.

## Auditing its own page

`docs/index.html` is served over loopback HTTP on an operating-system-assigned port, the bytes
coming back are compared with the file on disk, and then the auditor is pointed at it. Binding to
port 0 matters: a stale server already holding a fixed port serves a different directory, and the
check then passes against the wrong file.

```
python3 -m http.server 0 --bind 127.0.0.1 --directory docs   # picked 127.0.0.1:44869
curl -s -o served.html http://127.0.0.1:44869/index.html
cmp docs/index.html served.html                              # identical
node bin/a11y-sweep.mjs http://127.0.0.1:44869/index.html
```

The first run failed:

```
a11y-sweep: 1 target(s), level AA, themes light/dark
  target 127.0.0.1:44869/index.html  http://127.0.0.1:44869/index.html
  fail 6  warn 0  incomplete 68  pass 1008  runner-errors 0
  [150] landmarks 1.3.1 body > a.skip
  [119] axe:color-contrast 1.4.3 #sample-text
  [105] contrast 1.4.3 #sample-text
exit 1
```

Three distinct defects, each reported once per colour scheme:

1. The skip link sat directly on `body`, outside every landmark. It is now inside the banner
   header.
2. Every PASS and FAIL chip carried its tick or cross in a text node, and axe returns `incomplete`
   for a text node whose content is only non-text characters. That is where all 68 incompletes came
   from. The glyph is now CSS `content` on `.mark::before`.
3. The contrast demo started on `#999999` on white, so the live preview really did render text at
   2.84:1 in the loaded state. It now starts on `#5A6470` on white at 6.01:1, which still lets the
   pre-fix and post-fix searches be compared at the 7:1 target on load, with a button that loads the
   `#999999` case on demand.

After those three changes:

```
a11y-sweep: 1 target(s), level AA, themes light/dark
  target 127.0.0.1:44869/index.html  http://127.0.0.1:44869/index.html
  fail 0  warn 0  incomplete 0  pass 1208  runner-errors 0
exit 0
```

Note what that does and does not cover. The auditor sees the loaded state, so pressing the example
button on the live page produces a genuine 2.84:1 contrast failure the audit will never see. That is
the "only the loaded state is audited" limitation below, happening on this project's own page.

Chromium measurements of the same page, driven separately through `playwright-core`, found three
more defects that the audit does not look for: the document scrolled sideways to 742px at a 390px
viewport, the FAIL glyph `U+2717` rendered as a tofu box in the default font stack, and a missing
favicon logged a console error. All three are fixed.

## Bugs found and fixed

The project was inherited half-built: `lib/color.mjs` and `lib/page-checks.js` existed, nothing that
could run them did.

1. **`lib/color.mjs` had never parsed.** Line 147 read
   `{...}[fontWeight] ?? parseFloat(fontWeight) || 400`. Mixing `??` with `||` without parentheses
   is a SyntaxError, so the module could not be imported and could not be injected into a browser.
   Every check in the file was dead. `test/inject.test.mjs` now compiles the injected bundle with
   `vm.Script` on every run, which is the test that would have caught it.

2. **`nearestPassing` suggested colours that fail the threshold they were suggested for.** The
   binary search ran on float RGB channels and the result was rounded to a hex string afterwards.
   For `#999999` on white at 4.5:1 it returned `#777777`, which measures 4.478:1. Somebody pasting
   that fix in would still have failed the check. The search now runs on the quantised colour, so
   the printed hex string is the thing that was measured. `test/color.test.mjs` sweeps over a hundred
   foreground, background and target combinations and re-measures every suggestion from its hex
   form.

3. **`outline: none` was being downgraded from a failure to a warning.** Chromium reports
   `outline-offset: 1px` on a focused link even when `outline-style` is `none`, so the indicator
   classifier saw a computed style change and credited the page with a weak indicator. The textbook
   2.4.7 failure came out as advisory. Outline sub-properties are now ignored unless an outline is
   actually painted, which took the `focus-visible` failure count on the
   negative-control fixture from 4 to 14 and its advisory warnings from 10 to 0.

4. **The baseline could not see a dark-mode-only regression.** Baseline entries were derived from
   report groups, and grouping merges a defect across colour schemes. A violation appearing in dark
   mode on a page that already failed in light mode inherited the existing group's fingerprint, and
   CI would have passed it. Entries are now per finding, fingerprinted with target, scheme and
   motion preference.

5. **The keyboard trap check only saw a synchronous trap.** A control pulling focus back to itself
   was breaking the walk silently. Returning to the first element is now treated as a normal wrap,
   while returning to any other visited element is reported as a trap.

## Limitations

Be clear about what a checker like this cannot do. Roughly a third of WCAG is not machine
decidable, and treating a green run as conformance is the main way tools like this cause harm.

**It cannot judge meaning.** `alt="image"` on a chart, a heading that does not describe its section,
a link named "Download the report" pointing at last year's report, form help text that is
technically present and actually incomprehensible: all of these pass. axe checks that alt text
exists. Nothing here checks that it is useful.

**Contrast is measured against a flat backdrop or not at all.** Text over a gradient, a photograph,
a video, or a `backdrop-filter` is reported `incomplete` with the reason, and needs a human to check
it against the lightest and darkest part of the image. Text painted with `background-clip: text`,
`mix-blend-mode`, or an SVG fill is not measured. The `incomplete` count is part of the summary
precisely so it cannot be mistaken for a pass.

**Only the loaded state of the page is audited.** There is no clicking, no scrolling, no hovering,
no form submission. Modal dialogs, dropdown menus, tab panels, toasts, validation error messages
and anything behind a route change are never rendered, so they are never checked. On a
JavaScript-heavy application that can be most of the interface. The audit waits for the `load`
event and a short settle period, and content that arrives later is missed.

**The focus walk stops early on any interruption.** It ends when focus leaves the document or
revisits an element. A trap partway down the page therefore leaves everything after it unchecked.
Those elements are listed under an advisory `focus-order` warning rather than being reported as
passing, but they have not been verified.

**Focus indicator contrast is approximated.** WCAG 2.4.11 asks about the indicator against the
adjacent colours on both sides. This measures it against the resolved background of the parent
element, which is right for an outline with a positive `outline-offset` on a flat background and
approximate otherwise. The full 2.4.11 area and thickness requirements are not implemented.

**Reduced motion is inferred, not watched.** The check reads computed `animation-name` and
`animation-duration` under `prefers-reduced-motion: reduce` and counts `requestAnimationFrame`
calls. Motion produced by canvas drawing, WebGL, video, animated GIF, or direct style mutation on a
timer is invisible to it. A page that queries `matchMedia('(prefers-reduced-motion: reduce)')` and
then ignores the answer is credited with having asked.

**Screen reader behaviour is not tested.** The accessible name computation in `lib/page-checks.js`
is a simplification of the full accname specification. No actual assistive technology is involved,
so announcement order, table navigation, live region timing and `aria-describedby` verbosity are
outside what this can see.

**Nothing here checks the things a person has to.** Captions and audio description quality, reading
level, whether an error message says how to fix the error, whether a time limit is adjustable,
whether a drag interaction has a keyboard equivalent, and whether the page is usable at 320px with
400% zoom. Use this to clear the mechanical failures, then test with a keyboard and a screen reader.

**Chromium only.** One engine, one platform. Firefox and WebKit compute some styles differently and
handle focus differently, and neither is checked.

## Layout

```
bin/a11y-sweep.mjs   CLI, argument parsing and exit codes
lib/audit.mjs        Playwright driver: contexts, themes, motion, axe injection
lib/color.mjs        WCAG colour maths, written from the specification, no dependencies
lib/page-checks.js   in-page rules, injected as a classic script
lib/probes.js        rAF and matchMedia probes, installed before page scripts
lib/inject.mjs       builds the injected bundle from the two files above
lib/focus.mjs        Tab walk and focus indicator classification, node side
lib/report.mjs       grouping, prioritisation, markdown and console output
lib/baseline.mjs     baseline record and diff for CI
fixtures/            violations.html, clean.html, trap.html
test/                154 tests, node:test
scripts/verify.sh    the verify command
```

`lib/color.mjs` is an ES module so node can import it directly, and `lib/inject.mjs` strips its
`export` keywords and concatenates it with `lib/page-checks.js` into one classic script. That is why
the in-page contrast maths and the unit-tested contrast maths are the same code. It is also why
`lib/color.mjs` must never gain an `import` statement, and why `buildInjectSource` throws instead of
shipping a bundle the browser would reject.

## License

MIT.
