/* eslint-disable no-var */
/**
 * In-page accessibility checks. Loaded as a classic script (not a module) via
 * lib/inject.mjs, which prepends the source of lib/color.mjs so the colour maths here is
 * literally the same code the node unit tests exercise.
 *
 * Everything returns plain JSON-serialisable objects. No throwing: a check that cannot
 * determine an answer returns status 'incomplete' with a reason, because collapsing
 * "could not check" into "checked, found nothing" is the failure mode that makes an
 * advisory tool worthless.
 */
(function () {
  var GENERIC_LINK_TEXT = [
    'click here', 'here', 'read more', 'more', 'more info', 'more information',
    'learn more', 'this', 'this link', 'link', 'details', 'see more', 'continue',
    'go', 'download', 'open', 'view', '>', '>>', '→', '»',
  ];

  var LANDMARK_SELECTOR = [
    'main', '[role=main]', 'nav', '[role=navigation]', '[role=banner]',
    '[role=contentinfo]', '[role=complementary]', '[role=search]', '[role=form]',
    '[role=region]', 'aside', 'header', 'footer',
    'section[aria-label]', 'section[aria-labelledby]',
    'form[aria-label]', 'form[aria-labelledby]',
  ].join(',');

  var FOCUSABLE_SELECTOR = [
    'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type=hidden])',
    'select:not([disabled])', 'textarea:not([disabled])', 'summary', 'audio[controls]',
    'video[controls]', '[contenteditable]:not([contenteditable=false])',
    '[tabindex]:not([tabindex^="-"])',
  ].join(',');

  // ---------------------------------------------------------------- selectors

  function cssPath(el) {
    if (!el || el.nodeType !== 1) return null;
    if (el === document.documentElement) return 'html';
    if (el === document.body) return 'body';
    var parts = [];
    var node = el;
    while (node && node.nodeType === 1 && parts.length < 8) {
      if (node.id && document.querySelectorAll('#' + cssEscape(node.id)).length === 1) {
        parts.unshift('#' + cssEscape(node.id));
        break;
      }
      var name = node.localName;
      var cls = (node.getAttribute('class') || '').trim().split(/\s+/).filter(Boolean)
        .slice(0, 2).map(function (c) { return '.' + cssEscape(c); }).join('');
      var sel = name + cls;
      var parent = node.parentElement;
      if (parent) {
        var sameTag = Array.prototype.filter.call(parent.children, function (c) {
          return c.localName === name;
        });
        if (sameTag.length > 1) sel += ':nth-of-type(' + (sameTag.indexOf(node) + 1) + ')';
      }
      parts.unshift(sel);
      if (node === document.body) break;
      node = parent;
    }
    return parts.join(' > ');
  }

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function snippet(s, n) {
    s = (s || '').replace(/\s+/g, ' ').trim();
    return s.length > (n || 70) ? s.slice(0, n || 70) + '…' : s;
  }

  // ---------------------------------------------------------------- visibility

  function isHidden(el) {
    if (!el || el.nodeType !== 1) return true;
    if (el.closest('[aria-hidden=true]')) return true;
    var node = el;
    while (node && node.nodeType === 1) {
      var cs = getComputedStyle(node);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return true;
      if (parseFloat(cs.opacity) === 0) return true;
      if (node.hasAttribute && node.hasAttribute('hidden')) return true;
      node = node.parentElement;
    }
    var r = el.getBoundingClientRect();
    return r.width === 0 && r.height === 0;
  }

  // ---------------------------------------------------------------- css variables

  /**
   * Map every custom property declared anywhere in the page's stylesheets to its resolved
   * value on :root, so a contrast finding can name the variable that caused it. On these
   * generated pages that is the difference between "fix this page" and "fix one line of the
   * generator".
   */
  function collectVars() {
    var names = {};
    for (var i = 0; i < document.styleSheets.length; i += 1) {
      var rules;
      try { rules = document.styleSheets[i].cssRules; } catch (e) { continue; }
      if (!rules) continue;
      walkRules(rules, names);
    }
    var root = getComputedStyle(document.documentElement);
    var map = {};
    Object.keys(names).forEach(function (n) {
      var v = root.getPropertyValue(n).trim();
      if (!v) return;
      var c = parseColor(v);
      if (c) map[toHex(c)] = (map[toHex(c)] || []).concat(n);
    });
    return map;
  }

  function walkRules(rules, names) {
    for (var i = 0; i < rules.length; i += 1) {
      var r = rules[i];
      if (r.style) {
        for (var j = 0; j < r.style.length; j += 1) {
          var p = r.style[j];
          if (p && p.indexOf('--') === 0) names[p] = true;
        }
      }
      if (r.cssRules) walkRules(r.cssRules, names);
    }
  }

  // ---------------------------------------------------------------- background stack

  function resolveBackground(el) {
    var layers = [];
    var imageOn = null;
    var ancestorOpacity = null;
    var node = el;
    while (node && node.nodeType === 1) {
      var cs = getComputedStyle(node);
      if (node !== el && parseFloat(cs.opacity) < 1) ancestorOpacity = cssPath(node);
      if (cs.backgroundImage && cs.backgroundImage !== 'none' && !imageOn) imageOn = cssPath(node);
      var c = parseColor(cs.backgroundColor);
      if (c && c.a > 0) {
        layers.push(c);
        if (c.a >= 1) {
          return { color: flatten(layers), imageOn: imageOn, ancestorOpacity: ancestorOpacity, resolved: true };
        }
      }
      node = node.parentElement;
    }
    return { color: null, imageOn: imageOn, ancestorOpacity: ancestorOpacity, resolved: false };
  }

  function flatten(layers) {
    var bg = layers[layers.length - 1];
    for (var i = layers.length - 2; i >= 0; i -= 1) bg = composite(layers[i], bg);
    return bg;
  }

  function rgbString(c) {
    return 'rgb(' + Math.round(c.r) + ', ' + Math.round(c.g) + ', ' + Math.round(c.b) + ')';
  }

  // ---------------------------------------------------------------- checks

  function documentStructure() {
    var out = [];
    if (!document.doctype) {
      out.push({
        check: 'doctype', status: 'fail', wcag: null, level: 'robustness',
        selector: 'html', measured: 'no <!DOCTYPE html>',
        threshold: 'a doctype is required for standards mode',
        detail: 'document.compatMode is ' + document.compatMode,
        fix: 'Emit <!doctype html> as the first line of the document.',
      });
    }
    if (document.compatMode === 'BackCompat') {
      out.push({
        check: 'quirks-mode', status: 'fail', wcag: null, level: 'robustness',
        selector: 'html', measured: 'document.compatMode = BackCompat',
        threshold: 'CSS1Compat (standards mode)',
        detail: 'Quirks mode changes box sizing, line-height and table layout, so what you '
          + 'tested is not what users get.',
        fix: 'Emit <!doctype html> as the first line of the document.',
      });
    }
    var lang = document.documentElement.getAttribute('lang');
    if (!lang || !lang.trim()) {
      out.push({
        check: 'html-lang', status: 'fail', wcag: '3.1.1', level: 'A',
        selector: 'html', measured: lang === null ? 'lang attribute absent' : 'lang=""',
        threshold: 'a valid BCP 47 language tag',
        detail: 'Screen readers pick a voice and pronunciation rules from this attribute. '
          + 'Without it they use the user agent default, which mispronounces the whole page.',
        fix: 'Emit <html lang="en"> around the document.',
      });
    }
    var title = (document.title || '').trim();
    if (!title) {
      out.push({
        check: 'document-title', status: 'fail', wcag: '2.4.2', level: 'A',
        selector: 'head > title', measured: 'empty or missing',
        threshold: 'a non-empty title describing the page',
        fix: 'Emit a <title> with the project name and what it does.',
      });
    }
    var vp = document.querySelector('meta[name=viewport]');
    if (vp) {
      var content = (vp.getAttribute('content') || '').toLowerCase();
      var maxScale = /maximum-scale\s*=\s*([\d.]+)/.exec(content);
      if (/user-scalable\s*=\s*(no|0)/.test(content) || (maxScale && parseFloat(maxScale[1]) < 2)) {
        out.push({
          check: 'meta-viewport', status: 'fail', wcag: '1.4.4', level: 'AA',
          selector: 'meta[name=viewport]', measured: content,
          threshold: 'zoom to at least 200% must be possible',
          fix: 'Remove user-scalable=no and any maximum-scale below 2.',
        });
      }
    } else {
      out.push({
        check: 'meta-viewport-missing', status: 'warn', wcag: null, level: 'advisory',
        selector: 'head', measured: 'no meta[name=viewport]',
        threshold: 'width=device-width for a readable mobile layout',
        detail: 'Not a WCAG failure by itself. Without it mobile browsers lay the page out at '
          + '980px and scale down, which shrinks text below the size the user chose.',
        fix: 'Emit <meta name="viewport" content="width=device-width,initial-scale=1">.',
      });
    }
    return out;
  }

  function contrast(opts) {
    opts = opts || {};
    var level = opts.level || 'AA';
    var varMap = collectVars();
    var seen = Object.create(null);
    var out = [];
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      var el = node.parentElement;
      if (!el) continue;
      if (el.localName === 'script' || el.localName === 'style' || el.localName === 'noscript') continue;
      var sel = cssPath(el);
      if (!sel || seen[sel]) continue;
      seen[sel] = true;
      if (isHidden(el)) continue;

      var cs = getComputedStyle(el);
      var fgRaw = parseColor(cs.color);
      var bgInfo = resolveBackground(el);
      var fontSize = parseFloat(cs.fontSize);
      var required = requiredRatio(fontSize, cs.fontWeight, level);
      var base = {
        check: 'contrast', wcag: level === 'AAA' ? '1.4.6' : '1.4.3', level: level,
        selector: sel, text: snippet(node.nodeValue),
        fontSizePx: Math.round(fontSize * 100) / 100, fontWeight: cs.fontWeight,
        threshold: required, largeText: isLargeText(fontSize, cs.fontWeight),
      };

      if (!fgRaw) {
        out.push(Object.assign({}, base, {
          status: 'incomplete', measured: null,
          detail: 'Could not parse the computed colour "' + cs.color + '".',
          fix: 'Report this: the audit\'s colour parser needs to learn this format.',
        }));
        continue;
      }
      if (!bgInfo.resolved) {
        out.push(Object.assign({}, base, {
          status: 'incomplete', measured: null, foreground: toHex(fgRaw),
          detail: 'Background is transparent all the way to the canvas'
            + (bgInfo.imageOn ? ', and ' + bgInfo.imageOn + ' paints a background image' : '')
            + ', so no single background colour exists to measure against.',
          fix: 'Set an explicit background-color on an ancestor, or verify this text manually.',
        }));
        continue;
      }
      if (bgInfo.imageOn) {
        out.push(Object.assign({}, base, {
          status: 'incomplete', measured: null, foreground: toHex(fgRaw),
          background: toHex(bgInfo.color),
          detail: 'An ancestor (' + bgInfo.imageOn + ') paints a background image or gradient, '
            + 'so the effective backdrop varies across the element.',
          fix: 'Check this pair by hand against the lightest and darkest part of the image.',
        }));
        continue;
      }

      var selfOpacity = parseFloat(cs.opacity);
      var fg = fgRaw;
      if (selfOpacity < 1) fg = { r: fg.r, g: fg.g, b: fg.b, a: (fg.a == null ? 1 : fg.a) * selfOpacity };
      fg = composite(fg, bgInfo.color);
      var ratio = contrastRatio(fg, bgInfo.color);
      var rounded = Math.round(ratio * 100) / 100;
      var rec = Object.assign({}, base, {
        measured: rounded,
        foreground: toHex(fg), background: toHex(bgInfo.color),
        foregroundVar: (varMap[toHex(fgRaw)] || null),
        backgroundVar: (varMap[toHex(bgInfo.color)] || null),
      });
      if (bgInfo.ancestorOpacity) rec.note = 'ancestor ' + bgInfo.ancestorOpacity + ' has opacity < 1';
      if (ratio + 1e-9 >= required) {
        rec.status = 'pass';
      } else {
        rec.status = 'fail';
        var fixColor = nearestPassing(fgRaw, bgInfo.color, required);
        rec.suggestion = fixColor;
        var varName = (varMap[toHex(fgRaw)] || [])[0];
        rec.fix = fixColor
          ? (varName
            ? 'Change ' + varName + ' from ' + toHex(fgRaw) + ' to ' + fixColor.color
              + ' (' + (Math.round(fixColor.ratio * 100) / 100) + ':1 against ' + toHex(bgInfo.color) + ').'
            : 'Change the text colour from ' + toHex(fgRaw) + ' to ' + fixColor.color
              + ' (' + (Math.round(fixColor.ratio * 100) / 100) + ':1).')
          : 'No colour at this hue reaches ' + required + ':1 on ' + toHex(bgInfo.color)
            + '; the background has to change too.';
      }
      out.push(rec);
    }
    return out;
  }

  /** WCAG 1.4.11: the visible boundary of a control needs 3:1 against what is next to it. */
  function nonTextContrast() {
    var out = [];
    var els = document.querySelectorAll('button, input, select, textarea, a.btn, [role=button]');
    Array.prototype.forEach.call(els, function (el) {
      if (isHidden(el)) return;
      var cs = getComputedStyle(el);
      var own = parseColor(cs.backgroundColor);
      var outer = resolveBackground(el.parentElement || document.body);
      if (!outer.resolved || outer.imageOn) return;
      var borderColor = parseColor(cs.borderTopColor);
      var borderWidth = parseFloat(cs.borderTopWidth) || 0;
      var borderStyle = cs.borderTopStyle;
      var candidates = [];
      if (borderWidth > 0 && borderStyle !== 'none' && borderColor && borderColor.a > 0) {
        candidates.push({ what: 'border', ratio: contrastRatio(composite(borderColor, outer.color), outer.color), color: toHex(borderColor) });
      }
      if (own && own.a > 0) {
        var filled = composite(own, outer.color);
        candidates.push({ what: 'background', ratio: contrastRatio(filled, outer.color), color: toHex(filled) });
      }
      if (!candidates.length) {
        out.push({
          check: 'non-text-contrast', status: 'fail', wcag: '1.4.11', level: 'AA',
          selector: cssPath(el), measured: 'no border and no background',
          threshold: 3, text: snippet(el.textContent),
          detail: 'The control has no visible boundary at all, so its shape depends entirely on '
            + 'its label.',
          fix: 'Give the control a 1px border or a filled background with at least 3:1 against '
            + toHex(outer.color) + '.',
        });
        return;
      }
      var best = candidates.reduce(function (a, b) { return b.ratio > a.ratio ? b : a; });
      if (best.ratio < 3) {
        out.push({
          check: 'non-text-contrast', status: 'fail', wcag: '1.4.11', level: 'AA',
          selector: cssPath(el), measured: Math.round(best.ratio * 100) / 100,
          threshold: 3, text: snippet(el.textContent),
          boundary: best.what, boundaryColor: best.color, against: toHex(outer.color),
          detail: 'The strongest visible boundary is the ' + best.what + ' at '
            + (Math.round(best.ratio * 100) / 100) + ':1 against ' + toHex(outer.color) + '.',
          fix: (function () {
            var np = nearestPassing(parseColor(best.color), outer.color, 3);
            return np
              ? 'Change the ' + best.what + ' colour to ' + np.color + ' ('
                + (Math.round(np.ratio * 100) / 100) + ':1).'
              : 'Increase the boundary contrast to at least 3:1.';
          }()),
        });
      }
    });
    return out;
  }

  function headingOrder() {
    var out = [];
    var nodes = document.querySelectorAll('h1,h2,h3,h4,h5,h6,[role=heading]');
    var headings = [];
    Array.prototype.forEach.call(nodes, function (el) {
      if (isHidden(el)) return;
      var level = /^h[1-6]$/.test(el.localName)
        ? parseInt(el.localName[1], 10)
        : parseInt(el.getAttribute('aria-level') || '0', 10);
      headings.push({ el: el, level: level, text: snippet(el.textContent) });
    });
    if (!headings.length) {
      out.push({
        check: 'heading-order', status: 'fail', wcag: '1.3.1', level: 'A',
        selector: 'body', measured: '0 headings', threshold: 'at least one h1',
        detail: 'With no headings a screen reader user has no way to skim the document.',
        fix: 'Add an h1 naming the page and h2s for each section.',
      });
      return out;
    }
    var h1s = headings.filter(function (h) { return h.level === 1; });
    if (!h1s.length) {
      out.push({
        check: 'heading-order', status: 'fail', wcag: '1.3.1', level: 'A',
        selector: cssPath(headings[0].el), measured: 'first heading is h' + headings[0].level,
        threshold: 'the document starts at h1',
        fix: 'Promote the first heading to h1, or add an h1 above it.',
      });
    }
    if (h1s.length > 1) {
      out.push({
        check: 'heading-order', status: 'warn', wcag: null, level: 'advisory',
        selector: h1s.map(function (h) { return cssPath(h.el); }).join(', '),
        measured: h1s.length + ' h1 elements', threshold: 'one h1 per document',
        detail: 'Legal under HTML5 sectioning, still confusing in practice: the h1 is what most '
          + 'screen reader users treat as the page title.',
        fix: 'Keep one h1 and demote the rest.',
      });
    }
    for (var i = 1; i < headings.length; i += 1) {
      if (headings[i].level - headings[i - 1].level > 1) {
        out.push({
          check: 'heading-order', status: 'fail', wcag: '1.3.1', level: 'A',
          selector: cssPath(headings[i].el),
          measured: 'h' + headings[i - 1].level + ' followed by h' + headings[i].level,
          threshold: 'levels increase by at most one',
          text: headings[i].text,
          detail: 'A skipped level makes the outline claim a section that does not exist.',
          fix: 'Change this to h' + (headings[i - 1].level + 1) + '.',
        });
      }
    }
    headings.forEach(function (h) {
      if (!h.text) {
        out.push({
          check: 'heading-order', status: 'fail', wcag: '1.3.1', level: 'A',
          selector: cssPath(h.el), measured: 'empty heading', threshold: 'non-empty text',
          fix: 'Remove the empty heading or give it text.',
        });
      }
    });
    return out;
  }

  function landmarks() {
    var out = [];
    var main = document.querySelector('main, [role=main]');
    if (!main) {
      out.push({
        check: 'landmarks', status: 'fail', wcag: '1.3.1', level: 'A',
        selector: 'body', measured: 'no main landmark',
        threshold: 'exactly one main landmark',
        detail: 'Screen reader users jump to main to skip the header. Without it the only way in '
          + 'is to read from the top every time.',
        fix: 'Wrap the primary content in <main>.',
      });
    }
    ['banner', 'contentinfo', 'main'].forEach(function (role) {
      var tag = role === 'banner' ? 'header' : role === 'contentinfo' ? 'footer' : 'main';
      var found = Array.prototype.filter.call(
        document.querySelectorAll(tag + ', [role=' + role + ']'),
        function (el) {
          if (tag === 'header' || tag === 'footer') {
            return !el.closest('article, aside, main, nav, section');
          }
          return true;
        }
      );
      if (found.length > 1) {
        out.push({
          check: 'landmarks', status: 'fail', wcag: '1.3.1', level: 'A',
          selector: found.map(cssPath).join(', '), measured: found.length + ' ' + role + ' landmarks',
          threshold: 'at most one ' + role + ' per document',
          fix: 'Keep one and give the others a plain div or a labelled region.',
        });
      }
    });
    // Text that lives outside every landmark is unreachable by landmark navigation.
    var orphans = [];
    var walker = document.createTreeWalker(document.body || document.documentElement, NodeFilter.SHOW_TEXT);
    var node;
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      var el = node.parentElement;
      if (!el || el.localName === 'script' || el.localName === 'style') continue;
      if (isHidden(el)) continue;
      if (el.closest(LANDMARK_SELECTOR)) continue;
      var top = el;
      while (top.parentElement && top.parentElement !== document.body) top = top.parentElement;
      if (orphans.indexOf(top) === -1) orphans.push(top);
    }
    if (orphans.length) {
      out.push({
        check: 'landmarks', status: 'fail', wcag: '1.3.1', level: 'A',
        selector: orphans.map(cssPath).join(', '),
        measured: orphans.length + ' top-level block(s) of text outside any landmark',
        threshold: 'all content inside a landmark',
        detail: 'Landmark navigation skips this content entirely.',
        fix: 'Wrap it in <main> (or a labelled <section>).',
      });
    }
    return out;
  }

  function accessibleName(el) {
    var byId = el.getAttribute('aria-labelledby');
    if (byId) {
      var parts = byId.split(/\s+/).map(function (id) {
        var t = document.getElementById(id);
        return t ? t.textContent : '';
      }).join(' ').trim();
      if (parts) return { name: parts, from: 'aria-labelledby' };
    }
    var label = el.getAttribute('aria-label');
    if (label && label.trim()) return { name: label.trim(), from: 'aria-label' };
    var text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return { name: text, from: 'text' };
    var img = el.querySelector('img[alt], svg title, area[alt]');
    if (img) {
      var alt = img.localName === 'title' ? img.textContent : img.getAttribute('alt');
      if (alt && alt.trim()) return { name: alt.trim(), from: 'img alt' };
    }
    var title = el.getAttribute('title');
    if (title && title.trim()) return { name: title.trim(), from: 'title attribute' };
    return { name: '', from: null };
  }

  function linkText() {
    var out = [];
    var byName = {};
    var links = document.querySelectorAll('a[href]');
    Array.prototype.forEach.call(links, function (el) {
      if (isHidden(el)) return;
      var sel = cssPath(el);
      var info = accessibleName(el);
      var name = info.name;
      var href = el.getAttribute('href');
      if (!name) {
        out.push({
          check: 'link-text', status: 'fail', wcag: '2.4.4', level: 'A',
          selector: sel, measured: 'empty accessible name', threshold: 'a name describing the target',
          href: href,
          detail: 'A screen reader announces this as "link" with no more information.',
          fix: 'Add link text, or aria-label describing where it goes.',
        });
        return;
      }
      var lower = name.toLowerCase().replace(/[.\s]+$/, '');
      if (GENERIC_LINK_TEXT.indexOf(lower) !== -1) {
        out.push({
          check: 'link-text', status: 'fail', wcag: '2.4.4', level: 'A',
          selector: sel, measured: JSON.stringify(name),
          threshold: 'a name that identifies the target out of context',
          href: href,
          detail: 'Read out of context in a links list, this says nothing about the destination.',
          fix: 'Replace the text with the destination, for example "' + (href || 'the target page') + '".',
        });
      }
      if (/^(https?:\/\/|www\.)/i.test(name) && name.length > 30) {
        out.push({
          check: 'link-text', status: 'warn', wcag: null, level: 'advisory',
          selector: sel, measured: JSON.stringify(snippet(name, 50)),
          threshold: 'human-readable link text', href: href,
          detail: 'A screen reader reads a bare URL character by character in many configurations.',
          fix: 'Use the page or repository name as the link text and keep the URL in href.',
        });
      }
      var key = lower;
      byName[key] = byName[key] || [];
      if (byName[key].every(function (x) { return x.href !== href; })) {
        byName[key].push({ sel: sel, href: href, name: name });
      }
    });
    Object.keys(byName).forEach(function (k) {
      if (byName[k].length > 1) {
        out.push({
          check: 'link-text', status: 'fail', wcag: '2.4.4', level: 'A',
          selector: byName[k].map(function (x) { return x.sel; }).join(', '),
          measured: byName[k].length + ' links named ' + JSON.stringify(byName[k][0].name)
            + ' pointing at different targets',
          threshold: 'one name per destination',
          hrefs: byName[k].map(function (x) { return x.href; }),
          detail: 'In a links list these are indistinguishable.',
          fix: 'Differentiate the names, for example by appending what each one is.',
        });
      }
    });
    return out;
  }

  /**
   * Motion still running while prefers-reduced-motion: reduce is in effect.
   * Must be called in a context created with the reduce emulation on, and after
   * installMotionProbes() has been injected before any page script ran.
   */
  function reducedMotion() {
    var out = [];
    var probes = window.__a11yProbes || { rafCount: 0, mediaQueries: [], animationFrames: 0 };
    var all = document.querySelectorAll('*');
    var animated = [];
    var transitioned = [];
    Array.prototype.forEach.call(all, function (el) {
      if (isHidden(el)) return;
      var cs = getComputedStyle(el);
      var dur = (cs.animationDuration || '0s').split(',').map(parseFloat);
      var names = (cs.animationName || 'none').split(',').map(function (s) { return s.trim(); });
      for (var i = 0; i < names.length; i += 1) {
        if (names[i] && names[i] !== 'none' && (dur[i] || dur[0]) > 0) {
          animated.push({ sel: cssPath(el), name: names[i], duration: cs.animationDuration, iteration: cs.animationIterationCount });
          break;
        }
      }
      var tdur = (cs.transitionDuration || '0s').split(',').map(parseFloat);
      if (tdur.some(function (d) { return d > 0; })) {
        transitioned.push({ sel: cssPath(el), property: cs.transitionProperty, duration: cs.transitionDuration });
      }
    });
    animated.slice(0, 25).forEach(function (a) {
      out.push({
        check: 'reduced-motion', status: 'fail', wcag: '2.3.3', level: 'AAA',
        selector: a.sel, measured: 'animation ' + a.name + ' still runs for ' + a.duration
          + ' (' + a.iteration + ')',
        threshold: 'animation-duration 0s, or animation: none, under prefers-reduced-motion: reduce',
        detail: 'The user has asked the operating system to reduce motion and this element is '
          + 'still animating. 2.3.3 is AAA, but for vestibular disorders the practical impact is '
          + 'nausea, so treat it as higher priority than its level suggests.',
        fix: 'Add the animated property to the @media (prefers-reduced-motion: reduce) block: '
          + '{ animation: none !important }.',
      });
    });
    if (transitioned.length) {
      out.push({
        check: 'reduced-motion', status: 'warn', wcag: null, level: 'advisory',
        selector: transitioned.slice(0, 5).map(function (t) { return t.sel; }).join(', '),
        measured: transitioned.length + ' element(s) keep a non-zero transition-duration',
        threshold: 'transitions suppressed under reduce',
        detail: 'Short transitions on hover are far less harmful than continuous animation, so '
          + 'this is advisory. Listed because the same media block should cover it.',
        fix: 'Extend the reduce block to transition-duration: 0.01ms !important.',
      });
    }
    if (probes.rafCount > 20 && probes.mediaQueries.every(function (q) {
      return q.indexOf('reduced-motion') === -1;
    })) {
      out.push({
        check: 'reduced-motion', status: 'fail', wcag: '2.3.3', level: 'AAA',
        selector: 'window', measured: probes.rafCount + ' requestAnimationFrame callbacks in '
          + (probes.windowMs || 0) + 'ms with no prefers-reduced-motion query',
        threshold: 'script-driven motion checks the preference before starting',
        detail: 'The page drives motion from JavaScript and never asks whether the user wants it. '
          + 'A CSS media block cannot help here.',
        fix: 'Gate the animation loop on '
          + 'matchMedia("(prefers-reduced-motion: reduce)").matches and offer a pause control.',
      });
    }
    var smooth = getComputedStyle(document.documentElement).scrollBehavior === 'smooth';
    if (smooth) {
      out.push({
        check: 'reduced-motion', status: 'warn', wcag: null, level: 'advisory',
        selector: 'html', measured: 'scroll-behavior: smooth under reduce',
        threshold: 'scroll-behavior: auto under reduce',
        fix: 'Set scroll-behavior: auto inside the reduce media block.',
      });
    }
    var autoplay = document.querySelectorAll('video[autoplay], audio[autoplay]');
    Array.prototype.forEach.call(autoplay, function (el) {
      out.push({
        check: 'reduced-motion', status: 'fail', wcag: '1.4.2', level: 'A',
        selector: cssPath(el), measured: el.localName + '[autoplay]',
        threshold: 'no autoplaying media longer than 3s without a stop control',
        fix: 'Remove autoplay, or provide a visible pause control as the first focusable element.',
      });
    });
    return out;
  }

  /** Baseline (unfocused) appearance of every focusable, keyed by selector. */
  function focusBaseline() {
    var out = [];
    var els = document.querySelectorAll(FOCUSABLE_SELECTOR);
    Array.prototype.forEach.call(els, function (el) {
      if (isHidden(el)) return;
      out.push({ selector: cssPath(el), tag: el.localName, text: snippet(el.textContent, 40), style: styleSnapshot(el) });
    });
    return out;
  }

  function styleSnapshot(el) {
    var cs = getComputedStyle(el);
    return {
      outlineStyle: cs.outlineStyle, outlineWidth: cs.outlineWidth, outlineColor: cs.outlineColor,
      outlineOffset: cs.outlineOffset, boxShadow: cs.boxShadow,
      borderTop: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
      backgroundColor: cs.backgroundColor, color: cs.color,
      textDecorationLine: cs.textDecorationLine, filter: cs.filter,
    };
  }

  /** Snapshot of whatever currently has focus, for the node-side Tab walk. */
  function activeSnapshot() {
    var el = document.activeElement;
    if (!el || el === document.body || el === document.documentElement) return null;
    var outer = resolveBackground(el.parentElement || document.body);
    return {
      selector: cssPath(el), tag: el.localName, text: snippet(el.textContent, 40),
      style: styleSnapshot(el),
      outerBackground: outer.resolved ? toHex(outer.color) : null,
      rect: (function () { var r = el.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }()),
    };
  }

  /** Contrast of a focus indicator colour against the surrounding background. */
  function indicatorContrast(colorStr, bgHex) {
    var c = parseColor(colorStr);
    var bg = parseColor(bgHex);
    if (!c || !bg) return null;
    return Math.round(contrastRatio(composite(c, bg), bg) * 100) / 100;
  }

  window.__a11ySweep = {
    documentStructure: documentStructure,
    contrast: contrast,
    nonTextContrast: nonTextContrast,
    headingOrder: headingOrder,
    landmarks: landmarks,
    linkText: linkText,
    reducedMotion: reducedMotion,
    focusBaseline: focusBaseline,
    activeSnapshot: activeSnapshot,
    indicatorContrast: indicatorContrast,
    cssPath: cssPath,
  };
}());
