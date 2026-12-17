// Size-check flags: names, cut-off text, skip links and other off-screen helpers, window clamping, flag keys. No model.
import os from 'node:os';
import { pathToFileURL } from 'node:url';

export default async function ({ check, run, here, fs, path }) {
  const lib = await import(path.join(here, 'lib.mjs'));
  const { pageSnapshot, layoutFlags, fitFlagBoxes, flagKey, normLabel, offscreenWhy, requestedViewport, viewportClamped, isVisibleAdapter, sameCapture, launchChromium } = lib;
  const fx = path.join(here, '../fixtures/pagechecks');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-pagechecks-'));
  let browser;
  try {
    browser = await launchChromium();
    const open = async (file, vw = 900, vh = 600) => { const pg = await browser.newPage({ viewport: { width: vw, height: vh } }); await pg.goto(pathToFileURL(path.join(fx, file)).href); return pg; };
    const read = async (pg, touch = false) => { const snap = await pg.evaluate(pageSnapshot); return { snap, flags: fitFlagBoxes(layoutFlags(snap, { touch }), snap.viewport) }; };
    const item = (snap, id) => snap.items.find(i => (i.hint || '').endsWith('#' + id));
    const flag = (flags, kind, id) => flags.find(f => f.kind === kind && (f.key || '').split('|')[2].endsWith('#' + id));

    // ---- 1. control names ----
    {
      const pg = await open('names.html'); const { snap, flags } = await read(pg);
      const named = (id, from) => { const it = item(snap, id); return !!it && it.hasName && !flag(flags, 'control-without-name', id) && (!from || it.nameFrom === from); };
      check('a control named only by an image alt is named (the floating launcher shape)', named('launcher-img', 'image alt'));
      check('a control named by aria-labelledby is named', named('labelledby', 'aria-labelledby'));
      check('a button whose only name is an svg title is named', named('svgtitle'));
      check('a button with an aria-label is named', named('arialabel'));
      check('a button holding an image with alt text is named', named('imgalt'));
      check('a floating button with visible text inside it is named', named('overlay-launcher'));
      check('text a stylesheet adds (::after content) counts as a name', named('pseudo'));
      check('text in a slot filled from the page counts as a name (shadow root)', named('slotted'));
      check('words drawn over an image-only control name it', named('over-img', 'visible text over it'));
      const icon = flag(flags, 'control-without-name', 'icon-only'), deco = flag(flags, 'control-without-name', 'decorative'), sym = flag(flags, 'control-without-name', 'symbols');
      check('an icon-only button is still flagged', !!icon);
      check('the flag says why: nothing was found in text, aria-label, title or svg title', !!icon && /no text/.test(icon.why) && /no aria-label/.test(icon.why) && /no title/.test(icon.why) && /no svg title/.test(icon.why));
      check('an image with an empty alt and no other name is flagged, and says so', !!deco && /empty alt/.test(deco.why));
      check('a button with only a symbol is flagged, and says so', !!sym && /only symbols/.test(sym.why));
      check('exactly the three unnamed controls are flagged', flags.filter(f => f.kind === 'control-without-name').length === 3);
      check('an element flag carries a label, a rect, a why and a key', flags.every(f => f.key && f.why && (f.rect ? f.label !== undefined && [f.rect.x, f.rect.y, f.rect.w, f.rect.h].every(Number.isFinite) : true)) && flags.filter(f => f.rect).length === 3);
      await pg.close();
    }

    // ---- 2. cut-off text ----
    {
      const pg = await open('clip.html'); const { snap, flags } = await read(pg);
      const cut = flags.filter(f => f.kind === 'clipped-text'), by = id => flag(cut, 'clipped-text', id);
      check('text cut with an ellipsis is flagged', !!by('real'));
      check('text cut by a line limit is flagged', !!by('clamp') && /lines/.test(by('clamp').why));
      check('text in an inner span cut by an outer box is flagged', !!by('inner'));
      check('a title that is not the full text does not excuse the cut', !!by('badtitle'));
      check('exactly the cut texts are flagged, nothing else', cut.length === 5);
      for (const id of ['fits', 'social', 'replaced', 'sronly', 'titled', 'labelled', 'scroller', 'collapsed']) check(`not cut: #${id}`, !by(id));
      const real = by('real');
      check('a cut-off flag has the text as its label and the box as its rect', !!real && real.label === 'Departure airport and terminal' && real.rect && real.rect.w === 80 && real.rect.x === 20 && real.box && real.box.x === 20);
      check('a cut-off flag says why', !!real && /ellipsis/.test(real.why) && /title or aria-label/.test(real.why));
      const off = by('offcut');
      check('cut-off text outside the window keeps its rect, loses its box, and says why', !!off && off.offscreen === true && !('box' in off) && !!off.rect && /left of the window/.test(off.offscreenWhy));
      check('the clipped-text arrays line up in the snapshot', snap.clippedText.length === snap.clippedBoxes.length && snap.clippedText.length === snap.clippedHints.length && snap.clippedText.length === snap.clippedHow.length);
      await pg.close();
    }

    // ---- 3. skip links and other off-screen helpers ----
    {
      const pg = await open('skip.html', 360, 700); const { snap, flags } = await read(pg, true);
      const any = id => flags.some(f => (f.key || '').split('|')[2]?.endsWith('#' + id));
      check('a skip link parked at left:-9999px is not flagged', !any('skip-far') && item(snap, 'skip-far')?.helper === 'skip link parked off-screen');
      check('a skip link parked above the window is not flagged, even as a small touch target', !any('skip-above'));
      check('a skip link parked just left of the window is not flagged', !any('skip-near') && /skip link/.test(item(snap, 'skip-near')?.helper || ''));
      check('a screen-reader-only link with no text is not flagged', !any('sr-link') && /hidden on purpose/.test(item(snap, 'sr-link')?.helper || ''));
      check('an unnamed button parked far off-screen is not flagged', !any('parked-far') && item(snap, 'parked-far')?.helper === 'parked far off-screen');
      const off = flag(flags, 'control-without-name', 'off');
      check('an unnamed button just outside the window is still flagged, as offscreen with its reason', !!off && off.offscreen === true && !('box' in off) && /left of the window \(x=-48/.test(off.offscreenWhy));
      check('an unnamed button cut by the window edge is flagged with a clamped box', !!flag(flags, 'control-without-name', 'edge')?.box);
      check('an unnamed button in the window is flagged', !!flag(flags, 'control-without-name', 'shown')?.box);
      check('no flag has both a box and offscreen', flags.every(f => !(f.box && f.offscreen)));
      await pg.close();
    }

    // ---- 4. flag keys ----
    {
      check('flagKey ignores case, punctuation and spacing in the label and hint', flagKey('clipped-text', 'Hello,  World!', 'DIV.a  >  span') === flagKey('clipped-text', 'hello world', 'div.a > span'));
      check('flagKey differs by kind, by label and by hint', new Set([flagKey('a', 'x', 'h'), flagKey('b', 'x', 'h'), flagKey('a', 'y', 'h'), flagKey('a', 'x', 'g')]).size === 4);
      check('normLabel keeps letters and digits from any script', normLabel('  Cancelar – 取消 (2)! ') === 'cancelar 取消 2');
      const a = await open('names.html', 900, 600), b = await open('names.html', 700, 500);
      const ka = (await read(a)).flags.map(f => f.key).sort(), kb = (await read(b)).flags.map(f => f.key).sort();
      check('the same page at two window sizes gives the same keys', ka.length === 3 && JSON.stringify(ka) === JSON.stringify(kb));
      check('each distinct unnamed control has its own key', new Set(ka).size === ka.length);
      await a.close(); await b.close();
      const c = await open('clip.html', 900, 600), d = await open('clip.html', 700, 400);
      const kc = (await read(c)).flags.filter(f => f.kind === 'clipped-text').map(f => f.key).sort(), kd = (await read(d)).flags.filter(f => f.kind === 'clipped-text').map(f => f.key).sort();
      check('cut-off text keeps its key across sizes', kc.length >= 4 && kc.filter(k => kd.includes(k)).length >= 4);
      await c.close(); await d.close();
      // a snapshot from before keys existed still gives flags (with keys built from what it has)
      const old = layoutFlags({ viewport: { w: 800, h: 600 }, hScroll: false, innerScrollers: 0, overlays: [], clippedText: ['A'], items: [{ tag: 'button', name: '', hasName: false, box: { x: 1, y: 1, w: 30, h: 30 }, target: { w: 30, h: 30 } }] }, { touch: false });
      check('an older snapshot (no hint, why or helper) still flags, and every flag has a key', old.length === 2 && old.every(f => f.key) && /no text/.test(old.find(f => f.kind === 'control-without-name').why));
    }

    // ---- 5. why a box is outside the window ----
    check('offscreenWhy names the side', /left of/.test(offscreenWhy({ x: -48, y: 0, w: 40, h: 40 }, 800, 600)) && /above/.test(offscreenWhy({ x: 0, y: -80, w: 40, h: 40 }, 800, 600))
      && /below the visible window/.test(offscreenWhy({ x: 0, y: 1242, w: 40, h: 40 }, 800, 600)) && /right of/.test(offscreenWhy({ x: 900, y: 0, w: 40, h: 40 }, 800, 600)));
    check('fitFlagBoxes keeps the rect and adds the reason', (() => { const [f] = fitFlagBoxes([{ kind: 'k', key: 'k', rect: { x: -48, y: 0, w: 40, h: 40 }, box: { x: -48, y: 0, w: 40, h: 40 } }], { w: 800, h: 600 }); return f.offscreen && !f.box && f.rect.x === -48 && /left of/.test(f.offscreenWhy); })());

    // ---- 6. window clamping and duplicate captures ----
    {
      const S = { name: 'monitor', width: 1920, height: 950 };
      check('requestedViewport divides by the zoom', JSON.stringify(requestedViewport(S, 2)) === JSON.stringify({ w: 960, h: 475 }) && requestedViewport(S).w === 1920);
      check('1366x640 asked, 1366x643 given: not clamped', !viewportClamped({ w: 1366, h: 640 }, { w: 1366, h: 643 }));
      check('1728x990 asked, 1728x949 given (4%): not clamped', !viewportClamped({ w: 1728, h: 990 }, { w: 1728, h: 949 }));
      check('1920x950 asked, 1728x949 given: clamped', viewportClamped({ w: 1920, h: 950 }, { w: 1728, h: 949 }));
      check('2560x1310 asked, 1728x949 given: clamped', viewportClamped({ w: 2560, h: 1310 }, { w: 1728, h: 949 }));
      check('360x780 asked, 500x783 given (a minimum window width): clamped', viewportClamped({ w: 360, h: 780 }, { w: 500, h: 783 }));
      check('bad numbers are not reported as clamped', !viewportClamped(null, { w: 1, h: 1 }) && !viewportClamped({ w: 1, h: 1 }, { w: NaN, h: 1 }));
      check('a saved profile is a visible window only when the adapter says headless: false', !isVisibleAdapter({ profile: '~/p' }) && isVisibleAdapter({ profile: '~/p', headless: false }));
      check('headless, or no profile, is not a visible window', !isVisibleAdapter({ profile: '~/p', headless: true }) && !isVisibleAdapter({ headless: false }) && !isVisibleAdapter(null));
      const seen = [{ size: 'big-laptop', zoom: 1, viewport: { w: 1728, h: 949 }, dpr: 2 }, { size: 'phone', zoom: 1, viewport: { w: 500, h: 783 }, dpr: 2 }];
      const mon = { zoom: 1, viewport: { w: 1728, h: 949 }, dpr: 2, windowClamped: true };
      check('a clamped size that gives the same window as an earlier one points to it', sameCapture(seen, mon, { visible: true }) === 'big-laptop');
      check('...also when it is off by 2px', sameCapture(seen, { ...mon, viewport: { w: 1727, h: 951 } }, { visible: true }) === 'big-laptop');
      check('...but not for an emulated (headless) window', sameCapture(seen, mon, { visible: false }) === null && sameCapture(seen, mon) === null);
      check('...not when the window was not clamped', sameCapture(seen, { ...mon, windowClamped: false }, { visible: true }) === null);
      check('...not at another zoom, another pixel ratio, or a different window', sameCapture(seen, { ...mon, zoom: 2 }, { visible: true }) === null && sameCapture(seen, { ...mon, dpr: 1 }, { visible: true }) === null && sameCapture(seen, { ...mon, viewport: { w: 1728, h: 900 } }, { visible: true }) === null);
      check('a different clamped window (the phone minimum width) is its own capture', sameCapture(seen, { zoom: 1, viewport: { w: 500, h: 718 }, dpr: 2, windowClamped: true }, { visible: true }) === null && sameCapture(seen, { zoom: 1, viewport: { w: 500, h: 783 }, dpr: 2, windowClamped: true }, { visible: true }) === 'phone');
    }

    // ---- 7. the sweep, end to end (emulated windows: exact sizes, nothing clamped) ----
    {
      const sj = path.join(work, 'screens.json'), out = path.join(work, 'sweep');
      fs.writeFileSync(sj, JSON.stringify([{ id: 'names', url: 'names.html' }, { id: 'clip', url: 'clip.html' }, { id: 'skip', url: 'skip.html' }]));
      process.env.SUI_LOAD_WAIT_MS = '4000';
      const r = await run('sweep.mjs', ['--screens', sj, '--out', out, '--base', pathToFileURL(fx + path.sep).href, '--sizes', 'small-laptop,phone']);
      delete process.env.SUI_LOAD_WAIT_MS;
      const grid = r.c === 0 ? JSON.parse(fs.readFileSync(path.join(out, 'size-grid.json'), 'utf8')) : [];
      check('the pagechecks fixtures are swept without an error', grid.length === 6 && grid.every(c => !c.error));
      check('every cell records the size that was asked for; a responsive page got exactly that window', grid.every(c => c.requested && c.requested.w > 0) && grid.filter(c => c.screen !== 'names').every(c => c.viewport.w === c.requested.w && Math.abs(c.viewport.h - c.requested.h) <= 4));
      const nm = grid.find(c => c.screen === 'names' && c.size === 'phone');
      check('a phone page without a viewport meta tag lays out 980px wide; that is not a clamped window', !!nm && nm.viewport.w === 980 && !nm.windowClamped);
      check('an emulated window is never marked clamped or sameAs', grid.every(c => !c.windowClamped && !c.sameAs));
      check('every flag in the grid has a key', grid.every(c => c.flags.every(f => typeof f.key === 'string' && f.key.length > 5)));
      const small = grid.find(c => c.screen === 'names' && c.size === 'small-laptop');
      check('the launcher with an image alt is not flagged in the sweep', !!small && !small.flags.some(f => /launcher-img/.test(f.key)));
      const sk = grid.find(c => c.screen === 'skip' && c.size === 'phone');
      check('the phone sweep does not flag the skip links as small tap targets', !!sk && !sk.flags.some(f => /skip/.test(f.key)));
      check('the cell lists what was ignored on purpose', !!sk && Array.isArray(sk.ignored) && sk.ignored.some(i => /skip link/.test(i.why)));
      const md = fs.existsSync(path.join(out, 'size-grid.md')) ? fs.readFileSync(path.join(out, 'size-grid.md'), 'utf8') : '';
      check('size-grid.md shows why a flag was raised', /no text, no aria-label, no title/.test(md) && /outside the window: left of the window/.test(md));
    }
  } finally {
    await browser?.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}
