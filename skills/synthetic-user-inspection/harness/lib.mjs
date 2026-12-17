// Shared helpers: viewports, browser launch, element map, layout checks.
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wording of human checks (captchas, bot screens). Matching one means: stop and let a person handle it, never the persona.
import { grantLocalDev } from './localassets.mjs';
import { restoreSession } from './session.mjs';
export const HUMAN_CHECK = /captcha|are you a person or a robot|verify(ing)? you are (a )?human|unusual traffic|just a moment|performing security verification|security verification|quick check before|confirm you are (a )?human|tick the box|cloudflare asks|checking (if|that) you are (a )?human|checking your browser|attention required|protect against malicious bots|ray id/i;

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const presets = JSON.parse(fs.readFileSync(path.join(ROOT, 'presets/viewports.json'), 'utf8'));

export function sizeList(arg) {
  const names = (arg ? arg.split(',') : presets.default).map(s => s.trim()).filter(Boolean);
  for (const n of names) if (!presets.presets[n]) throw new Error(`unknown size preset: ${n}. Known: ${Object.keys(presets.presets).join(', ')}`);
  return names.map(n => ({ name: n, ...presets.presets[n] }));
}

// Start Chromium with whatever is installed: bundled build, then Chrome, then Edge. WebKit falls back to Chromium emulation.
const CHROMIUM_OPTIONS = [{}, { channel: 'chrome' }, { channel: 'msedge' }];
export async function launchChromium() {
  for (const o of CHROMIUM_OPTIONS) { try { return await chromium.launch(o); } catch {} }
  throw new Error('No browser could be started. Install Google Chrome or Microsoft Edge, or run: sw setup --browsers');
}
async function launchPersistent(dir, opts) {
  for (const o of CHROMIUM_OPTIONS) { try { return await chromium.launchPersistentContext(dir, { ...opts, ...o }); } catch (e) { if (!/Executable doesn't exist|not found/i.test(String(e))) throw e; } }
  throw new Error('No browser could be started. Install Google Chrome or Microsoft Edge, or run: sw setup --browsers');
}

export async function openContext(size, zoom = 1, browserCfg = null) {
  const viewport = { width: Math.round(size.width / zoom), height: Math.round(size.height / zoom) };
  if (browserCfg?.profile) {   // a saved profile: a person signs in or passes any check once via `sw login`
    const dir = browserCfg.profile.replace(/^~/, process.env.HOME);
    const headless = process.env.SUI_FORCE_VISIBLE ? false : (browserCfg.headless ?? true);
    // A visible window is for a person: use its real size (window = preset plus the browser's own toolbar), never an emulated size that can disagree with it.
    const context = await launchPersistent(dir, { ...(browserCfg.channel ? { channel: browserCfg.channel } : {}), headless, locale: 'en-GB',
      ...(headless ? { viewport, deviceScaleFactor: size.dpr * zoom, hasTouch: !!size.touch } : { viewport: null, args: [`--window-size=${Math.round(size.width / zoom)},${Math.round(size.height / zoom) + 90}`, '--window-position=0,0'] }) });
    // Session cookies do not survive a browser restart; put back the ones `sw login` saved, before any page loads.
    await restoreSession(context, dir, { hours: browserCfg.sessionHours });
    if (browserCfg.localDevAssets) await grantLocalDev(context, browserCfg.localDevOrigins);
    return { browser: { close: () => context.close() }, context, engine: 'chromium (saved profile)' + (browserCfg.localDevAssets ? ', local network access allowed' : '') };
  }
  let browser, engine; const mobileEmulation = !!size.touch;
  if (size.engine === 'webkit' && !browserCfg?.localDevAssets) {
    try { browser = await webkit.launch(); engine = 'webkit'; }
    catch { browser = await launchChromium(); engine = 'chromium (WebKit not installed, mobile emulation)'; }
  } else { browser = await launchChromium(); engine = size.engine === 'webkit' ? 'chromium (local network access needs Chromium, so mobile emulation instead of WebKit)' : 'chromium'; }
  const context = await browser.newContext({ locale: 'en-GB', viewport, deviceScaleFactor: size.dpr * zoom, hasTouch: !!size.touch, isMobile: mobileEmulation });
  if (browserCfg?.localDevAssets) { await grantLocalDev(context, browserCfg.localDevOrigins); engine += ', local network access allowed'; }
  return { browser, context, engine };
}

// Wait for a page to be usable: load, network calm (short cap), DOM quiet, and on first load some real content (single-page apps show a splash first).
export async function settle(pg, { first = false, maxMs = 8000 } = {}) {
  const t0 = Date.now();
  await pg.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  await pg.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  await pg.evaluate(() => new Promise(res => { let t = setTimeout(res, 350); const mo = new MutationObserver(() => { clearTimeout(t); t = setTimeout(() => { mo.disconnect(); res(); }, 350); }); mo.observe(document, { subtree: true, childList: true, attributes: true, characterData: true }); setTimeout(() => { mo.disconnect(); res(); }, 3000); })).catch(() => {});
  if (first) while (Date.now() - t0 < Math.max(maxMs, 10000)) {
    const n = await pg.evaluate(() => ({ items: document.querySelectorAll('a[href],button,input,select').length, text: (document.body?.innerText || '').trim().length })).catch(() => ({ items: 0, text: 0 }));
    if (n.items >= 3 && n.text > 80) break;
    await pg.waitForTimeout(500);
  }
}

// A page that navigates while we read it destroys the evaluation context. Those errors are worth a retry once the page has settled.
const NAV_ERROR = /Execution context was destroyed|no body yet|parameter 1 is not of type 'Node'|most likely because of a navigation|navigation|navigated|Frame was detached|frame got detached|Cannot find context with specified id/i;
const CLOSED_ERROR = /Target closed|Target page, context or browser has been closed/i;
export function isNavError(e, page) {
  const m = String(e?.message ?? e);
  if (NAV_ERROR.test(m)) return true;
  // "Target closed" only counts while the page is still open (a navigation in flight); a closed page is a real failure.
  return CLOSED_ERROR.test(m) && !(typeof page?.isClosed === 'function' && page.isClosed());
}
// Run fn (a snapshot or an evaluate). On a navigation-type error, wait for the page to load and try again, up to `tries` times in all.
export async function retryNav(page, fn, { tries = 3 } = {}) {
  for (let attempt = 1; ; attempt++) {
    try { return await fn(); }
    catch (e) {
      if (attempt >= tries || !isNavError(e, page)) throw e;
      await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(200 * attempt).catch(() => {});
    }
  }
}

// The part of a box (CSS px) that is inside a vw x vh window, or null when none of it is.
export function clampBox(box, vw, vh) {
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite)) return null;
  const x0 = Math.max(0, box.x), y0 = Math.max(0, box.y), x1 = Math.min(vw, box.x + box.w), y1 = Math.min(vh, box.y + box.h);
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: Math.round(x0), y: Math.round(y0), w: Math.max(1, Math.round(x1 - x0)), h: Math.max(1, Math.round(y1 - y0)) };
}
// Why a box is outside the window, in plain words.
export function offscreenWhy(box, vw, vh) {
  if (!box) return 'outside the window';
  if (box.x + box.w <= 0) return `left of the window (x=${box.x}, right edge at ${box.x + box.w})`;
  if (box.y + box.h <= 0) return `above the window (y=${box.y}, bottom edge at ${box.y + box.h})`;
  if (box.y >= vh) return `below the visible window (y=${box.y}, window is ${vh}px tall; reachable by scrolling)`;
  if (box.x >= vw) return `right of the window (x=${box.x}, window is ${vw}px wide)`;
  return 'outside the window';
}
// A flag keeps its box only when some of it is inside the window (clamped to it). Otherwise the box is dropped and the flag says offscreen: true, with offscreenWhy.
// The unclamped rectangle stays in `rect`. At most `cap` boxes per kind are kept on one screen; the rest stay as flags without a box.
export function fitFlagBoxes(flags, viewport, cap = 12) {
  const kept = {};
  return flags.map(f => {
    if (!f.box) return f;
    const { box, ...rest } = f; const b = clampBox(box, viewport.w, viewport.h);
    if (!b) return { ...rest, offscreen: true, offscreenWhy: offscreenWhy(box, viewport.w, viewport.h) };
    kept[f.kind] = (kept[f.kind] || 0) + 1;
    return kept[f.kind] <= cap ? { ...rest, box: b } : rest;
  });
}
// What steps.json records about the element a step acted on: name, kind, and where it was (CSS px in the main window).
export function buildTarget(item) {
  if (!item) return null;
  const b = item.box, ok = !!b && [b.x, b.y, b.w, b.h].every(Number.isFinite);
  return { name: String(item.name ?? '').slice(0, 120), tag: item.tag || '', role: item.role || '', type: item.type || '',
    box: ok ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.w), h: Math.round(b.h) } : null, frame: item.frame || 0 };
}

// Run inside the page. Numbers every visible interactive element and reports layout facts.
export function pageSnapshot(opts = {}) {
  if (!document.body) throw new Error('navigation in progress: the new page has no body yet');
  const vw = window.innerWidth, vh = window.innerHeight;
  const start = opts.start || 0, ox = opts.ox || 0, oy = opts.oy || 0, MVW = opts.vw || vw, MVH = opts.vh || vh;   // iframes: numbering continues, positions are shifted into the main window
  const sel = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=tab],[role=checkbox],[role=menuitem],[role=slider],[role=switch],[role=radio],[role=combobox],[role=option],[role=textbox],[role=spinbutton],[role=menuitemcheckbox],[role=menuitemradio],[role=treeitem],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  const visible = el => {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if ((el.type === 'checkbox' || el.type === 'radio') && (cs.opacity === '0' || r.width < 2 || r.height < 2)) {   // a hidden input drawn as a custom box: look at its label
      const lab = el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`)); if (!lab) return false;
      const lr = lab.getBoundingClientRect(); return lr.width > 0 && lr.height > 0 && getComputedStyle(lab).visibility !== 'hidden' && getComputedStyle(lab).display !== 'none';
    }
    if (el.type === 'range' && cs.opacity === '0' && r.width > 20 && r.height > 8) return cs.visibility !== 'hidden' && cs.display !== 'none';   // a transparent range input laid over a drawn track is the slider
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  const stateOf = el => {
    const a = n => el.getAttribute(n), st = [];
    if (el.type === 'checkbox' || el.type === 'radio') st.push(el.checked ? 'checked' : 'unchecked');
    else if (a('aria-checked') != null) st.push(a('aria-checked') === 'true' ? 'on' : a('aria-checked') === 'mixed' ? 'mixed' : 'off');
    if (a('aria-pressed') != null) st.push(a('aria-pressed') === 'true' ? 'pressed' : 'not pressed');
    if (a('aria-expanded') != null) st.push(a('aria-expanded') === 'true' ? 'expanded' : 'collapsed');
    if (a('aria-selected') === 'true') st.push('selected');
    if (el.disabled || a('aria-disabled') === 'true') st.push('disabled (greyed out)');
    if (el.readOnly || a('aria-readonly') === 'true') st.push('read-only');
    if (el.type === 'range' || a('role') === 'slider') { const v = el.type === 'range' ? el.value : a('aria-valuenow'), mn = el.type === 'range' ? el.min || 0 : a('aria-valuemin'), mx = el.type === 'range' ? el.max || 100 : a('aria-valuemax'); st.push(`slider at ${v ?? '?'} (range ${mn ?? '?'} to ${mx ?? '?'})`); }
    return st.join(', ');
  };
  const deepAll = (root, selector) => { const out = [...root.querySelectorAll(selector)]; for (const el of root.querySelectorAll('*')) if (el.shadowRoot) out.push(...deepAll(el.shadowRoot, selector)); return out; };
  const nameOf = el => {
    const aria = el.getAttribute('aria-label'); if (aria) return aria.trim();
    const root = el.getRootNode();
    if (el.id && root.querySelector) { const l = root.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return l.innerText.trim(); }
    const wrap = el.closest('label'); if (wrap && el.tagName !== 'BUTTON') return wrap.innerText.trim();
    return (el.innerText || el.value || el.placeholder || el.title || '').trim().replace(/\s+/g, ' ');
  };
  // ---- page-check helpers: what a control is called, what is hidden on purpose, what text is really cut ----
  const norm = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const letters = s => /[\p{L}\p{N}]/u.test(s);
  // A short, stable description of where an element sits (its parent and itself, by tag, id and class), so the same element gets the same hint on every screen size.
  const hintOf = el => {
    const one = e => {
      if (!e || e.nodeType !== 1) return '';
      let s = e.localName;
      if (e.id && e.id.length <= 30 && !/\d{3,}/.test(e.id)) return s + '#' + e.id;
      const cl = [...e.classList].filter(c => c.length <= 24 && !/^(css|sc|jsx|svelte|emotion|styled)-|^(is|has|js)-|^(active|open|opened|selected|current|hover|focus|focused|expanded|collapsed|show|shown|visible|hidden|disabled)$|\d{3,}|[a-z]\d.*[a-z]\d/i.test(c)).slice(0, 2);
      return cl.length ? s + '.' + cl.join('.') : s;
    };
    return [one(el.parentElement), one(el)].filter(Boolean).join(' > ').slice(0, 80);
  };
  // Text a CSS ::before / ::after adds (a person reads it, and so does a screen reader).
  const pseudoText = (el, which) => {
    try { const m = (getComputedStyle(el, which).content || '').match(/"(?:[^"\\]|\\.)*"/g); return m ? m.map(x => x.slice(1, -1).replace(/\\(.)/g, '$1')).join('') : ''; } catch { return ''; }
  };
  // The text a control shows or carries: its words, an image's alt, an svg's title, text in a shadow root and in the slots it fills, text a stylesheet adds.
  const collect = (node, acc, depth, force) => {
    if (acc.n > 400 || depth > 14) return;
    const add = t => { t = String(t ?? ''); acc.s += ' ' + t; acc.n += t.length; };
    if (node.nodeType === 3) { add(node.textContent); return; }
    if (node.nodeType !== 1) return;
    const tag = node.localName;
    if (/^(script|style|noscript|template)$/.test(tag)) return;
    if (!(force && depth === 0)) { const cs = getComputedStyle(node); if (cs.display === 'none' || cs.visibility === 'hidden') return; }
    const aria = node.getAttribute('aria-label');
    if (aria && aria.trim() && depth > 0) { add(aria); return; }
    if (tag === 'img') { add(node.getAttribute('alt')); return; }
    if (tag === 'svg') { add(node.getAttribute('aria-label') || node.querySelector(':scope > title')?.textContent || [...node.querySelectorAll('text')].map(t => t.textContent).join(' ')); return; }
    if (tag === 'input') { const t = (node.type || '').toLowerCase(); add(t === 'image' ? node.getAttribute('alt') : /^(button|submit|reset)$/.test(t) ? node.value : ''); return; }
    add(pseudoText(node, '::before'));
    if (tag === 'slot') { const a = node.assignedNodes({ flatten: true }); (a.length ? a : [...node.childNodes]).forEach(c => collect(c, acc, depth + 1)); }
    else if (node.shadowRoot) node.shadowRoot.childNodes.forEach(c => collect(c, acc, depth + 1));
    else node.childNodes.forEach(c => collect(c, acc, depth + 1));
    add(pseudoText(node, '::after'));
  };
  const textOf = (node, force) => { const acc = { s: '', n: 0 }; collect(node, acc, 0, force); return norm(acc.s); };
  // Every text node on the page (shadow roots too) with where it is, built once and only if some control has no name yet.
  let allText = null;
  const pageText = () => allText || (allText = (() => {
    const out = [];
    const walk = root => {
      const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let n; (n = w.nextNode()) && out.length < 6000;) {
        const t = n.textContent.trim(); if (!t) continue;
        const pe = n.parentElement; if (!pe || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(pe.tagName)) continue;
        const rg = document.createRange(); rg.selectNodeContents(n); const q = rg.getBoundingClientRect();
        if (!q.width || !q.height) continue;
        const cs = getComputedStyle(pe); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
        out.push({ t, q, pe });
      }
      for (const e of root.querySelectorAll('*')) if (e.shadowRoot) walk(e.shadowRoot);
    };
    walk(document.body); return out.sort((a, b) => a.q.top - b.q.top);   // sorted by top edge so a box finds its text without scanning everything
  })());
  // Visible words lying wholly inside a box: a label drawn over or beside a control that holds only an image.
  const textOver = (box, el) => {
    const all = pageText(), hits = [];
    let lo = 0, hi = all.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (all[mid].q.top < box.top - 2) lo = mid + 1; else hi = mid; }
    for (let i = lo; i < all.length && all[i].q.top <= box.bottom && hits.length < 6; i++) {
      const { q, pe, t } = all[i];
      if (q.left < box.left - 2 || q.right > box.right + 2 || q.bottom > box.bottom + 2) continue;
      const other = pe.closest(sel);   // words that belong to a different control are that control's name, not this one's
      if (other && other !== el && !el.contains(other) && !other.contains(el)) continue;
      hits.push(t);
    }
    return hits.join(' ');
  };
  // What a control is called, in the order a browser looks: aria-labelledby, aria-label, an image's alt, its label, its content, title, placeholder, then words drawn over it.
  const accName = (el, box) => {
    const tag = el.localName, root = el.getRootNode();
    const lb = el.getAttribute('aria-labelledby'); let badRef = false;
    if (lb) {
      const t = norm(lb.split(/\s+/).map(id => { const t = (root.getElementById ? root.getElementById(id) : null) || document.getElementById(id); return t ? textOf(t, true) : ''; }).join(' '));
      if (letters(t)) return { text: t, from: 'aria-labelledby' }; badRef = true;
    }
    const al = el.getAttribute('aria-label'); if (al && letters(al)) return { text: norm(al), from: 'aria-label' };
    if (tag === 'img' || tag === 'area' || (tag === 'input' && el.type === 'image')) { const alt = el.getAttribute('alt'); if (alt && letters(alt)) return { text: norm(alt), from: 'image alt' }; }
    const lab = el.labels && [...el.labels].map(l => textOf(l, true)).join(' '); if (lab && letters(lab)) return { text: norm(lab), from: 'label' };
    const own = textOf(el, true); if (letters(own)) return { text: own, from: 'text' };
    for (const a of ['title', 'placeholder']) { const v = el.getAttribute(a); if (v && letters(v)) return { text: norm(v), from: a }; }
    const over = box ? textOver(box, el) : ''; if (letters(over)) return { text: norm(over), from: 'visible text over it' };
    return { text: '', from: '', badRef, symbols: own && !letters(own) ? own.slice(0, 12) : '' };
  };
  // Why there is no name, in the words of what was looked for.
  const whyUnnamed = (el, an) => {
    const tag = el.localName, field = /^(input|textarea|select)$/.test(tag), bits = [];
    bits.push(an.symbols ? `text is only symbols (${an.symbols})` : field ? 'no label' : 'no text');
    bits.push('no aria-label');
    if (an.badRef) bits.push('aria-labelledby points to nothing readable');
    if (field) bits.push('no placeholder');
    bits.push('no title');
    if (tag === 'img' || tag === 'area' || el.type === 'image') bits.push(el.hasAttribute('alt') ? 'empty alt' : 'no alt');
    else if (el.querySelector('img')) bits.push('image inside has no alt');
    if (tag === 'svg' || el.querySelector('svg')) bits.push('no svg title');
    return bits.join(', ');
  };
  // Text a person cannot see on purpose: screen-reader-only styles, image-replacement text, a clipped 1px box.
  const hiddenStyle = (cs, r, self) => {
    const c = (cs.clip || '').replace(/[\s,]+/g, ' ').replace(/px/g, '');
    if (/^rect\((0|1) \1 \1 \1\)$/.test(c) || /^inset\((50|100)%/.test(cs.clipPath || '') || (r.width <= 2 && r.height <= 2 && cs.overflow !== 'visible')) return true;
    // font-size:0 is also a layout trick on wrappers, so it only counts on the element itself
    return self && (parseFloat(cs.fontSize) === 0 || parseFloat(cs.textIndent) <= -500);
  };
  const hiddenOnPurpose = el => { for (let e = el, k = 0; e && k < 5 && e !== document.body; e = e.parentElement, k++) if (hiddenStyle(getComputedStyle(e), e.getBoundingClientRect(), e === el)) return true; return false; };
  const skipLike = (el, name) => (el.localName === 'a' && (el.getAttribute('href') || '').startsWith('#')) || /^\s*(skip|jump)\b|^\s*go to (the )?(main|content)/i.test(name);
  // Controls placed outside the window on purpose are not layout problems: a screen-reader-only control, a skip link parked off-screen, anything parked far away (left:-9999px).
  const helperOf = (el, box, name) => {
    const R = box.right + ox + window.scrollX, B = box.bottom + oy + window.scrollY, parked = R <= 0 || B <= 0;
    if (hiddenOnPurpose(el)) return 'hidden on purpose (screen-reader-only or clipped to nothing)';
    if (parked && skipLike(el, name)) return 'skip link parked off-screen';
    if (R <= -500 || B <= -500) return 'parked far off-screen';
    return '';
  };
  // The open dialog (if any): its controls are what the person is working with, even those below its fold.
  const dlgCands = [...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open],[class*=modal i]')].filter(e => { const r = e.getBoundingClientRect(); return r.width > 150 && r.height > 100 && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none' && r.width * r.height < vw * vh * 0.97; });
  const dlg = dlgCands.reverse().find(e => !dlgCands.some(o => o !== e && e.contains(o))) || dlgCands[0] || null;
  let els = deepAll(document, sel).filter(visible);
  // Clickable things without a role (cards, custom buttons): outermost element showing a pointer cursor.
  const have = new Set(els);
  const pointers = deepAll(document, 'div,span,li,img,svg,td,section,article').slice(0, 3000).filter(el => !have.has(el) && !el.closest(sel) && visible(el) && getComputedStyle(el).cursor === 'pointer' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')).slice(0, 80);
  els = els.concat(pointers);
  let n = start;
  const items = els.map(el => {
    const lab = (el.type === 'checkbox' || el.type === 'radio') ? (el.closest('label') || (el.id && document.querySelector(`label[for="${CSS.escape(el.id)}"]`))) : null;
    const hid = !!lab && (getComputedStyle(el).opacity === '0' || el.getBoundingClientRect().width < 2);   // the real input is invisible: act on its label
    const host = hid ? lab : el; host.setAttribute('data-sw', String(++n));
    const r = host.getBoundingClientRect();
    const tr = lab ? lab.getBoundingClientRect() : r;
    const inView = r.top >= 0 && r.left >= 0 && r.bottom <= vh && r.right <= vw;
    let covered = false;
    if (inView) { try { const top = (el.getRootNode().elementFromPoint ? el.getRootNode() : document).elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); covered = !!top && !(top === el || el.contains(top) || top.contains(el)); } catch {} }
    const nm = nameOf(el);
    let hasName = letters(nm), found = null, why = '';
    // The visible name can live where the plain text read misses it (image alt, aria-labelledby, svg title, slotted or shadow text): look there before calling a control unnamed.
    if (!hasName) { const an = accName(el, r); if (letters(an.text)) { hasName = true; found = an; } else why = whyUnnamed(el, an); }
    // Only a control that could be flagged needs the check for being hidden on purpose.
    const helper = (!hasName || r.right + ox > MVW + 1 || r.top + oy >= MVH || r.right + ox <= 0 || r.bottom + oy <= 0 || Math.min(tr.width, tr.height) < 24) ? helperOf(el, r, found?.text || nm) : '';
    return {
      id: n, inDialog: !!dlg && dlg.contains(el), tag: el.tagName.toLowerCase(), target: { w: Math.round(tr.width), h: Math.round(tr.height) }, type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '', name: nm.slice(0, 120),
      near: [...(el.parentElement?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').slice(0, 40),
      hasName, ...(found ? { nameFrom: found.from, accName: found.text.slice(0, 120) } : {}), ...(why ? { nameWhy: why } : {}), ...(helper ? { helper } : {}),
      hint: hintOf(el), placeholder: el.getAttribute('placeholder') || '',
      value: (el.value ?? '').toString().slice(0, 60), state: stateOf(el),
      box: { x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height) },
      inView: inView && r.top + oy >= 0 && r.left + ox >= 0 && r.bottom + oy <= MVH && r.right + ox <= MVW, covered,
      autocomplete: el.getAttribute('autocomplete') || '', idAttr: el.id || '', nameAttr: el.getAttribute('name') || '',
      belowFold: r.top + oy >= MVH, offRight: r.right + ox > MVW + 1,
      primary: /(^|\s)(primary|d-btn--primary)(\s|$)/.test(el.className || '') || el.getAttribute('type') === 'submit',
      clipped: el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible',
    };
  });
  // Text that is really cut off: a box that clips (overflow hidden or clip) holding text that runs past its edge, with part of it still showing.
  // Overflow that only comes from something else in the box, hidden text, a scroll area, or a title/aria-label that gives the whole text, is not cut-off text.
  const cuts = [], cutSeen = new Set(), skipText = /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/;
  for (const host of deepAll(document.body, '*')) {
    if (cuts.length >= 60) break;
    const cs = getComputedStyle(host), clipX = /^(hidden|clip)$/.test(cs.overflowX), clipY = /^(hidden|clip)$/.test(cs.overflowY);
    if (!clipX && !clipY) continue;
    if (!((clipX && host.scrollWidth > host.clientWidth + 1) || (clipY && host.scrollHeight > host.clientHeight + 1))) continue;
    const r = host.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || !visible(host)) continue;
    const bw = k => parseFloat(cs['border' + k + 'Width']) || 0, ell = /ellipsis/.test(cs.textOverflow), pd = k => ell ? parseFloat(cs['padding' + k]) || 0 : 0;
    const cr = { l: r.left + bw('Left') + pd('Left'), t: r.top + bw('Top'), r: r.right - bw('Right') - pd('Right'), b: r.bottom - bw('Bottom') };
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT); let seen = 0;
    for (let node; (node = walker.nextNode()) && seen < 80;) {
      const full = norm(node.textContent); if (!full || cutSeen.has(node)) continue;
      const pe = node.parentElement; if (!pe || skipText.test(pe.tagName)) continue;
      seen++;
      let hidden = false;
      for (let e = pe; e; e = e.parentElement) { const ecs = getComputedStyle(e); if (ecs.display === 'none' || ecs.visibility === 'hidden' || hiddenStyle(ecs, e.getBoundingClientRect(), e === pe)) { hidden = true; break; } if (e === host) break; }
      if (hidden) continue;
      const rg = document.createRange(); rg.selectNodeContents(node);
      const lines = [...rg.getClientRects()].filter(q => q.width > 0 && q.height > 0); if (!lines.length) continue;
      const cutX = clipX && lines.some(q => (q.left < cr.r - 1 && q.right > cr.r + 1.5) || (q.right > cr.l + 1 && q.left < cr.l - 1.5));
      const inside = lines.filter(q => q.top < cr.b - 1 && q.bottom > cr.t + 1);   // lines at least partly inside the box vertically
      const cutY = clipY && inside.length > 0 && (lines.some(q => q.top >= cr.b - 1) || inside.some(q => q.bottom - cr.b > Math.max(2, q.height * 0.3) || cr.t - q.top > Math.max(2, q.height * 0.3)));
      if (!cutX && !cutY) continue;
      let exposed = false;   // a title or aria-label that holds the whole text lets people read it
      const low = full.toLowerCase();
      for (let e = pe, k = 0, up = 0; e && k < 12 && e !== document.body; e = e.parentElement, k++) {
        if ([e.getAttribute('title'), e.getAttribute('aria-label')].some(v => v && norm(v).toLowerCase().includes(low))) { exposed = true; break; }
        if ((e === host || up) && ++up > 3) break;   // the text, up to the clipping box, and two levels above it
      }
      if (exposed) continue;
      cutSeen.add(node);
      cuts.push({ text: full.slice(0, 60), box: { x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height) }, hint: hintOf(host), how: cutX ? (ell ? 'ellipsis' : 'wider') : 'lines' });
      break;   // one flag per clipping box
    }
  }
  const clippedText = cuts.map(c => c.text), clippedBoxes = cuts.map(c => c.box), clippedHints = cuts.map(c => c.hint), clippedHow = cuts.map(c => c.how);
  const overlays = [...document.querySelectorAll('[role=dialog],.modal,[aria-modal=true]')].filter(visible)
    .map(el => { const r = el.getBoundingClientRect(); return { text: (el.innerText || '').trim().slice(0, 40), top: Math.round(r.top), bottom: Math.round(r.bottom), taller: r.height > vh }; });
  // Text that is inside the window right now: what the screenshot shows.
  const parts = []; let lastParent = null;
  // Visible text lines (CSS px, main window), one entry per text node and line, clamped to the window. Capped at 600.
  const textRects = [];
  const addLine = (t, left, top, right, bottom) => {
    t = t.replace(/\s+/g, ' ').trim(); if (!t || textRects.length >= 600) return;
    const x0 = Math.max(0, left + ox), y0 = Math.max(0, top + oy), x1 = Math.min(MVW, right + ox), y1 = Math.min(MVH, bottom + oy);
    if (x1 <= x0 || y1 <= y0) return;
    textRects.push({ t: t.slice(0, 120), x: Math.round(x0), y: Math.round(y0), w: Math.max(1, Math.round(x1 - x0)), h: Math.max(1, Math.round(y1 - y0)) });
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const t = node.textContent.trim(); if (!t) continue;
    const pe = node.parentElement; if (!pe || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(pe.tagName)) continue;
    const rg = document.createRange(); rg.selectNodeContents(node); const rr = rg.getBoundingClientRect();
    if (rr.width === 0 || rr.height === 0 || rr.bottom < 0 || rr.top > vh || rr.right < 0 || rr.left > vw) continue;
    const cs = getComputedStyle(pe); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    { const cx = Math.min(vw - 1, Math.max(0, rr.left + Math.min(rr.width / 2, 40))), cy = Math.min(vh - 1, Math.max(0, rr.top + rr.height / 2)); const top = document.elementFromPoint(cx, cy); if (top && !(pe.contains(top) || top.contains(pe))) continue; }   // behind a dialog or scrim: not readable
    parts.push((lastParent && lastParent !== pe ? '\n' : ' ') + t); lastParent = pe;
    if (textRects.length >= 600) continue;
    if ([...rg.getClientRects()].filter(q => q.width > 0 && q.height > 0).length <= 1) addLine(t, rr.left, rr.top, rr.right, rr.bottom);
    else {   // wrapped over several lines: measure word by word and join the words that share a line
      const raw = node.textContent, re = /\S+/g; let m, cur = null;
      while ((m = re.exec(raw))) {
        const w = document.createRange(); w.setStart(node, m.index); w.setEnd(node, m.index + m[0].length);
        const q = w.getBoundingClientRect(); if (!q.width || !q.height) continue;
        if (q.top > vh) break;
        if (cur && Math.abs(q.top - cur.top) < Math.max(4, cur.h / 2)) { cur.t += ' ' + m[0]; cur.left = Math.min(cur.left, q.left); cur.right = Math.max(cur.right, q.right); cur.bottom = Math.max(cur.bottom, q.bottom); cur.top = Math.min(cur.top, q.top); cur.h = cur.bottom - cur.top; }
        else { if (cur) addLine(cur.t, cur.left, cur.top, cur.right, cur.bottom); cur = { t: m[0], left: q.left, top: q.top, right: q.right, bottom: q.bottom, h: q.height }; }
      }
      if (cur) addLine(cur.t, cur.left, cur.top, cur.right, cur.bottom);
    }
  }
  return {
    splash: (() => {   // an opaque full-window layer with nothing to use in it (a loading splash) over the page
      let e = document.elementFromPoint(vw / 2, vh / 2);
      for (; e && e !== document.body && e !== document.documentElement; e = e.parentElement) {
        const cs = getComputedStyle(e), r = e.getBoundingClientRect();
        if ((cs.position === 'fixed' || cs.position === 'absolute') && r.width >= vw * 0.9 && r.height >= vh * 0.9) {
          const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/); const alpha = m ? (m[1].split(',')[3] === undefined ? 1 : Number(m[1].split(',')[3])) : 0;
          return (alpha >= 0.9 || cs.backgroundImage !== 'none') && !e.querySelector(sel) && !e.matches('[role=dialog],[role=alertdialog],[aria-modal=true],dialog');
        }
      }
      return false;
    })(),
    viewport: { w: vw, h: vh }, scrollY: Math.round(window.scrollY),
    scrollW: document.documentElement.scrollWidth, scrollH: document.documentElement.scrollHeight,
    hScroll: document.documentElement.scrollWidth > vw + 1,
    innerScrollers: [...document.querySelectorAll('body *')].filter(e => e.scrollWidth > e.clientWidth + 1 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowX) && visible(e)).length,
    scrollAreas: [...document.querySelectorAll('body *')].filter(e => e.scrollHeight > e.clientHeight + 24 && ['auto', 'scroll'].includes(getComputedStyle(e).overflowY) && visible(e) && e.clientHeight > 80).map(e => { const r = e.getBoundingClientRect(); return { label: (e.getAttribute('aria-label') || e.getAttribute('role') || (e.innerText || '').trim().split('\n')[0] || e.tagName).slice(0, 40), moreBelow: Math.round(e.scrollHeight - e.clientHeight - e.scrollTop), moreAbove: Math.round(e.scrollTop), x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height) }; }).filter(a => a.moreBelow > 24 || a.moreAbove > 24).slice(0, 5),
    items, clippedText, clippedBoxes, clippedHints, clippedHow, overlays, textRects, dpr: window.devicePixelRatio,
    text: document.body.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 6000),
    viewText: parts.join('').replace(/[ \t]+\n/g, '\n').trim().slice(0, 3000),
  };
}

// A stable identity for a flag: kind, the label it is about (lower case, words only), and a hint of where the element sits.
// The same problem on another screen or at another size gets the same key, so a report can count distinct flags instead of flags x screens x sizes.
export const normLabel = s => String(s ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60);
export const flagKey = (kind, label = '', hint = '') => [kind, normLabel(label), String(hint ?? '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80)].join('|');

// Code checks only. Findings are facts about the page, not opinions.
// Every flag has a `key` (see flagKey). A flag about an element also has `label` (what it is called, or its tag), `rect` (where it is, CSS px in the window, not clamped) and `why`
// (what was looked for or what is wrong, in plain words). Controls that are off-screen on purpose (skip links, screen-reader-only text, parked far away) are never flagged.
export function layoutFlags(snap, size) {
  const flags = [];
  const add = (kind, detail, box, extra = {}) => {
    const { label = '', hint = '', ...rest } = extra;
    flags.push({ kind, detail, ...(rest.why ? { why: rest.why } : {}), ...(box ? { label: label || '', rect: box } : label ? { label } : {}), key: flagKey(kind, label, hint), ...(box ? { box } : {}) });
  };
  if (snap.hScroll) add('horizontal-scroll', `page is ${snap.scrollW}px wide in a ${snap.viewport.w}px window`, null, { why: `the page is ${snap.scrollW}px wide, the window ${snap.viewport.w}px` });
  else if (snap.innerScrollers) add('inner-horizontal-scroll', `${snap.innerScrollers} area(s) scroll sideways inside the page`, null, { why: `${snap.innerScrollers} area(s) are wider than their box and scroll sideways` });
  for (const it of snap.items) {
    if (it.helper) continue;   // hidden on purpose: a skip link, screen-reader-only text, something parked far off-screen
    const label = it.name || it.accName || it.tag, hint = it.hint || it.tag;
    if (it.offRight) add('control-off-screen-right', `"${it.name || it.tag}" extends past the right edge`, it.box, { label, hint, why: `right edge at x=${it.box.x + it.box.w}, window is ${snap.viewport.w}px wide` });
    if (it.primary && it.belowFold) add('primary-below-fold', `"${it.name}" starts at y=${it.box.y}, window is ${snap.viewport.h}px tall`, it.box, { label, hint, why: `main action starts at y=${it.box.y}, below the ${snap.viewport.h}px window` });
    if (!it.hasName) add('control-without-name', `${it.tag} "${it.name}" at (${it.box.x},${it.box.y}) has no text name (icon only or empty)`, it.box, { label: it.tag, hint, why: it.nameWhy || 'no text, no aria-label, no title' });
    if (size.touch && (it.target.w < 24 || it.target.h < 24)) add('small-touch-target', `"${it.name}" is ${it.target.w}x${it.target.h}px`, it.box, { label, hint, why: `${it.target.w}x${it.target.h}px, under 24x24px on a touch screen` });
  }
  {   // one flag per distinct text; its box is the first copy of that text inside the window (else the first copy, which the sweep marks offscreen)
    const rank = b => b ? (clampBox(b, snap.viewport.w, snap.viewport.h) ? 2 : 1) : 0, at = new Map();
    (snap.clippedText || []).forEach((t, i) => { const b = snap.clippedBoxes?.[i] || null; if (!at.has(t) || rank(b) > rank(at.get(t).b)) at.set(t, { b, hint: snap.clippedHints?.[i] || '', how: snap.clippedHow?.[i] || '' }); });
    const WHY = { ellipsis: 'text is longer than its box and ends in an ellipsis; no title or aria-label holds the full text', wider: 'text runs past the edge of a box that hides overflow; no title or aria-label holds the full text', lines: 'more lines of text than the box shows; no title or aria-label holds the full text' };
    for (const [t, v] of at) add('clipped-text', `"${t}" is cut off with no tooltip`, v.b, { label: t, hint: v.hint, why: WHY[v.how] || 'text is cut by its box; no title or aria-label holds the full text' });
  }
  for (const o of snap.overlays) if (o.taller) add('dialog-taller-than-window', `dialog "${o.text}" is taller than the ${snap.viewport.h}px window`, null, { label: o.text, why: `the dialog is taller than the ${snap.viewport.h}px window` });
  return flags;
}

// ---- window sizes: what the browser really gave us ----
// The size a preset asks for, in CSS px at a zoom (what openContext opens).
export const requestedViewport = (size, zoom = 1) => ({ w: Math.round(size.width / zoom), h: Math.round(size.height / zoom) });
// True when the window the browser gave differs from the one asked for by more than 5% in width or height.
export function viewportClamped(requested, achieved, tol = 0.05) {
  if (!requested || !achieved || ![requested.w, requested.h, achieved.w, achieved.h].every(Number.isFinite)) return false;
  return Math.abs(achieved.w - requested.w) > requested.w * tol || Math.abs(achieved.h - requested.h) > requested.h * tol;
}
// A saved browser profile runs headless unless the adapter says headless: false or the batch found that the site blocks headless (SUI_FORCE_VISIBLE); a visible window is held to the screen. Headless sizes are emulated and exact.
export const isVisibleAdapter = cfg => !!cfg?.profile && (!!process.env.SUI_FORCE_VISIBLE || cfg.headless === false);
// With a visible window, a size that was clamped to the screen can give exactly the window an earlier size gave. Returns the name of that earlier size, else null.
// `seen` lists the cells actually captured ({ size, zoom, viewport, dpr }); `cell` is the new one ({ zoom, viewport, dpr, windowClamped }).
export function sameCapture(seen, cell, { visible } = {}) {
  if (!visible || !cell?.windowClamped || !cell.viewport) return null;
  const m = (seen || []).find(s => s.zoom === cell.zoom && s.viewport && Math.abs(s.viewport.w - cell.viewport.w) <= 2 && Math.abs(s.viewport.h - cell.viewport.h) <= 2 && (s.dpr ?? null) === (cell.dpr ?? null));
  return m ? m.size : null;
}

// The page and every visible iframe (cookie and consent managers, embedded forms) as one list of controls.
// Control ids continue across frames; each item says which frame it is in (0 = the page itself).
export async function snapshotAll(page) {
  // A page that navigates while it is being read (a redirect, a late reload) is read again once it has settled.
  const main = await retryNav(page, () => page.evaluate(pageSnapshot, {}));
  main.frames = [page.mainFrame()];
  for (const fr of page.frames()) {
    if (fr === page.mainFrame()) continue;
    let box; try { box = await (await fr.frameElement()).boundingBox(); } catch { continue; }
    if (!box || box.width < 30 || box.height < 30 || box.x > main.viewport.w || box.y > main.viewport.h || box.x + box.width < 0 || box.y + box.height < 0) continue;
    let sub; try { sub = await retryNav(page, () => fr.evaluate(pageSnapshot, { start: main.items.length, ox: box.x, oy: box.y, vw: main.viewport.w, vh: main.viewport.h })); } catch { continue; }
    if (!sub.items.length && !sub.viewText) continue;
    main.frames.push(fr); const idx = main.frames.length - 1;
    for (const i of sub.items) i.frame = idx;
    main.items = main.items.concat(sub.items);
    main.viewText = (main.viewText + '\n' + sub.viewText).trim(); main.text = (main.text + '\n' + sub.text).slice(0, 6000);
    main.textRects = main.textRects.concat(sub.textRects || []).slice(0, 600);
  }
  for (const i of main.items) i.frame = i.frame || 0;
  return main;
}

// Which sites a run may navigate to. Even with "*", only web pages and never the local network, unless the adapter lists that host by name.
export const isPrivateHost = h => /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(h) || /^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0$|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '::1' || /^(fc|fd|fe80)/i.test(h);
export function navDecision(allowed, url) {
  if (url.startsWith('about:')) return { ok: true };
  let u; try { u = new URL(url); } catch { return { ok: false, blocked: 'unreadable address' }; }
  const host = u.hostname.replace(/^\[|\]$/g, ''), web = u.protocol === 'http:' || u.protocol === 'https:';
  return { ok: web && (allowed.has(host) || (allowed.has('*') && !isPrivateHost(host))), blocked: web ? host : u.protocol };
}

// Wait (default up to 15 s, SUI_LOAD_WAIT_MS overrides) until a page shows something a person could use, so a loading splash is never photographed.
export async function waitUntilLoaded(page, snapshot, maxMs = Number(process.env.SUI_LOAD_WAIT_MS) || 15000) {
  const sparse = s => s.items.length < 3 && s.viewText.length < 200;
  // The app can already be in the page but hidden behind a splash: a rich page that photographs as almost blank is not loaded yet.
  const hidden = async s => {
    if (s.splash) return true;   // the app is in the page but a splash layer covers it
    if (s.items.length < 30) return false;
    try { const b = await page.screenshot(); return b.length / (b.readUInt32BE(16) * b.readUInt32BE(20)) < 0.012; } catch { return false; }   // a rich page that photographs as almost blank
  };
  let snap = await snapshot(); const t0 = Date.now();
  while ((sparse(snap) || await hidden(snap)) && Date.now() - t0 < maxMs) { await page.waitForTimeout(500); snap = await snapshot(); }
  return { snap, loaded: !sparse(snap) && !(await hidden(snap)) };
}

// Scroll the way a person would: with the pointer over the open dialog if there is one (otherwise the middle of the window),
// then report what actually moved, so "nothing more to see" can be told apart from "scrolled the wrong thing".
export async function scrollLikeAPerson(page, dx, dy) {
  const at = await retryNav(page, () => page.evaluate(() => {
    const vw = innerWidth, vh = innerHeight;
    const vis = e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 80 && r.height > 80 && cs.visibility !== 'hidden' && cs.display !== 'none' && r.bottom > 0 && r.right > 0 && r.top < vh && r.left < vw; };
    const dlgs = [...document.querySelectorAll('[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open],[class*=modal i],[class*=dialog i],[class*=drawer i],[class*=popover i]')].filter(vis)
      .filter(e => { const r = e.getBoundingClientRect(); return r.width * r.height < vw * vh * 0.97; });
    // the last one in document order that holds scrollable content, else the last visible one
    const scrolls = e => [e, ...e.querySelectorAll('*')].some(x => x.scrollHeight > x.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(x).overflowY));
    const d = [...dlgs].reverse().find(scrolls) || dlgs[dlgs.length - 1];
    const r = d ? d.getBoundingClientRect() : null;
    const x = r ? Math.min(vw - 5, Math.max(5, r.left + r.width / 2)) : vw / 2, y = r ? Math.min(vh - 5, Math.max(5, r.top + r.height / 2)) : vh / 2;
    return { x, y, inDialog: !!d };
  }));
  const measure = () => retryNav(page, () => page.evaluate(([x, y]) => {
    const out = []; let e = document.elementFromPoint(x, y);
    while (e && e !== document.documentElement && e !== document.body) { out.push(Math.round(e.scrollTop) + ',' + Math.round(e.scrollLeft)); e = e.parentElement; }
    return out.join(';') + '|' + Math.round(scrollY) + ',' + Math.round(scrollX);
  }, [at.x, at.y]));
  const before = await measure();
  await page.mouse.move(at.x, at.y); await page.mouse.wheel(dx, dy); await page.waitForTimeout(350);
  const after = await measure();
  if (before === after) return 'scrolled, but nothing moved (this is as far as it goes in that direction)';
  const [e0, w0] = before.split('|'), [e1, w1] = after.split('|');
  return e0 !== e1 ? (at.inDialog ? 'scrolled the open dialog' : 'scrolled a list on the page') : 'scrolled the page' + (at.inDialog ? ' behind the open dialog (the dialog itself did not move)' : '');
}
