// Size sweep: every screen at every size, code checks only. No model, no persona.
// Usage: node sweep.mjs --screens screens.json --out DIR [--sizes a,b] [--zoom 1,2] [--base URL]
// screens.json: [{ "id": "search", "url": "/index.html", "clicks": ["css selector or text=..."] }]
import fs from 'node:fs'; import path from 'node:path';
import YAML from 'yaml';
import { watchLocalAssets, describeLocalAssets, localDevOrigins } from './localassets.mjs';
import { sizeList, openContext, pageSnapshot, layoutFlags, fitFlagBoxes, retryNav, settle, HUMAN_CHECK, waitUntilLoaded, requestedViewport, viewportClamped, isVisibleAdapter, sameCapture } from './lib.mjs';
import { dismissOverlays } from './dismiss.mjs';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const screens = JSON.parse(fs.readFileSync(arg('screens'), 'utf8'));
const out = path.resolve(arg('out', 'sweep-out')); fs.mkdirSync(out, { recursive: true });
const base = arg('base', ''); const zooms = (arg('zoom', '1')).split(',').map(Number);
const sizes = sizeList(arg('sizes'));
const adapterAll = arg('adapter') ? YAML.parse(fs.readFileSync(arg('adapter'), 'utf8')).adapter : null;
const localDevFlag = process.argv.includes('--local-dev');
const browserCfg = localDevFlag ? { ...(adapterAll?.browser || {}), localDevAssets: true, localDevOrigins: [...new Set([...(adapterAll ? localDevOrigins(adapterAll) : []), ...(() => { try { return [new URL(base || screens[0]?.url).origin]; } catch { return []; } })()])] }
  : adapterAll?.browser?.localDevAssets ? { ...adapterAll.browser, localDevOrigins: localDevOrigins(adapterAll) } : (adapterAll?.browser ?? null);
const assetMap = new Map();
const grid = [];
const visible = isVisibleAdapter(browserCfg);
for (const size of sizes) for (const zoom of zooms) {
  const { browser, context } = await openContext(size, zoom, browserCfg);
  // What window did the browser really give? A visible window is held to the screen (and has a minimum width); an emulated one is exact.
  // Measured on a blank page, as the visual viewport times its scale: a phone page without a viewport meta tag lays out 980px wide, which says nothing about the window.
  const requested = requestedViewport(size, zoom);
  let got = null;
  try {
    const probe = await context.newPage();
    got = await probe.evaluate(() => { const v = window.visualViewport, k = v ? v.scale : 1; return { w: Math.round(v ? v.width * k : window.innerWidth), h: Math.round(v ? v.height * k : window.innerHeight), dpr: window.devicePixelRatio }; });
    await probe.close();
  } catch {}
  // A size clamped to the screen can give exactly the window an earlier size gave: do not photograph and flag the same window again, point to the first one.
  const early = got && { zoom, viewport: { w: got.w, h: got.h }, dpr: got.dpr, windowClamped: viewportClamped(requested, got) };
  const first = early && sameCapture(grid.filter(g => !g.error && !g.sameAs), early, { visible });
  if (first) {
    for (const s of screens) { const ref = grid.find(g => g.screen === s.id && g.size === first && g.zoom === zoom && !g.error);
      grid.push({ screen: s.id, url: s.url, size: size.name, zoom, requested, windowClamped: true, viewport: early.viewport, dpr: early.dpr, sameAs: first, flags: [], ...(ref?.shot ? { shot: ref.shot } : {}) }); }
    await browser.close(); continue;
  }
  for (const s of screens) {
    const page = await context.newPage(); const watchAssets = watchLocalAssets(page);
    try {
      await page.goto(s.url.startsWith('http') ? s.url : base + s.url, { waitUntil: 'load', timeout: 30000 });
      for (const c of s.clicks || []) await page.locator(c).first().click({ timeout: 5000 });
      await settle(page, { first: true });
      let dismissed = [];
      if (!HUMAN_CHECK.test(page.url() + ' ' + await page.title() + ' ' + await page.evaluate(() => (document.body?.innerText || '').slice(0, 600)))) { dismissed = await dismissOverlays(page).catch(() => []); if (dismissed.length) await settle(page); }
      // Do not photograph a loading splash: wait (up to 20 s) until the app shows something to use, then clear any banner that arrived late.
      const lw = await waitUntilLoaded(page, () => retryNav(page, () => page.evaluate(pageSnapshot)), Number(process.env.SUI_LOAD_WAIT_MS) || 20000); let snap = lw.snap;
      if (!lw.loaded) throw new Error('the page still showed almost nothing after the wait (a loading screen?), so no screenshot was kept');
      if ( !HUMAN_CHECK.test(snap.viewText)) { const late = await dismissOverlays(page).catch(() => []); if (late.length) { dismissed = [...dismissed, ...late]; await settle(page); snap = await retryNav(page, () => page.evaluate(pageSnapshot)); } }
      if (HUMAN_CHECK.test(page.url() + ' ' + await page.title() + ' ' + snap.text.slice(0, 600))) throw new Error('a human check is shown instead of the page');
      { const la = await watchAssets.summary(snap.text); if (la.blocking) assetMap.set(`${s.id}__${size.name}__${zoom}`, la); }
      // A flag keeps its box only when it is inside the window (clamped to it); otherwise it says offscreen: true.
      const flags = fitFlagBoxes(layoutFlags(snap, size), snap.viewport);
      const shot = `${s.id}__${size.name}__z${zoom}.png`;
      await page.screenshot({ path: path.join(out, shot) });
      const clamped = viewportClamped(requested, got || (visible ? snap.viewport : null));
      grid.push({ screen: s.id, url: s.url, size: size.name, zoom, requested, ...(clamped ? { windowClamped: true } : {}), viewport: snap.viewport, dpr: snap.dpr, flags, shot, dismissed, textRects: snap.textRects, text: snap.text.slice(0, 2500), controlNames: [...new Set(snap.items.map(i => i.name).filter(Boolean))].slice(0, 80),
        ignored: snap.items.filter(i => i.helper).slice(0, 10).map(i => ({ label: i.name || i.tag, why: i.helper })) });
    } catch (e) {
      { const la = await watchAssets.summary('').catch(() => null); if (la?.blocking) assetMap.set(`${s.id}__${size.name}__${zoom}`, la); }
      grid.push({ screen: s.id, size: size.name, zoom, requested, error: String(e).split('\n')[0], flags: [] }); }
    await page.close();
  }
  await browser.close();
}
for (const c of grid) { const la = assetMap.get(`${c.screen}__${c.size}__${c.zoom}`); if (la) c.localAssets = la; }
{ const first = [...assetMap.values()][0]; if (first) console.error('LOCAL ASSETS: ' + describeLocalAssets(first, { localDevAssets: !!browserCfg?.localDevAssets }) + ` (seen on ${assetMap.size} screen/size combinations)`); }
fs.writeFileSync(path.join(out, 'size-grid.json'), JSON.stringify(grid, null, 1));
const kinds = [...new Set(grid.flatMap(g => g.flags.map(f => f.kind)))].sort();
let md = `# Size sweep\n\nCode checks only. Flags are facts about the page at that size; you decide what matters; real users need to confirm it.\n\n`;
md += `| Screen | Size | Zoom | ${'Flags'} |\n|---|---|---|---|\n`;
for (const g of grid) md += `| ${g.screen} | ${g.size} (${g.viewport?.w}x${g.viewport?.h}${g.windowClamped ? `; asked for ${g.requested?.w}x${g.requested?.h}, the window was held to the screen` : ''}) | ${g.zoom} | ${g.error ? 'ERROR ' + g.error : g.sameAs ? `same window as ${g.sameAs}, not captured again` : (g.flags.length ? [...new Set(g.flags.map(f => f.kind))].join(', ') : 'none')} |\n`;
md += `\n## Details\n`;
for (const g of grid) if (g.flags.length) { md += `\n### ${g.screen} at ${g.size} z${g.zoom}\n`; for (const f of g.flags) md += `- ${f.kind}: ${f.detail}${f.why ? ` (${f.why})` : ''}${f.offscreen ? ` [outside the window: ${f.offscreenWhy || 'yes'}]` : ''}\n`; }
fs.writeFileSync(path.join(out, 'size-grid.md'), md);
console.log(`wrote ${path.join(out, 'size-grid.md')} (${grid.length} cells, flag kinds: ${kinds.join(', ') || 'none'})`);
