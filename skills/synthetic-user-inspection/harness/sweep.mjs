// Size sweep: every screen at every size, code checks only. No model, no persona.
// Usage: node sweep.mjs --screens screens.json --out DIR [--sizes a,b] [--zoom 1,2] [--base URL]
// screens.json: [{ "id": "search", "url": "/index.html", "clicks": ["css selector or text=..."] }]
import fs from 'node:fs'; import path from 'node:path';
import YAML from 'yaml';
import { sizeList, openContext, pageSnapshot, layoutFlags, fitFlagBoxes, retryNav, settle, HUMAN_CHECK, waitUntilLoaded } from './lib.mjs';
import { dismissOverlays } from './dismiss.mjs';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const screens = JSON.parse(fs.readFileSync(arg('screens'), 'utf8'));
const out = path.resolve(arg('out', 'sweep-out')); fs.mkdirSync(out, { recursive: true });
const base = arg('base', ''); const zooms = (arg('zoom', '1')).split(',').map(Number);
const sizes = sizeList(arg('sizes'));
const browserCfg = arg('adapter') ? YAML.parse(fs.readFileSync(arg('adapter'), 'utf8')).adapter.browser : null;
const grid = [];
for (const size of sizes) for (const zoom of zooms) {
  const { browser, context } = await openContext(size, zoom, browserCfg);
  for (const s of screens) {
    const page = await context.newPage();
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
      // A flag keeps its box only when it is inside the window (clamped to it); otherwise it says offscreen: true.
      const flags = fitFlagBoxes(layoutFlags(snap, size), snap.viewport);
      const shot = `${s.id}__${size.name}__z${zoom}.png`;
      await page.screenshot({ path: path.join(out, shot) });
      grid.push({ screen: s.id, url: s.url, size: size.name, zoom, viewport: snap.viewport, dpr: snap.dpr, flags, shot, dismissed, textRects: snap.textRects, text: snap.text.slice(0, 2500), controlNames: [...new Set(snap.items.map(i => i.name).filter(Boolean))].slice(0, 80) });
    } catch (e) { grid.push({ screen: s.id, size: size.name, zoom, error: String(e).split('\n')[0], flags: [] }); }
    await page.close();
  }
  await browser.close();
}
fs.writeFileSync(path.join(out, 'size-grid.json'), JSON.stringify(grid, null, 1));
const kinds = [...new Set(grid.flatMap(g => g.flags.map(f => f.kind)))].sort();
let md = `# Size sweep\n\nCode checks only. Flags are facts about the page at that size; you decide what matters; real users need to confirm it.\n\n`;
md += `| Screen | Size | Zoom | ${'Flags'} |\n|---|---|---|---|\n`;
for (const g of grid) md += `| ${g.screen} | ${g.size} (${g.viewport?.w}x${g.viewport?.h}) | ${g.zoom} | ${g.error ? 'ERROR ' + g.error : (g.flags.length ? [...new Set(g.flags.map(f => f.kind))].join(', ') : 'none')} |\n`;
md += `\n## Details\n`;
for (const g of grid) if (g.flags.length) { md += `\n### ${g.screen} at ${g.size} z${g.zoom}\n`; for (const f of g.flags) md += `- ${f.kind}: ${f.detail}\n`; }
fs.writeFileSync(path.join(out, 'size-grid.md'), md);
console.log(`wrote ${path.join(out, 'size-grid.md')} (${grid.length} cells, flag kinds: ${kinds.join(', ') || 'none'})`);
