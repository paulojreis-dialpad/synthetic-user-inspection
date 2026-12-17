// Capture-time evidence: navigation retry, size-check boxes, text rectangles, copy-review boxes, step targets. No model.
import os from 'node:os';
import { spawn } from 'node:child_process';

export default async function ({ check, run, here, fs, path }) {
  const lib = await import(path.join(here, 'lib.mjs'));
  const { isNavError, retryNav, snapshotAll, clampBox, fitFlagBoxes, layoutFlags, buildTarget, launchChromium } = lib;
  const { findTextBox, copyReview } = await import(path.join(here, 'copy-review.mjs'));
  const splash = path.join(here, '../fixtures/splash');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-capture-'));
  const srv = spawn(process.execPath, [path.join(here, 'serve.mjs'), splash, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  let browser;
  try {
    const base = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));

    // ---- 1. a page that navigates while it is read ----
    const open = { isClosed: () => false, waitForLoadState: async () => {}, waitForTimeout: async () => {} };
    const gone = { ...open, isClosed: () => true };
    check('navigation errors are recognised', ['Execution context was destroyed, most likely because of a navigation', 'page.evaluate: Frame was detached', 'Inspected target navigated or closed'].every(m => isNavError(new Error(m), open)));
    check('"Target closed" is a navigation error only while the page is open', isNavError(new Error('Target closed'), open) && !isNavError(new Error('Target closed'), gone));
    check('other errors are not retried', !isNavError(new Error('Timeout 4000ms exceeded.'), open) && !isNavError(new Error('Element is not visible'), open));
    { let n = 0; const v = await retryNav(open, async () => { if (++n < 3) throw new Error('Execution context was destroyed'); return 'ok'; });
      check('retryNav succeeds on the third try', v === 'ok' && n === 3); }
    { let n = 0; const e = await retryNav(open, async () => { n++; throw new Error('Execution context was destroyed'); }).catch(e => e);
      check('retryNav gives up after 3 tries and throws the error', n === 3 && /destroyed/.test(e.message)); }
    { let n = 0; await retryNav(open, async () => { n++; throw new Error('Timeout 4000ms exceeded.'); }).catch(() => {});
      check('retryNav does not retry other errors', n === 1); }
    { let n = 0; await retryNav(gone, async () => { n++; throw new Error('Target closed'); }).catch(() => {});
      check('retryNav does not retry on a closed page', n === 1); }

    browser = await launchChromium();
    const pg = await browser.newPage({ viewport: { width: 900, height: 500 } });
    const slow = () => pg.evaluate(() => new Promise(r => setTimeout(() => r(location.pathname), 1200)));
    await pg.goto(base + '/redirect.html', { waitUntil: 'load' });
    const raw = await slow().catch(e => e);
    check('the redirect fixture destroys a read in progress', /Execution context was destroyed/.test(String(raw?.message ?? raw)));
    await pg.waitForLoadState('load'); await pg.waitForTimeout(500);
    await pg.goto(base + '/redirect.html', { waitUntil: 'load' });
    { let n = 0; const v = await retryNav(pg, () => { n++; return slow(); });
      check('a read that is destroyed by the redirect is repeated on the new page', v === '/redirected.html' && n === 2); }
    await pg.goto(base + '/redirect.html', { waitUntil: 'load' });
    {  // the first evaluate inside snapshotAll is held open until the redirect destroys it
      let first = true;
      const proxy = new Proxy(pg, { get(t, k) { if (k === 'evaluate') return (f, a) => { if (first) { first = false; return slow(); } return t.evaluate(f, a); }; const v = t[k]; return typeof v === 'function' ? v.bind(t) : v; } });
      const snap = await snapshotAll(proxy).catch(e => e);
      check('snapshotAll survives a redirect during the read', !(snap instanceof Error) && /Arrived on the second page/.test(snap.text) && snap.items.length >= 3);
    }
    await pg.close();

    // ---- 2. size-check boxes, dpr and text rectangles ----
    check('clampBox: a box wholly left of the window has no visible part', clampBox({ x: -48, y: 20, w: 40, h: 40 }, 800, 600) === null);
    check('clampBox: a box below the window has no visible part', clampBox({ x: 10, y: 600, w: 40, h: 40 }, 800, 600) === null);
    check('clampBox: a box that touches only the edge has no visible part', clampBox({ x: -40, y: 0, w: 40, h: 40 }, 800, 600) === null);
    { const b = clampBox({ x: -20, y: 580, w: 60, h: 40 }, 800, 600); check('clampBox: a straddling box is cut to the window', b && b.x === 0 && b.w === 40 && b.y === 580 && b.h === 20); }
    check('clampBox: bad input gives null', clampBox(null, 10, 10) === null && clampBox({ x: NaN, y: 0, w: 1, h: 1 }, 10, 10) === null);
    {
      const vp = { w: 800, h: 600 };
      const flags = [{ kind: 'k', detail: 'a', box: { x: -48, y: 0, w: 40, h: 40 } }, { kind: 'k', detail: 'b', box: { x: 10, y: 10, w: 20, h: 20 } }, { kind: 'page', detail: 'no element' }];
      const out = fitFlagBoxes(flags, vp);
      check('fitFlagBoxes: an off-screen box is dropped and the flag says so', out[0].offscreen === true && !('box' in out[0]) && out[0].detail === 'a');
      check('fitFlagBoxes: an on-screen box is kept, and the flag is not marked off-screen', out[1].box.x === 10 && !('offscreen' in out[1]));
      check('fitFlagBoxes: a flag with no element is left as it is', out[2].kind === 'page' && !('offscreen' in out[2]) && !('box' in out[2]));
      const many = Array.from({ length: 15 }, (_, i) => ({ kind: 'control-without-name', detail: String(i), box: { x: 5, y: 5 + i * 30, w: 20, h: 20 } })).concat([{ kind: 'other', detail: 'x', box: { x: 1, y: 1, w: 5, h: 5 } }]);
      const cut = fitFlagBoxes(many, vp);
      check('fitFlagBoxes: keeps up to 12 boxes per kind and still lists every flag', cut.length === 16 && cut.filter(f => f.kind === 'control-without-name' && f.box).length === 12 && cut.find(f => f.kind === 'other').box);
      check('fitFlagBoxes: off-screen flags do not use up the 12', fitFlagBoxes([...Array.from({ length: 20 }, (_, i) => ({ kind: 'k', detail: 'o' + i, box: { x: -100, y: 0, w: 10, h: 10 } })), ...Array.from({ length: 12 }, (_, i) => ({ kind: 'k', detail: 'v' + i, box: { x: 5, y: 5 + i * 30, w: 10, h: 10 } }))], vp).filter(f => f.box).length === 12);
      const snap = { viewport: vp, hScroll: false, innerScrollers: 0, items: [], overlays: [], clippedText: ['A', 'A', 'B', 'C'],
        clippedBoxes: [{ x: -300, y: 0, w: 80, h: 20 }, { x: 20, y: 140, w: 80, h: 20 }, { x: 5, y: 5, w: 9, h: 9 }, undefined] };
      const cf = layoutFlags(snap, { touch: false }).filter(f => f.kind === 'clipped-text');
      check('clipped text: one flag per text, with the first copy that is on screen', cf.length === 3 && cf.find(f => /"A"/.test(f.detail)).box.y === 140 && cf.find(f => /"B"/.test(f.detail)).box && !cf.find(f => /"C"/.test(f.detail)).box);
      check('clipped text from an older snapshot (no boxes) still flags', layoutFlags({ ...snap, clippedBoxes: undefined }, { touch: false }).filter(f => f.kind === 'clipped-text').length === 3);
    }
    {
      const sw = path.join(work, 'sweep'); const sj = path.join(work, 'screens.json');
      fs.writeFileSync(sj, JSON.stringify([{ id: 'boxes', url: '/boxes.html' }]));
      const r = await run('sweep.mjs', ['--screens', sj, '--out', sw, '--base', base, '--sizes', 'laptop']);
      const cell = r.c === 0 ? JSON.parse(fs.readFileSync(path.join(sw, 'size-grid.json'), 'utf8'))[0] : null;
      check('the box fixture is swept without an error', !!cell && !cell.error);
      if (cell && !cell.error) {
        const f = cell.flags, vp = cell.viewport, inside = b => b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= vp.w && b.y + b.h <= vp.h;
        const nameless = f.filter(x => x.kind === 'control-without-name'), clip = f.filter(x => x.kind === 'clipped-text');
        check('every box in the cell is inside the window', f.every(x => !x.box || inside(x.box)));
        check('no flag has both a box and offscreen', f.every(x => !(x.box && x.offscreen)));
        check('an unnamed button on screen keeps its box', nameless.some(x => x.box && x.box.x === 20 && x.box.y === 20 && x.box.w === 40 && x.box.h === 40));
        check('an unnamed button at x=-48 has no box and is marked offscreen', nameless.some(x => x.offscreen === true && !('box' in x) && /-48/.test(x.detail)));
        check('an unnamed button cut by the left edge is clamped to the window', nameless.some(x => x.box && x.box.x === 0 && x.box.y === 80 && x.box.w === 40));
        check('cut-off text on screen has a box where it is', clip.some(x => /Departure/.test(x.detail) && x.box && x.box.x === 20 && Math.abs(x.box.y - 140) <= 2 && x.box.w === 80));
        check('cut-off text at x=-300 is marked offscreen', clip.some(x => /Hidden off/.test(x.detail) && x.offscreen === true && !('box' in x)));
        check('the cell records the device pixel ratio', cell.dpr === 1.25);
        const tr = cell.textRects;
        check('the cell lists visible text lines', Array.isArray(tr) && tr.length > 3 && tr.length <= 600 && tr.every(t => typeof t.t === 'string' && t.t.length <= 120 && [t.x, t.y, t.w, t.h].every(Number.isFinite) && inside(t)));
        const head = tr.find(t => /Account settings/.test(t.t));
        check('a heading is listed where it is on the page', !!head && head.x === 300 && Math.abs(head.y - 20) <= 3);
        // Line breaks depend on the fonts of the machine, so test what must hold anywhere: several lines, top to bottom, that read as the paragraph.
        const wrap = tr.filter(t => t.y >= 235 && t.y < 400 && t.x === 20);
        check('a wrapped paragraph is listed line by line, in order', wrap.length >= 2 && wrap.every((t, i) => i === 0 || t.y > wrap[i - 1].y) && wrap.map(t => t.t).join(' ').replace(/\s+/g, ' ').trim() === 'This long paragraph wraps over several lines in a narrow column so that each line is listed on its own.');
        check('text outside the window is not listed', !tr.some(t => /Hidden off/.test(t.t)));
      }
    }

    // ---- 3. step targets ----
    {
      const t = buildTarget({ id: 4, name: 'Search', tag: 'button', role: '', type: 'submit', box: { x: 10.4, y: 20.6, w: 100, h: 32 }, frame: 2, value: 'x' });
      check('buildTarget gives name, tag, role, type, box and frame', JSON.stringify(t) === JSON.stringify({ name: 'Search', tag: 'button', role: '', type: 'submit', box: { x: 10, y: 21, w: 100, h: 32 }, frame: 2 }));
      check('buildTarget: frame defaults to 0 and the name is cut to 120 characters', buildTarget({ name: 'x'.repeat(300), tag: 'a', box: { x: 0, y: 0, w: 1, h: 1 } }).frame === 0 && buildTarget({ name: 'x'.repeat(300), tag: 'a', box: { x: 0, y: 0, w: 1, h: 1 } }).name.length === 120);
      check('buildTarget: no item gives null, no usable box gives box null', buildTarget(null) === null && buildTarget({ name: 'a', tag: 'a' }).box === null);
    }

    // ---- 4. copy-review boxes ----
    {
      const R = (t, x, y, w = 200, h = 18) => ({ t, x, y, w, h });
      const rects = [R('Account settings and billing', 20, 20), R('Settings', 20, 60, 60), R('Pick a seat on the next screen', 20, 100), R('and we will keep it for ten minutes', 20, 118), R('Continue', 300, 400, 70, 30)];
      check('findTextBox ignores case and spacing', JSON.stringify(findTextBox('  CONTINUE ', rects)) === JSON.stringify({ x: 300, y: 400, w: 70, h: 30 }));
      check('findTextBox prefers the line with the least other text', findTextBox('Settings', rects).y === 60);
      check('findTextBox puts a box round a quote that runs over two lines', JSON.stringify(findTextBox('Pick a seat on the next screen and we will keep it for ten minutes', rects)) === JSON.stringify({ x: 20, y: 100, w: 200, h: 36 }));
      check('findTextBox finds a quote inside a longer line', findTextBox('next screen', rects).y === 100);
      check('findTextBox leaves out text that is not there', findTextBox('Frequent flyer number', rects) === null && findTextBox('', rects) === null && findTextBox('Continue', []) === null && findTextBox('Continue', undefined) === null);
      const rd = path.join(work, 'copy-run'); fs.mkdirSync(path.join(rd, 'sweep'), { recursive: true });
      fs.writeFileSync(path.join(rd, 'sweep/size-grid.json'), JSON.stringify([{ screen: 'home', size: 'small-laptop', text: 'x', controlNames: ['Continue'], shot: 'home.png', textRects: rects }, { screen: 'old', size: 'small-laptop', text: 'y', controlNames: [], shot: 'old.png' }]));
      const askFn = async o => ({ data: { findings: /home/.test(o.images[0]) ? [{ text: 'continue', where: 'footer', type: 'vague-button', why: 'w', question_for_people: 'q' }, { text: 'Frequent flyer number', where: 'form', type: 'jargon', why: 'w', question_for_people: 'q' }] : [{ text: 'Continue', where: 'x', type: 'other', why: 'w', question_for_people: 'q' }] } });
      const found = await copyReview(rd, { provider: 'x', model: 'x', askFn });
      const saved = JSON.parse(fs.readFileSync(path.join(rd, 'copy.json'), 'utf8'));
      check('copyReview adds a box where the quote is found', found.length === 2 && saved.findings[0].box && saved.findings[0].box.x === 300 && saved.findings[0].box.y === 400);
      check('copyReview drops a quote that is on no screen (and lists it) and moves one cited on a screen without it', saved.dropped.length === 1 && saved.dropped[0].text === 'Frequent flyer number' && saved.findings[1].screen === 'home' && saved.findings[1].moved_from === 'old' && !!saved.findings[1].box);
    }
  } finally {
    await browser?.close().catch(() => {}); srv.kill(); fs.rmSync(work, { recursive: true, force: true });
  }
}
