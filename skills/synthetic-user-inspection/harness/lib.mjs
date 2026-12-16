// Shared helpers: viewports, browser launch, element map, layout checks.
import { chromium, webkit } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Wording of human checks (captchas, bot screens). Matching one means: stop and let a person handle it, never the persona.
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
    const headless = browserCfg.headless ?? false;
    // A visible window is for a person: use its real size (window = preset plus the browser's own toolbar), never an emulated size that can disagree with it.
    const context = await launchPersistent(dir, { ...(browserCfg.channel ? { channel: browserCfg.channel } : {}), headless, locale: 'en-GB',
      ...(headless ? { viewport, deviceScaleFactor: size.dpr * zoom, hasTouch: !!size.touch } : { viewport: null, args: [`--window-size=${Math.round(size.width / zoom)},${Math.round(size.height / zoom) + 90}`, '--window-position=0,0'] }) });
    return { browser: { close: () => context.close() }, context, engine: 'chromium (saved profile)' };
  }
  let browser, engine; const mobileEmulation = !!size.touch;
  if (size.engine === 'webkit') {
    try { browser = await webkit.launch(); engine = 'webkit'; }
    catch { browser = await launchChromium(); engine = 'chromium (WebKit not installed, mobile emulation)'; }
  } else { browser = await launchChromium(); engine = 'chromium'; }
  const context = await browser.newContext({ locale: 'en-GB', viewport, deviceScaleFactor: size.dpr * zoom, hasTouch: !!size.touch, isMobile: mobileEmulation });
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
// A flag keeps its box only when some of it is inside the window (clamped to it). Otherwise the box is dropped and the flag says offscreen: true.
// At most `cap` boxes per kind are kept on one screen; the rest stay as flags without a box.
export function fitFlagBoxes(flags, viewport, cap = 12) {
  const kept = {};
  return flags.map(f => {
    if (!f.box) return f;
    const { box, ...rest } = f; const b = clampBox(box, viewport.w, viewport.h);
    if (!b) return { ...rest, offscreen: true };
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
    return {
      id: n, inDialog: !!dlg && dlg.contains(el), tag: el.tagName.toLowerCase(), target: { w: Math.round(tr.width), h: Math.round(tr.height) }, type: el.getAttribute('type') || '',
      role: el.getAttribute('role') || '', name: nameOf(el).slice(0, 120),
      near: [...(el.parentElement?.childNodes || [])].filter(n => n.nodeType === 3).map(n => n.textContent.trim()).join(' ').slice(0, 40),
      hasName: /[\p{L}\p{N}]/u.test(nameOf(el)), placeholder: el.getAttribute('placeholder') || '',
      value: (el.value ?? '').toString().slice(0, 60), state: stateOf(el),
      box: { x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height) },
      inView: inView && r.top + oy >= 0 && r.left + ox >= 0 && r.bottom + oy <= MVH && r.right + ox <= MVW, covered,
      belowFold: r.top + oy >= MVH, offRight: r.right + ox > MVW + 1,
      primary: /(^|\s)(primary|d-btn--primary)(\s|$)/.test(el.className || '') || el.getAttribute('type') === 'submit',
      clipped: el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible',
    };
  });
  const clippedEls = [...document.querySelectorAll('body *')].filter(el => {
    if (!el.childNodes.length || !visible(el)) return false;
    const hasText = [...el.childNodes].some(c => c.nodeType === 3 && c.textContent.trim());
    if (!hasText) return false;
    const cs = getComputedStyle(el);
    return el.scrollWidth > el.clientWidth + 1 && (cs.overflow !== 'visible' || cs.textOverflow === 'ellipsis') && !el.title;
  });
  const clippedText = clippedEls.map(el => (el.innerText || '').trim().slice(0, 60));
  // Same order as clippedText: where each cut-off element is in the main window.
  const clippedBoxes = clippedEls.map(el => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x + ox), y: Math.round(r.y + oy), w: Math.round(r.width), h: Math.round(r.height) }; });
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
    items, clippedText, clippedBoxes, overlays, textRects, dpr: window.devicePixelRatio,
    text: document.body.innerText.replace(/\n{3,}/g, '\n\n').slice(0, 6000),
    viewText: parts.join('').replace(/[ \t]+\n/g, '\n').trim().slice(0, 3000),
  };
}

// Code checks only. Findings are facts about the page, not opinions.
export function layoutFlags(snap, size) {
  const flags = [];
  const add = (kind, detail, box) => flags.push({ kind, detail, ...(box ? { box } : {}) });
  if (snap.hScroll) add('horizontal-scroll', `page is ${snap.scrollW}px wide in a ${snap.viewport.w}px window`);
  else if (snap.innerScrollers) add('inner-horizontal-scroll', `${snap.innerScrollers} area(s) scroll sideways inside the page`);
  for (const it of snap.items) {
    if (it.offRight) add('control-off-screen-right', `"${it.name || it.tag}" extends past the right edge`, it.box);
    if (it.primary && it.belowFold) add('primary-below-fold', `"${it.name}" starts at y=${it.box.y}, window is ${snap.viewport.h}px tall`, it.box);
    if (!it.hasName) add('control-without-name', `${it.tag} "${it.name}" at (${it.box.x},${it.box.y}) has no text name (icon only or empty)`, it.box);
    if (size.touch && (it.target.w < 24 || it.target.h < 24)) add('small-touch-target', `"${it.name}" is ${it.target.w}x${it.target.h}px`, it.box);
  }
  {   // one flag per distinct text; its box is the first copy of that text inside the window (else the first copy, which the sweep marks offscreen)
    const rank = b => b ? (clampBox(b, snap.viewport.w, snap.viewport.h) ? 2 : 1) : 0, at = new Map();
    (snap.clippedText || []).forEach((t, i) => { const b = snap.clippedBoxes?.[i] || null; if (!at.has(t) || rank(b) > rank(at.get(t))) at.set(t, b); });
    for (const [t, b] of at) add('clipped-text', `"${t}" is cut off with no tooltip`, b);
  }
  for (const o of snap.overlays) if (o.taller) add('dialog-taller-than-window', `dialog "${o.text}" is taller than the ${snap.viewport.h}px window`);
  return flags;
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
