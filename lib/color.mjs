// WCAG 2.x colour maths, written from the specification rather than lifted from a library.
//
// This file is deliberately dependency-free and side-effect-free, for two reasons. It is unit
// tested in node against published WCAG reference pairs, and the same source text is injected
// into the browser by lib/inject.mjs so the in-page checks use the identical implementation.
// If you add an `import` here, the injection breaks.
//
// Definitions used:
//   relative luminance  https://www.w3.org/TR/WCAG22/#dfn-relative-luminance
//   contrast ratio      https://www.w3.org/TR/WCAG22/#dfn-contrast-ratio
//   large text          https://www.w3.org/TR/WCAG22/#dfn-large-scale
//
// Colour channels are kept as floats in 0..255 all the way through. Rounding to integers before
// compositing loses real precision on semi-transparent overlays, and a contrast ratio sitting on
// the 4.5 boundary is exactly where that precision decides pass from fail.

const NAMED = {
  transparent: [0, 0, 0, 0],
  black: [0, 0, 0, 1], white: [255, 255, 255, 1], red: [255, 0, 0, 1],
  lime: [0, 255, 0, 1], blue: [0, 0, 255, 1], yellow: [255, 255, 0, 1],
  aqua: [0, 255, 255, 1], cyan: [0, 255, 255, 1], fuchsia: [255, 0, 255, 1],
  magenta: [255, 0, 255, 1], silver: [192, 192, 192, 1], gray: [128, 128, 128, 1],
  grey: [128, 128, 128, 1], maroon: [128, 0, 0, 1], olive: [128, 128, 0, 1],
  green: [0, 128, 0, 1], purple: [128, 0, 128, 1], teal: [0, 128, 128, 1],
  navy: [0, 0, 128, 1], orange: [255, 165, 0, 1],
};

/**
 * Parse a CSS colour into {r,g,b,a} with channels 0..255 and alpha 0..1.
 * Returns null when the value is not a colour this parser understands, which the callers treat
 * as "could not determine" and report as incomplete. It never guesses a default colour, because
 * a guessed background silently turns an unknown into a pass.
 */
export function parseColor(input) {
  if (input == null) return null;
  const s = String(input).trim().toLowerCase();
  if (!s || s === 'none' || s === 'currentcolor' || s === 'inherit') return null;

  if (Object.prototype.hasOwnProperty.call(NAMED, s)) {
    const [r, g, b, a] = NAMED[s];
    return { r, g, b, a };
  }

  if (s[0] === '#') {
    const h = s.slice(1);
    const hex = (t) => parseInt(t, 16);
    if (h.length === 3 || h.length === 4) {
      const [r, g, b, a] = h.split('').map(hex);
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r: r * 17, g: g * 17, b: b * 17, a: h.length === 4 ? (a * 17) / 255 : 1 };
    }
    if (h.length === 6 || h.length === 8) {
      const r = hex(h.slice(0, 2)), g = hex(h.slice(2, 4)), b = hex(h.slice(4, 6));
      if ([r, g, b].some(Number.isNaN)) return null;
      return { r, g, b, a: h.length === 8 ? hex(h.slice(6, 8)) / 255 : 1 };
    }
    return null;
  }

  // rgb(0 0 0 / 50%), rgba(0,0,0,.5), and the legacy comma forms all reduce to the same numbers.
  const fn = s.match(/^(rgba?|hsla?|color)\(([^)]*)\)$/);
  if (!fn) return null;
  const parts = fn[2].replace(/\//g, ' ').split(/[\s,]+/).filter(Boolean);

  const num = (t, scale) => {
    if (t == null) return null;
    if (t.endsWith('%')) return (parseFloat(t) / 100) * scale;
    return parseFloat(t);
  };

  if (fn[1] === 'rgb' || fn[1] === 'rgba') {
    const r = num(parts[0], 255), g = num(parts[1], 255), b = num(parts[2], 255);
    if ([r, g, b].some((v) => v == null || Number.isNaN(v))) return null;
    let a = parts.length > 3 ? num(parts[3], 1) : 1;
    if (a == null || Number.isNaN(a)) a = 1;
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: clamp(a, 0, 1) };
  }
  if (fn[1] === 'hsl' || fn[1] === 'hsla') {
    const h = parseFloat(parts[0]), sat = parseFloat(parts[1]) / 100, l = parseFloat(parts[2]) / 100;
    if ([h, sat, l].some(Number.isNaN)) return null;
    let a = parts.length > 3 ? num(parts[3], 1) : 1;
    if (a == null || Number.isNaN(a)) a = 1;
    const { r, g, b } = hslToRgb(h, sat, l);
    return { r, g, b, a: clamp(a, 0, 1) };
  }
  // color(srgb r g b / a) is the only color() form Chromium hands back for these pages.
  if (fn[1] === 'color' && parts[0] === 'srgb') {
    const r = parseFloat(parts[1]) * 255, g = parseFloat(parts[2]) * 255, b = parseFloat(parts[3]) * 255;
    if ([r, g, b].some(Number.isNaN)) return null;
    const a = parts.length > 4 ? parseFloat(parts[4]) : 1;
    return { r: clamp(r, 0, 255), g: clamp(g, 0, 255), b: clamp(b, 0, 255), a: Number.isNaN(a) ? 1 : clamp(a, 0, 1) };
  }
  return null;
}

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const seg = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60) % 6];
  return { r: (seg[0] + m) * 255, g: (seg[1] + m) * 255, b: (seg[2] + m) * 255 };
}

/** sRGB channel (0..1) to linear light. Threshold and exponent are the WCAG values. */
export function channelToLinear(c) {
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Relative luminance of an opaque colour. 0 for black, 1 for white. */
export function relativeLuminance({ r, g, b }) {
  const R = channelToLinear(r / 255), G = channelToLinear(g / 255), B = channelToLinear(b / 255);
  return 0.2126 * R + 0.7152 * G + 0.0722 * B;
}

/**
 * Source-over composite of a possibly translucent colour onto an opaque backdrop.
 * The backdrop must be opaque; compositing onto an unknown backdrop is not defined and callers
 * are expected to have resolved the stack down to something opaque first.
 */
export function composite(fg, bg) {
  const a = fg.a == null ? 1 : fg.a;
  if (a >= 1) return { r: fg.r, g: fg.g, b: fg.b, a: 1 };
  return {
    r: fg.r * a + bg.r * (1 - a),
    g: fg.g * a + bg.g * (1 - a),
    b: fg.b * a + bg.b * (1 - a),
    a: 1,
  };
}

/** WCAG contrast ratio. Symmetric in its arguments, range 1..21. */
export function contrastRatio(a, b) {
  const la = relativeLuminance(a), lb = relativeLuminance(b);
  const lighter = Math.max(la, lb), darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

/**
 * WCAG 1.4.3 large-scale text: 18pt, or 14pt bold. At the CSS reference of 96px/inch and
 * 72pt/inch that is 24px, or 18.6667px bold.
 */
export function isLargeText(fontSizePx, fontWeight) {
  const w = typeof fontWeight === 'string'
    // The parentheses are load-bearing: `a ?? b || c` is a SyntaxError in JavaScript.
    ? ({ normal: 400, bold: 700, bolder: 700, lighter: 100 }[fontWeight] ?? (parseFloat(fontWeight) || 400))
    : (fontWeight || 400);
  if (fontSizePx >= 24) return true;
  return w >= 700 && fontSizePx >= 18.6667;
}

/** Required text contrast ratio. level is 'AA' (1.4.3) or 'AAA' (1.4.6). */
export function requiredRatio(fontSizePx, fontWeight, level = 'AA') {
  const large = isLargeText(fontSizePx, fontWeight);
  if (level === 'AAA') return large ? 4.5 : 7;
  return large ? 3 : 4.5;
}

export function toHex({ r, g, b }) {
  const h = (v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0');
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}

function rgbToHsl({ r, g, b }) {
  const R = r / 255, G = g / 255, B = b / 255;
  const max = Math.max(R, G, B), min = Math.min(R, G, B), d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return { h: 0, s: 0, l };
  const s = d / (1 - Math.abs(2 * l - 1));
  let h;
  if (max === R) h = 60 * (((G - B) / d) % 6);
  else if (max === G) h = 60 * ((B - R) / d + 2);
  else h = 60 * ((R - G) / d + 4);
  return { h: ((h % 360) + 360) % 360, s, l };
}

/**
 * Nearest colour to `fg` that reaches `target` contrast against `bg`, holding hue and saturation
 * and moving lightness away from the background. Returns null when even pure black and pure white
 * fail, which means the background itself has to change.
 *
 * This exists so a report can say "use #5A5370" instead of "increase the contrast", which is the
 * difference between a finding somebody fixes and a finding somebody closes.
 */
export function nearestPassing(fg, bg, target) {
  const current = contrastRatio(fg, bg);
  if (current >= target) return { color: toHex(fg), ratio: current, changed: false };
  const { h, s, l: startL } = rgbToHsl(fg);
  const bgLum = relativeLuminance(bg);
  // Try darkening first on a light background, lightening first on a dark one, then the other way.
  const directions = bgLum > 0.18 ? [0, 1] : [1, 0];
  for (const dir of directions) {
    const endpoint = dir === 0 ? 0 : 1;
    // The search runs on the *quantised* colour, the one the report actually prints. Searching on
    // float channels and rounding at the end returned #777777 as the fix for #999999 on white,
    // and #777777 measures 4.478:1, which fails the 4.5:1 it was supposed to satisfy. The
    // suggestion has to be checkable by whoever pastes it in.
    const at = (li) => quantize(hslToRgb(h, s, li));
    if (contrastRatio(at(endpoint), bg) < target) continue;
    // Invariant: `hi` always names a lightness whose quantised colour clears the target, so the
    // returned colour clears it by construction.
    let lo = startL;
    let hi = endpoint;
    for (let i = 0; i < 40; i += 1) {
      const mid = (lo + hi) / 2;
      if (contrastRatio(at(mid), bg) >= target) hi = mid; else lo = mid;
    }
    const out = at(hi);
    const ratio = contrastRatio(out, bg);
    if (ratio < target) continue;
    return { color: toHex(out), ratio, changed: true };
  }
  return null;
}

/** Snap channels to the 8-bit values a hex string can express. */
function quantize({ r, g, b }) {
  return {
    r: Math.round(clamp(r, 0, 255)),
    g: Math.round(clamp(g, 0, 255)),
    b: Math.round(clamp(b, 0, 255)),
    a: 1,
  };
}
