// Unit tests for the focus indicator classifier. These run without a browser so the boundary
// cases can be stated directly, including the ones a real page rarely produces.

import test from 'node:test';
import assert from 'node:assert/strict';

import { classifyIndicator, boxShadowColor } from '../lib/focus.mjs';

const UNFOCUSED = {
  outlineStyle: 'none', outlineWidth: '0px', outlineColor: 'rgb(0, 0, 238)', outlineOffset: '0px',
  boxShadow: 'none', borderTop: '0px none rgb(0, 0, 238)',
  backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(0, 0, 238)',
  textDecorationLine: 'underline', filter: 'none',
};

const on = (over) => ({ ...UNFOCUSED, ...over });

test('a strong outline is recognised and measured against the surrounding background', () => {
  const r = classifyIndicator(UNFOCUSED, on({
    outlineStyle: 'solid', outlineWidth: '3px', outlineColor: 'rgb(11, 87, 208)', outlineOffset: '2px',
  }), '#FFFFFF');
  assert.equal(r.kind, 'outline');
  assert.equal(r.widthPx, 3);
  assert.equal(r.ratio, 6.39);
  assert.ok(r.ratio >= r.threshold);
});

test('an outline too pale to see is still an outline, and fails on ratio', () => {
  const r = classifyIndicator(UNFOCUSED, on({
    outlineStyle: 'solid', outlineWidth: '2px', outlineColor: 'rgb(242, 242, 242)',
  }), '#FFFFFF');
  assert.equal(r.kind, 'outline');
  assert.equal(r.ratio, 1.12);
  assert.ok(r.ratio < r.threshold, 'a 1.12:1 ring must not satisfy the 3:1 requirement');
});

test('outline: none with nothing else is reported as no indicator', () => {
  const r = classifyIndicator(UNFOCUSED, on({}), '#FFFFFF');
  assert.equal(r.kind, 'none');
  assert.deepEqual(r.changed, []);
});

test('a changed outline-offset on an unpainted outline does not count', () => {
  // Regression guard. Chromium reports outline-offset: 1px on a focused link even when
  // outline-style is none. Counting it as a visible change downgraded the textbook
  // `*:focus { outline: none }` failure from a 2.4.7 violation to an advisory warning.
  const r = classifyIndicator(UNFOCUSED, on({ outlineOffset: '1px' }), '#FFFFFF');
  assert.equal(r.kind, 'none');
  assert.deepEqual(r.changed, []);
});

test('a changed outline-colour on an unpainted outline does not count either', () => {
  const r = classifyIndicator(UNFOCUSED, on({ outlineColor: 'rgb(255, 0, 0)' }), '#FFFFFF');
  assert.equal(r.kind, 'none');
});

test('a zero-width outline is not a painted outline', () => {
  const r = classifyIndicator(UNFOCUSED, on({ outlineStyle: 'solid', outlineWidth: '0px' }), '#FFFFFF');
  assert.equal(r.kind, 'none');
});

test('a box-shadow ring is recognised and measured', () => {
  const r = classifyIndicator(UNFOCUSED, on({
    boxShadow: 'rgb(11, 87, 208) 0px 0px 0px 3px',
  }), '#FFFFFF');
  assert.equal(r.kind, 'box-shadow');
  assert.equal(r.ratio, 6.39);
});

test('a border change is recognised', () => {
  const r = classifyIndicator(UNFOCUSED, on({
    borderTop: '2px solid rgb(11, 87, 208)',
  }), '#FFFFFF');
  assert.equal(r.kind, 'border');
  assert.equal(r.ratio, 6.39);
});

test('a text colour change alone is a weak indicator, not a pass and not a hard fail', () => {
  const r = classifyIndicator(UNFOCUSED, on({ color: 'rgb(255, 0, 0)' }), '#FFFFFF');
  assert.equal(r.kind, 'weak');
  assert.deepEqual(r.changed, ['color']);
});

test('an unmeasurable indicator reports null rather than a fabricated ratio', () => {
  // No surrounding background could be resolved. The distinction between "could not check" and
  // "checked and it is fine" has to survive.
  const r = classifyIndicator(UNFOCUSED, on({
    outlineStyle: 'solid', outlineWidth: '3px', outlineColor: 'rgb(11, 87, 208)',
  }), null);
  assert.equal(r.kind, 'outline');
  assert.equal(r.ratio, null);
});

test('boxShadowColor pulls the colour out of every computed form', () => {
  assert.deepEqual(boxShadowColor('rgb(11, 87, 208) 0px 0px 0px 3px'), { r: 11, g: 87, b: 208, a: 1 });
  assert.equal(boxShadowColor('rgba(0, 0, 0, 0.5) 0px 1px 2px').a, 0.5);
  assert.deepEqual(boxShadowColor('#ff0000 0 0 2px'), { r: 255, g: 0, b: 0, a: 1 });
  assert.equal(boxShadowColor('none'), null);
  assert.equal(boxShadowColor(''), null);
  assert.equal(boxShadowColor(null), null);
});
