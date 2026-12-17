// Headless as often as we can: before a batch on a saved profile, load the start page once, headless, with a copy of the profile.
// If the site answers with a human check (Cloudflare "Just a moment", 403/429), headless cannot work there and the batch uses visible windows, one at a time, with a notice.
// The answer is kept for a while per site (SUI_HOME/headless-cache.json) so the probe does not repeat on every batch.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { chromium } from 'playwright';
import { SUI_HOME } from './env.mjs';
import { HUMAN_CHECK } from './lib.mjs';
import { watchLocalAssets, localDevOrigins, grantLocalDev } from './localassets.mjs';

const HOUR = 3600e3, TTL_BLOCKED = 24 * HOUR, TTL_OK = 6 * HOUR;
const cachePath = () => process.env.SUI_HEADLESS_CACHE || path.join(SUI_HOME, 'headless-cache.json');
const readCache = () => { try { return JSON.parse(fs.readFileSync(cachePath(), 'utf8')); } catch { return {}; } };
const writeCache = c => { try { fs.mkdirSync(path.dirname(cachePath()), { recursive: true }); fs.writeFileSync(cachePath(), JSON.stringify(c, null, 1)); } catch {} };

// Pure: does this answer mean "a headless browser is not welcome here"?
export function isBlocked({ status, url = '', title = '', text = '' } = {}) {
  return status === 403 || status === 429 || HUMAN_CHECK.test(`${url} ${title} ${String(text).slice(0, 600)}`);
}

// Load the start page headless with a throwaway copy of the saved profile; returns what a person would have seen.
export async function probeOnce(adapterCfg, startUrl, { waitMs = 6000 } = {}) {
  const src = String(adapterCfg.browser?.profile || '').replace(/^~/, process.env.HOME);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-probe-'));
  try {
    if (src && fs.existsSync(src)) fs.cpSync(src, tmp, { recursive: true, filter: f => !/(^|\/)(Singleton\w*|lockfile|Cache|Code Cache|GPUCache|Service Worker)$/.test(f) });
    const ctx = await chromium.launchPersistentContext(tmp, { ...(adapterCfg.browser?.channel ? { channel: adapterCfg.browser.channel } : {}), headless: true, locale: 'en-GB', viewport: { width: 1366, height: 640 } });
    try {
      const page = await ctx.newPage();
      const resp = await page.goto(startUrl, { waitUntil: 'load', timeout: 25000 }).catch(() => null);
      await page.waitForTimeout(waitMs);
      const text = await page.evaluate(() => (document.body?.innerText || '').slice(0, 600)).catch(() => '');
      return { status: resp?.status?.() ?? null, url: page.url(), title: await page.title().catch(() => ''), text };
    } finally { await ctx.close().catch(() => {}); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Decide the browser mode for a batch. Returns { visible, line, cached } and never throws: if the probe itself fails, headless is kept.
export async function preflight(adapterCfg, startUrl, { fresh = false, probe = probeOnce, now = Date.now() } = {}) {
  let host = startUrl; try { host = new URL(startUrl).host; } catch {}
  const key = `${host}|${adapterCfg.browser?.profile || ''}`, cache = readCache(), hit = cache[key];
  if (!fresh && hit && now - hit.at < (hit.blocked ? TTL_BLOCKED : TTL_OK)) {
    return hit.blocked
      ? { visible: true, cached: true, line: `NOTICE: ${host} blocked a headless browser earlier (it asked for a human check), so this batch uses visible windows, one at a time. A window will open and may open and close during the run and can take focus. Add --fresh-probe to test again.` }
      : { visible: false, cached: true, line: `Headless check: ${host} loaded without a human check (cached).` };
  }
  let seen;
  try { seen = await probe(adapterCfg, startUrl); } catch (e) { return { visible: false, cached: false, line: `Headless check skipped (${String(e.message || e).split('\n')[0].slice(0, 100)}); staying headless.` }; }
  const blocked = isBlocked(seen);
  cache[key] = { blocked, at: now, status: seen.status ?? null, title: String(seen.title || '').slice(0, 80) }; writeCache(cache);
  return blocked
    ? { visible: true, cached: false, line: `NOTICE: ${host} blocked a headless browser (it asked for a human check, even with the saved profile), so this batch uses visible windows, one at a time. A window will open and may open and close during the run and can take focus.` }
    : { visible: false, cached: false, line: `Headless check: ${host} loaded without a human check.` };
}

// Before any walkthrough: does the start page load what it needs from this machine? Loads it once, headless, with a copy of the saved profile when there is one.
// Returns the summary from localassets.mjs (blocking: true when same-machine files failed or the page says its dev server is missing).
export async function assetPreflight(adapter, startUrl, { waitMs = 4000 } = {}) {
  const cfg = adapter.browser || {}, src = String(cfg.profile || '').replace(/^~/, process.env.HOME);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-assets-'));
  try {
    if (src && fs.existsSync(src)) fs.cpSync(src, tmp, { recursive: true, filter: f => !/(^|\/)(Singleton\w*|lockfile|Cache|Code Cache|GPUCache|Service Worker)$/.test(f) });
    const ctx = await chromium.launchPersistentContext(tmp, { ...(cfg.channel ? { channel: cfg.channel } : {}), headless: true, locale: 'en-GB', viewport: { width: 1366, height: 640 } });
    try {
      if (cfg.localDevAssets) await grantLocalDev(ctx, localDevOrigins(adapter));
      const page = await ctx.newPage(), watch = watchLocalAssets(page);
      await page.goto(startUrl, { waitUntil: 'load', timeout: 25000 }).catch(() => null);
      await page.waitForTimeout(waitMs);
      return await watch.summary();
    } finally { await ctx.close().catch(() => {}); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
