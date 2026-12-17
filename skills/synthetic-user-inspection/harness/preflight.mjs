// Headless as often as we can: before a batch on a saved profile, load the start page once, headless, with a copy of the profile.
// If the site answers with a human check (Cloudflare "Just a moment", 403/429), headless cannot work there and the batch uses visible windows, one at a time, with a notice.
// The answer is kept for a while per site (SUI_HOME/headless-cache.json) so the probe does not repeat on every batch.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { chromium } from 'playwright';
import { SUI_HOME } from './env.mjs';
import { HUMAN_CHECK } from './lib.mjs';
import { watchLocalAssets, localDevOrigins, grantLocalDev } from './localassets.mjs';
import { restoreSession, copyProfile } from './session.mjs';
import { classifyWall, inspectSignIn, IDP_HOST } from './safety.mjs';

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
    if (src && fs.existsSync(src)) copyProfile(src, tmp);
    const ctx = await chromium.launchPersistentContext(tmp, { ...(adapterCfg.browser?.channel ? { channel: adapterCfg.browser.channel } : {}), headless: true, locale: 'en-GB', viewport: { width: 1366, height: 640 } });
    try {
      await restoreSession(ctx, tmp, { hours: adapterCfg.browser?.sessionHours });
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
    if (src && fs.existsSync(src)) copyProfile(src, tmp);
    const ctx = await chromium.launchPersistentContext(tmp, { ...(cfg.channel ? { channel: cfg.channel } : {}), headless: true, locale: 'en-GB', viewport: { width: 1366, height: 640 } });
    try {
      await restoreSession(ctx, tmp, { hours: cfg.sessionHours });
      if (cfg.localDevAssets) await grantLocalDev(ctx, localDevOrigins(adapter));
      const page = await ctx.newPage(), watch = watchLocalAssets(page);
      await page.goto(startUrl, { waitUntil: 'load', timeout: 25000 }).catch(() => null);
      await page.waitForTimeout(waitMs);
      return await watch.summary();
    } finally { await ctx.close().catch(() => {}); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

// Is the saved profile signed in? Loads the start page once, headless, with a copy of the profile (the saved session restored), and looks at where it landed.
// Returns { state: 'yes' | 'no' | 'unknown', reason, landedOn, kind }. 'no' means a sign-in wall (classifyWall in safety.mjs); 'unknown' means the check itself could not tell
// (a human check, a blank page, the site did not load, the browser did not start). It only loads pages: it never types, clicks or submits anything.
const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const addressOf = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin + x.pathname : ''; } catch { return ''; } };
export async function checkSignedIn(adapter, startUrl, { waitMs = 5000 } = {}) {
  const verdict = (state, reason, kind = null, landed = '') => ({ state, reason, landedOn: addressOf(landed), kind });
  const cfg = adapter?.browser || {}, src = String(cfg.profile || '').replace(/^~/, process.env.HOME);
  const startHost = hostOf(startUrl);
  if (!startHost) return verdict('unknown', 'the start address is not a web address', 'error');
  const named = [startHost, ...(adapter?.safety?.allowedHosts ?? [startHost]).filter(h => h && h !== '*').map(h => String(h).toLowerCase())];
  const off = h => !!h && !named.includes(h);
  let tmp = null;
  try {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-signin-'));
    if (src && fs.existsSync(src)) copyProfile(src, tmp);
    const ctx = await chromium.launchPersistentContext(tmp, { ...(cfg.channel ? { channel: cfg.channel } : {}), headless: true, locale: 'en-GB', viewport: { width: 1366, height: 640 } });
    try {
      await restoreSession(ctx, tmp, { hours: cfg.sessionHours });
      if (cfg.localDevAssets) await grantLocalDev(ctx, localDevOrigins(adapter));
      let redirectedTo = null;
      // Top-level navigations that leave the allowed hosts are noted. One that a page starts towards an identity provider is not followed. A server-side redirect (HTTP 3xx) is followed by
      // the browser before this handler can see it, so that hop is noted from the frame's own navigation instead and the page it lands on is judged like any other.
      await ctx.route('**/*', r => {
        try { const q = r.request(); if (q.isNavigationRequest() && q.frame().parentFrame() === null) { const h = hostOf(q.url()); if (off(h)) { redirectedTo ??= q.url(); if (IDP_HOST.test(h)) return r.abort().catch(() => {}); } } } catch {}
        return r.continue().catch(() => {});
      });
      const page = await ctx.newPage();
      page.on('framenavigated', f => { try { if (f === page.mainFrame() && off(hostOf(f.url()))) redirectedTo ??= f.url(); } catch {} });
      let status = null, loadError = null;
      const resp = await page.goto(startUrl, { waitUntil: 'load', timeout: 25000 }).catch(e => { loadError = String(e?.message || e).split('\n')[0].slice(0, 160); return null; });
      status = resp?.status?.() ?? null;
      await page.waitForTimeout(waitMs);
      let info = null;
      for (let k = 0; k < 3 && !info; k++) {
        info = await page.evaluate(inspectSignIn).catch(() => null);
        if (!info) { await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(300).catch(() => {}); }
      }
      const url = page.url(), seen = { url, title: info?.title || '', text: info?.text || '', hasPassword: !!info?.hasPassword, hasUserField: !!info?.hasUserField };
      const wall = classifyWall(seen, { startHost, allowedHosts: named, redirectedTo });
      if (wall.wall) return verdict('no', wall.reason, wall.kind, redirectedTo && wall.kind === 'redirect' ? redirectedTo : url);
      if (status === 401) return verdict('no', 'the app answered 401 (not authorised) to the start page', 'http-401', url);
      if (isBlocked({ status, url, title: seen.title, text: seen.text })) return verdict('unknown', 'the site asked for a human check or turned the headless browser away, so the sign-in could not be checked', 'check', url);
      if (loadError && !resp) return verdict('unknown', `the start page did not load (${loadError})`, 'error', url);
      if (status >= 400) return verdict('unknown', `the start page answered ${status}`, 'error', url);
      if (!info || !seen.text.trim()) return verdict('unknown', 'the start page stayed blank, so the sign-in could not be checked', 'blank', url);
      return verdict('yes', 'the start page loaded without a sign-in page', null, url);
    } finally { await ctx.close().catch(() => {}); }
  } catch (e) { return verdict('unknown', `the check could not run (${String(e?.message || e).split('\n')[0].slice(0, 160)})`, 'error'); }
  finally { if (tmp) try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {} }
}
