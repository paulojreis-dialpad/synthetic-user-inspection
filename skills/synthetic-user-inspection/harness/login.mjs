// Opens real Chrome with the adapter's saved profile so a person can sign in or pass a human check once.
// Close the window when done; later runs reuse the profile. node login.mjs --adapter A.yaml
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { grantLocalDev, localDevOrigins } from './localassets.mjs';
// If a human check was showing and has now cleared, the page is usable: close the window ourselves so the saved profile is flushed.
const CHECK = /captcha|are you a person or a robot|verify you are (a )?human|unusual traffic|just a moment/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Resolves when the context closes, when no pages are left (Chrome the app keeps running on macOS, so 'close' never fires), or when a check clears.
// Always ends with a graceful ctx.close() so cookies are flushed and the profile lock is released.
export async function waitForClose(ctx, { interval = 2000, grace = 3000, log = console.log } = {}) {
  let isClosed = false; ctx.on('close', () => { isClosed = true; });
  let seen = false, clear = 0, emptySince = null;
  while (!isClosed) {
    await sleep(interval);
    const pg = ctx.pages()[0];
    if (!pg) { emptySince ??= Date.now(); if (Date.now() - emptySince >= grace) { log('Window closed.'); break; } continue; }
    emptySince = null;
    const txt = await pg.evaluate(() => document.title + ' ' + (document.body?.innerText || '').slice(0, 500)).catch(() => null); if (txt === null) continue;
    if (CHECK.test(pg.url() + ' ' + txt)) { seen = true; clear = 0; } else if (seen && ++clear >= 3) { log('The check is cleared. Closing the window.'); break; }
  }
  if (!isClosed) await ctx.close().catch(() => {});
}
// Opens the sign-in window for an adapter: a visible window (SUI_LOGIN_TEST_HEADLESS=1 is for tests only), with the local-network permission when the adapter opts in.
export async function openSignIn(a, chromium, log = console.log) {
  if (!a?.browser?.profile) throw new Error('the adapter has no browser.profile, so there is nothing to sign in to or save');
  log('NOTICE: a browser window is opening now and may take focus. Sign in or pass the check in it, then close it.');
  const ctx = await chromium.launchPersistentContext(a.browser.profile.replace(/^~/, process.env.HOME), { ...(a.browser.channel ? { channel: a.browser.channel } : {}), headless: !!process.env.SUI_LOGIN_TEST_HEADLESS, viewport: null, locale: 'en-GB' });
  // A local dev build loads its scripts and styles from a dev server on this machine; without the permission the sign-in page would be unstyled and the saved profile would not match the runs.
  if (a.browser.localDevAssets) { await grantLocalDev(ctx, localDevOrigins(a)); log('Local network access is allowed in this window (browser.localDevAssets), for this app only.'); }
  const page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(a.start.base + (a.start.url ?? '/'));
  return { ctx, page };
}
// The script may be started through a symlink (the skill is often installed as one), so compare real paths on both sides.
const isMain = process.argv[1] && (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (isMain) {
  try {
    const YAML = (await import('yaml')).default, { chromium } = await import('playwright');
    const i = process.argv.indexOf('--adapter');
    if (i < 0 || !process.argv[i + 1]) { console.error('usage: sw login --adapter ADAPTER.yaml'); process.exit(2); }
    const a = YAML.parse(fs.readFileSync(process.argv[i + 1], 'utf8')).adapter;
    const { ctx } = await openSignIn(a, chromium);
    console.log('Window open. Complete any sign-in or check yourself, then close the window.');
    await waitForClose(ctx); process.exit(0);
  } catch (e) { console.error('login did not run: ' + String(e?.message || e).split('\n')[0]); process.exit(1); }
}
