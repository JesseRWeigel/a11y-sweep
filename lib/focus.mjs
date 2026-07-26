// Keyboard focus checks. These have to run from the node side because they need real Tab
// presses through the browser's input pipeline, and because they compare each element's focused
// appearance against the same element's unfocused appearance.
//
// Rules covered:
//   2.4.7 Focus Visible (AA)        a visible indicator must appear
//   2.4.11 Focus Appearance (AAA)   the indicator needs 3:1 against what surrounds it
//   2.4.3 Focus Order (A)           tab order must follow the reading order
//   2.1.2 No Keyboard Trap (A)      Tab must eventually leave the element
//
// The comparison is deliberately conservative about what counts as an indicator. A page that
// only changes text colour on focus does get credit, but as a warning, because a colour shift
// on a word is much harder to spot than a ring around the control.

import { parseColor, contrastRatio, composite } from './color.mjs';

/** Pull the colour out of a computed box-shadow string, which puts the colour first. */
export function boxShadowColor(shadow) {
  if (!shadow || shadow === 'none') return null;
  const m = shadow.match(/^(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|[a-zA-Z]+)/);
  return m ? parseColor(m[1]) : null;
}

function ratioAgainst(colorStr, bgHex) {
  const c = parseColor(colorStr);
  const bg = parseColor(bgHex);
  if (!c || !bg) return null;
  return round2(contrastRatio(composite(c, bg), bg));
}

function round2(n) { return Math.round(n * 100) / 100; }

const TRACKED = [
  'outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset', 'boxShadow',
  'borderTop', 'backgroundColor', 'color', 'textDecorationLine', 'filter',
];

/**
 * Classify what visually changed between the unfocused and focused snapshot of one element.
 * Returns { kind, ratio, threshold, changed: [prop] } where kind is one of
 * 'outline' | 'box-shadow' | 'border' | 'background' | 'weak' | 'none'.
 */
const OUTLINE_PROPS = ['outlineStyle', 'outlineWidth', 'outlineColor', 'outlineOffset'];

/** An outline only paints when it has a style other than none and a non-zero width. */
function outlinePainted(style) {
  return style.outlineStyle !== 'none' && (parseFloat(style.outlineWidth) || 0) > 0;
}

export function classifyIndicator(base, focused, outerBackground) {
  // Chromium reports outline-offset: 1px on a focused link even when outline-style is none, and
  // it keeps a stale outline-color on elements that never paint an outline. Counting either as a
  // visible change turned the textbook `*:focus { outline: none }` failure into a mere warning.
  // Outline sub-properties only matter when an outline is actually painted.
  const ignore = outlinePainted(focused) ? [] : OUTLINE_PROPS;
  const changed = TRACKED.filter((k) => !ignore.includes(k) && base[k] !== focused[k]);

  const outlineWidth = parseFloat(focused.outlineWidth) || 0;
  const hasOutline = outlinePainted(focused);
  if (hasOutline && (base.outlineStyle === 'none' || (parseFloat(base.outlineWidth) || 0) === 0
      || base.outlineColor !== focused.outlineColor)) {
    return {
      kind: 'outline',
      widthPx: outlineWidth,
      color: focused.outlineColor,
      ratio: outerBackground ? ratioAgainst(focused.outlineColor, outerBackground) : null,
      threshold: 3,
      changed,
    };
  }

  if (changed.includes('boxShadow') && focused.boxShadow !== 'none') {
    const c = boxShadowColor(focused.boxShadow);
    return {
      kind: 'box-shadow',
      color: c ? focused.boxShadow : null,
      ratio: c && outerBackground ? ratioAgainst(focused.boxShadow.match(/^(rgba?\([^)]*\)|#[0-9a-fA-F]{3,8}|[a-zA-Z]+)/)[1], outerBackground) : null,
      threshold: 3,
      changed,
    };
  }

  if (changed.includes('borderTop')) {
    const focusedColor = focused.borderTop.split(' ').slice(2).join(' ');
    return {
      kind: 'border',
      color: focusedColor,
      ratio: outerBackground ? ratioAgainst(focusedColor, outerBackground) : null,
      threshold: 3,
      changed,
    };
  }

  if (changed.includes('backgroundColor')) {
    return {
      kind: 'background',
      color: focused.backgroundColor,
      ratio: ratioAgainst(focused.backgroundColor, base.backgroundColor === 'rgba(0, 0, 0, 0)'
        ? outerBackground : hexish(base.backgroundColor)),
      threshold: 3,
      changed,
    };
  }

  if (changed.length) {
    return { kind: 'weak', color: null, ratio: null, threshold: 3, changed };
  }

  return { kind: 'none', color: null, ratio: null, threshold: 3, changed: [] };
}

function hexish(s) { return s; }

/**
 * Walk the page with real Tab presses and return findings plus the observed order.
 *
 * `page` must already have the checks bundle injected. Returns
 * { findings, order, baselineOrder } so the caller can also report how far the walk got.
 */
export async function focusWalk(page, context) {
  const findings = [];
  const baseline = await page.evaluate(() => window.__a11ySweep.focusBaseline());
  const baseMap = new Map(baseline.map((b) => [b.selector, b.style]));
  const baselineOrder = baseline.map((b) => b.selector);

  // Start from a known place: nothing focused, caret at the top of the document.
  await page.evaluate(() => {
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    window.scrollTo(0, 0);
  });

  const order = [];
  const limit = baseline.length + 4;
  let trapped = null;
  let bouncedBackTo = null;
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    // eslint-disable-next-line no-await-in-loop
    const snap = await page.evaluate(() => window.__a11ySweep.activeSnapshot());
    if (!snap) break;
    if (order.length && snap.selector === order[order.length - 1]) {
      trapped = snap;
      break;
    }
    if (order.includes(snap.selector)) {
      // Coming back to the first element is the normal wrap. Coming back to anything else means
      // something moved focus backwards, which a keyboard user experiences as being stuck.
      if (snap.selector !== order[0]) bouncedBackTo = snap;
      break;
    }
    order.push(snap.selector);

    const base = baseMap.get(snap.selector);
    if (!base) {
      findings.push(record(context, {
        check: 'focus-visible', status: 'incomplete', wcag: '2.4.7', level: 'AA',
        selector: snap.selector, measured: null,
        threshold: 'a visible focus indicator',
        detail: 'This element takes focus but was not in the focusable inventory, so there is no '
          + 'unfocused snapshot to compare against. It is probably focused by script.',
        fix: 'Check this control by hand.',
      }));
      continue;
    }

    const ind = classifyIndicator(base, snap.style, snap.outerBackground);
    const common = {
      selector: snap.selector, tag: snap.tag, text: snap.text,
      indicator: ind.kind, changedProperties: ind.changed,
    };

    if (ind.kind === 'none') {
      findings.push(record(context, {
        ...common,
        check: 'focus-visible', status: 'fail', wcag: '2.4.7', level: 'AA',
        measured: 'no computed style change on focus',
        threshold: 'a visible focus indicator',
        detail: 'Focusing this control changes nothing a sighted keyboard user can see. Every '
          + `tracked property is identical focused and unfocused: ${TRACKED.join(', ')}.`,
        fix: 'Add :focus-visible { outline: 3px solid <colour>; outline-offset: 2px } and delete '
          + 'any outline: none that is not paired with a replacement indicator.',
      }));
      continue;
    }

    if (ind.kind === 'weak') {
      findings.push(record(context, {
        ...common,
        check: 'focus-visible', status: 'warn', wcag: null, level: 'advisory',
        measured: `only ${ind.changed.join(', ')} changes on focus`,
        threshold: 'an indicator enclosing the control',
        detail: 'Something changes, so this is not a hard 2.4.7 failure, but a shift in text '
          + 'colour or decoration is easy to miss on a busy page.',
        fix: 'Add an outline or box-shadow ring in addition to the colour change.',
      }));
      continue;
    }

    if (ind.ratio == null) {
      findings.push(record(context, {
        ...common,
        check: 'focus-appearance', status: 'incomplete', wcag: '2.4.11', level: 'AAA',
        measured: null, threshold: 3,
        detail: `The ${ind.kind} indicator was found but its contrast could not be measured `
          + `(indicator colour ${JSON.stringify(ind.color)}, surrounding background `
          + `${JSON.stringify(snap.outerBackground)}).`,
        fix: 'Verify this indicator by hand.',
      }));
      continue;
    }

    if (ind.ratio < 3) {
      findings.push(record(context, {
        ...common,
        check: 'focus-appearance', status: 'fail', wcag: '2.4.11', level: 'AAA',
        measured: ind.ratio, threshold: 3,
        indicatorColor: ind.color, against: snap.outerBackground,
        detail: `The ${ind.kind} focus indicator is ${ind.ratio}:1 against `
          + `${snap.outerBackground}, below the 3:1 that 2.4.11 requires. An indicator nobody `
          + 'can see is the same as no indicator.',
        fix: `Darken or lighten the indicator colour until it reaches 3:1 against ${snap.outerBackground}.`,
      }));
      continue;
    }

    findings.push(record(context, {
      ...common,
      check: 'focus-visible', status: 'pass', wcag: '2.4.7', level: 'AA',
      measured: ind.ratio, threshold: 3,
    }));
  }

  if (trapped) {
    findings.push(record(context, {
      check: 'keyboard-trap', status: 'fail', wcag: '2.1.2', level: 'A',
      selector: trapped.selector, measured: 'Tab returns focus to the same element',
      threshold: 'Tab always moves focus onward',
      detail: 'A keyboard user who reaches this control cannot leave it without a mouse.',
      fix: 'Remove the handler that re-focuses this element, or give it an explicit escape key.',
    }));
  }

  if (bouncedBackTo) {
    findings.push(record(context, {
      check: 'keyboard-trap', status: 'fail', wcag: '2.1.2', level: 'A',
      selector: bouncedBackTo.selector,
      measured: `Tab sent focus backwards to ${bouncedBackTo.selector}, already visited earlier in the walk`,
      threshold: 'Tab always moves focus onward',
      detail: 'Script is pulling focus back to an element the user already passed, so the tab '
        + 'sequence never reaches the end of the page.',
      fix: 'Remove the handler that re-focuses this element on blur.',
    }));
  }

  if (!order.length && baseline.length) {
    findings.push(record(context, {
      check: 'focus-order', status: 'fail', wcag: '2.4.3', level: 'A',
      selector: 'body', measured: `${baseline.length} focusable elements, none reachable by Tab`,
      threshold: 'every focusable element is reachable by Tab',
      detail: 'Tab never landed on anything inside the document.',
      fix: 'Check for a container with tabindex="-1" trapping, or aria-hidden over the content.',
    }));
  }

  // Focus order must follow DOM order. Compare the visited sequence to the same elements'
  // positions in the document, ignoring elements Tab never reached.
  const domIndex = new Map(baselineOrder.map((s, i) => [s, i]));
  const visited = order.filter((s) => domIndex.has(s));
  for (let i = 1; i < visited.length; i += 1) {
    if (domIndex.get(visited[i]) < domIndex.get(visited[i - 1])) {
      findings.push(record(context, {
        check: 'focus-order', status: 'fail', wcag: '2.4.3', level: 'A',
        selector: visited[i],
        measured: `Tab reaches ${visited[i]} after ${visited[i - 1]}, but it comes earlier in the document`,
        threshold: 'tab order matches document order',
        detail: 'A positive tabindex, or a DOM order that disagrees with the visual order, makes '
          + 'the keyboard path jump around the page.',
        fix: 'Remove positive tabindex values and order the DOM the way the page reads.',
      }));
    }
  }

  const unreached = baselineOrder.filter((s) => !order.includes(s));
  if (unreached.length) {
    findings.push(record(context, {
      check: 'focus-order', status: 'warn', wcag: null, level: 'advisory',
      selector: unreached.slice(0, 8).join(', '),
      measured: `${unreached.length} focusable element(s) the Tab walk did not reach`,
      threshold: 'every focusable element reachable by Tab',
      detail: 'The walk stops when focus leaves the document or revisits an element, so this can '
        + 'mean either a genuinely unreachable control or simply that the walk ended early.',
      fix: 'Tab through the page by hand and confirm each of these is reachable.',
    }));
  }

  return { findings, order, baselineOrder };
}

function record(context, f) {
  return { ...context, ...f };
}
