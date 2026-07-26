// Colour maths against published WCAG reference values.
//
// These are the numbers the specification and the WebAIM contrast checker agree on. They are
// asserted as exact values, not ranges, because the whole point of implementing the formula
// rather than eyeballing colours is that the answer is determinate.
//
// Every threshold assertion comes in a pair: a colour that just clears it and a colour that just
// misses it. #767676 on white is 4.54:1 and passes AA body text; #777777 on white is 4.48:1 and
// fails. One shade of grey apart. A checker that got the exponent or the coefficients wrong would
// still pass a test that only ever fed it black on white.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseColor, channelToLinear, relativeLuminance, composite, contrastRatio,
  isLargeText, requiredRatio, toHex, nearestPassing,
} from '../lib/color.mjs';

const P = (s) => {
  const c = parseColor(s);
  assert.ok(c, `expected ${s} to parse`);
  return c;
};
const ratio = (a, b) => contrastRatio(P(a), P(b));
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

test('relative luminance hits the defined endpoints', () => {
  assert.equal(relativeLuminance(P('white')), 1);
  assert.equal(relativeLuminance(P('black')), 0);
  // The luminance of pure red is the red coefficient itself, since linear red is 1.
  assert.equal(round(relativeLuminance(P('red')), 6), 0.2126);
  assert.equal(round(relativeLuminance(P('lime')), 6), 0.7152);
  assert.equal(round(relativeLuminance(P('blue')), 6), 0.0722);
});

test('the sRGB transfer function matches the WCAG piecewise definition', () => {
  assert.equal(channelToLinear(0), 0);
  assert.equal(channelToLinear(1), 1);
  // Below the 0.03928 knee the curve is linear at 1/12.92.
  assert.equal(round(channelToLinear(0.03), 8), round(0.03 / 12.92, 8));
  // Above it, the gamma branch. 0.5 sRGB is 0.2140 linear.
  assert.equal(round(channelToLinear(0.5), 4), 0.2140);
});

test('contrast ratio matches published reference pairs', () => {
  assert.equal(round(ratio('black', 'white')), 21);
  assert.equal(round(ratio('#000000', '#FFFFFF')), 21);
  assert.equal(round(ratio('white', 'white')), 1);
  assert.equal(round(ratio('#0b57d0', '#ffffff')), 6.39);
  assert.equal(round(ratio('blue', 'white')), 8.59);
  assert.equal(round(ratio('#ff0000', '#ffffff')), 4);
});

test('contrast ratio is symmetric', () => {
  assert.equal(ratio('#767676', '#ffffff'), ratio('#ffffff', '#767676'));
});

test('AA body text threshold: #767676 passes on white and #777777 fails', () => {
  const pass = ratio('#767676', '#ffffff');
  const fail = ratio('#777777', '#ffffff');
  assert.equal(round(pass), 4.54);
  assert.equal(round(fail), 4.48);
  assert.ok(pass >= 4.5, `#767676 on white should clear 4.5:1, got ${pass}`);
  assert.ok(fail < 4.5, `#777777 on white should miss 4.5:1, got ${fail}`);
});

test('AA large text threshold: #949494 sits just over 3:1 on white', () => {
  const r = ratio('#949494', '#ffffff');
  assert.equal(round(r, 4), 3.0335);
  assert.ok(r >= 3);
  assert.ok(r < 4.5, 'this grey must still fail the body text threshold');
});

test('the fixtures\' own colours measure what their comments claim', () => {
  assert.equal(round(ratio('#999999', '#ffffff')), 2.85);   // violations.html --muted
  assert.equal(round(ratio('#f0f0f0', '#ffffff')), 1.14);   // violations.html --ghost-border
  assert.equal(round(ratio('#f2f2f2', '#ffffff')), 1.12);   // violations.html weak focus ring
  assert.equal(round(ratio('#333333', '#2a2a2a')), 1.14);   // violations.html dark-only
  assert.equal(round(ratio('#595959', '#ffffff')), 7);      // clean.html light muted
  assert.equal(round(ratio('#e8eaed', '#12141a')), 15.27);  // clean.html dark body text
  assert.equal(round(ratio('#a8c7fa', '#12141a')), 10.71);  // clean.html dark accent
  assert.equal(round(ratio('#9aa0a6', '#12141a')), 6.97);   // clean.html dark muted
});

test('parser agrees across syntaxes for the same colour', () => {
  const forms = ['#f00', '#ff0000', 'red', 'rgb(255, 0, 0)', 'rgb(255 0 0)',
    'rgb(100%, 0%, 0%)', 'hsl(0, 100%, 50%)', 'hsl(0 100% 50%)', 'color(srgb 1 0 0)'];
  for (const f of forms) {
    assert.deepEqual(P(f), { r: 255, g: 0, b: 0, a: 1 }, `${f} should be opaque red`);
  }
});

test('parser reads alpha in every form that carries it', () => {
  assert.equal(P('rgba(0, 0, 0, 0.5)').a, 0.5);
  assert.equal(P('rgb(0 0 0 / 50%)').a, 0.5);
  assert.equal(P('hsla(0, 0%, 0%, 0.25)').a, 0.25);
  assert.equal(round(P('#f008').a, 4), 0.5333);
  assert.equal(P('#ff000080').a, 128 / 255);
  assert.equal(P('transparent').a, 0);
});

test('parser returns null rather than guessing', () => {
  // This is the important negative case. A parser that fell back to black or white on an
  // unrecognised value would silently convert unknowns into passes.
  for (const junk of [null, undefined, '', 'not-a-color', 'currentcolor', 'inherit', 'none',
    'rgb(1, 2)', '#12345', 'oklch(0.5 0.1 200)', 'var(--x)']) {
    assert.equal(parseColor(junk), null, `${junk} should not parse`);
  }
});

test('compositing translucent colour onto a backdrop keeps float precision', () => {
  assert.deepEqual(composite({ r: 0, g: 0, b: 0, a: 0.5 }, P('white')),
    { r: 127.5, g: 127.5, b: 127.5, a: 1 });
  // Fully opaque foreground ignores the backdrop entirely.
  assert.deepEqual(composite(P('red'), P('white')), { r: 255, g: 0, b: 0, a: 1 });
  // Fully transparent foreground leaves the backdrop.
  assert.deepEqual(composite({ r: 0, g: 0, b: 0, a: 0 }, P('white')),
    { r: 255, g: 255, b: 255, a: 1 });
});

test('translucent black text on white loses contrast the way it should', () => {
  const half = composite({ r: 0, g: 0, b: 0, a: 0.5 }, P('white'));
  const r = contrastRatio(half, P('white'));
  assert.equal(round(r), 3.98);
  assert.ok(r < 4.5, 'half-opacity black text on white must fail AA body text');
});

test('large-scale text boundaries follow the 18pt / 14pt bold definition', () => {
  assert.equal(isLargeText(24, 400), true);      // 18pt
  assert.equal(isLargeText(23.9, 400), false);
  assert.equal(isLargeText(19, 700), true);      // over 14pt bold
  assert.equal(isLargeText(18, 700), false);     // under 14pt bold
  assert.equal(isLargeText(19, 'bold'), true);   // keyword weights resolve
  assert.equal(isLargeText(19, 'normal'), false);
  assert.equal(isLargeText(19, '700'), true);    // getComputedStyle hands back strings
  assert.equal(isLargeText(19, '400'), false);
});

test('required ratio depends on size and level', () => {
  assert.equal(requiredRatio(16, 400, 'AA'), 4.5);
  assert.equal(requiredRatio(24, 400, 'AA'), 3);
  assert.equal(requiredRatio(16, 400, 'AAA'), 7);
  assert.equal(requiredRatio(24, 400, 'AAA'), 4.5);
  assert.equal(requiredRatio(16, 400), 4.5, 'AA is the default');
});

test('toHex round-trips and rounds rather than truncating', () => {
  assert.equal(toHex(P('#0B57D0')), '#0B57D0');
  assert.equal(toHex({ r: 127.5, g: 127.5, b: 127.5 }), '#808080');
  assert.equal(toHex({ r: -5, g: 300, b: 0 }), '#00FF00', 'out of gamut values clamp');
});

test('nearestPassing returns a colour that actually reaches the target', () => {
  // Regression guard. This used to return #777777, which is 4.478:1 on white and fails the very
  // threshold it was suggested for, because the search ran on float channels and the result was
  // rounded to a hex string afterwards.
  const fix = nearestPassing(P('#999999'), P('#ffffff'), 4.5);
  assert.equal(fix.changed, true);
  assert.notEqual(fix.color, '#777777');
  assert.ok(fix.ratio >= 4.5, `suggested colour must clear the target, got ${fix.ratio}`);
  // Re-measure the printed hex string rather than trusting the reported ratio.
  assert.ok(contrastRatio(P(fix.color), P('#ffffff')) >= 4.5,
    `${fix.color} must clear 4.5:1 on white when re-parsed from its hex form`);
});

test('every nearestPassing suggestion survives a re-measure of its hex string', () => {
  const backgrounds = ['#ffffff', '#000000', '#2a2a2a', '#12141a', '#f5f5f5', '#4a6fa5'];
  const foregrounds = ['#999999', '#333333', '#0b57d0', '#ff8800', '#7f7f7f', '#a8c7fa', '#e0e0e0'];
  const targets = [3, 4.5, 7];
  let checked = 0;
  for (const bg of backgrounds) {
    for (const fg of foregrounds) {
      for (const t of targets) {
        const fix = nearestPassing(P(fg), P(bg), t);
        if (!fix) continue;
        checked += 1;
        assert.ok(contrastRatio(P(fix.color), P(bg)) >= t,
          `${fg} on ${bg} target ${t}: suggested ${fix.color} measures `
          + `${contrastRatio(P(fix.color), P(bg))}`);
      }
    }
  }
  assert.ok(checked > 100, `expected a real sweep, only checked ${checked} combinations`);
});

test('nearestPassing lightens instead of darkening on a dark background', () => {
  const fix = nearestPassing(P('#333333'), P('#2a2a2a'), 4.5);
  assert.ok(fix.ratio >= 4.5);
  assert.ok(relativeLuminance(P(fix.color)) > relativeLuminance(P('#333333')),
    'on a dark backdrop the suggestion must get lighter');
});

test('nearestPassing reports no change when the colour already passes', () => {
  const fix = nearestPassing(P('black'), P('white'), 4.5);
  assert.equal(fix.changed, false);
  assert.equal(fix.color, '#000000');
});

test('nearestPassing returns null when no lightness can reach the target', () => {
  // 21:1 is only achievable between black and white, so mid grey on mid grey is impossible.
  assert.equal(nearestPassing(P('#808080'), P('#808080'), 21), null);
});
