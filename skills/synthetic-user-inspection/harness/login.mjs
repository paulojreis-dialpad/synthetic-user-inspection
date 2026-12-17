// Opens real Chrome with the adapter's saved profile so a person can sign in or pass a human check once.
// Close the window when done; later runs reuse the profile. node login.mjs --adapter A.yaml
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
import { grantLocalDev, localDevOrigins } from './localassets.mjs';
import { captureState, writeSession, restoreSession } from './session.mjs';
// If a human check was showing and has now cleared, the page is usable: close the window ourselves so the saved profile is flushed.
const CHECK = /captcha|are you a person or a robot|verify you are (a )?human|unusual traffic|just a moment/i;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Resolves when the context closes, when no pages are left (Chrome the app keeps running on macOS, so 'close' never fires), or when a check clears.
// While the window is open it keeps the cookies it sees (a session cookie is lost when the browser closes) and, with `profileDir`, saves them to the profile
// (sui-session.json) when the window closes, so later headless runs are as signed in as the window was. Always ends with a graceful ctx.close() so the profile lock is released.
export async function waitForClose(ctx, { interval = 2000, grace = 3000, log = console.log, profileDir = null } = {}) {
  let isClosed = false; ctx.on('close', () => { isClosed = true; });
  let last = null, lastJson = null, busy = false;
  const save = () => { if (profileDir && last) { try { writeSession(last, profileDir); } catch (e) { log(`The sign-in could not be saved for later runs (${String(e?.message || e).split('\n')[0]}).`); } } };
  const grab = async () => {
    if (busy) return; busy = true;
    try { const st = await captureState(ctx); if (st && Array.isArray(st.cookies)) { const j = JSON.stringify(st); if (j !== lastJson) { last = st; lastJson = j; save(); } } } catch {} finally { busy = false; }
  };
  const watched = new WeakSet(); const watchPage = p => { if (p && !watched.has(p)) { watched.add(p); try { p.on?.('close', () => { grab(); }); } catch {} } };
  let seen = false, clear = 0, emptySince = null;
  while (!isClosed) {
    await sleep(interval);
    for (const p of ctx.pages()) watchPage(p);
    const pg = ctx.pages()[0];
    if (!pg) { if (emptySince === null) { emptySince = Date.now(); await grab(); } if (Date.now() - emptySince >= grace) { log('Window closed.'); break; } continue; }
    emptySince = null; await grab();
    const txt = await pg.evaluate(() => document.title + ' ' + (document.body?.innerText || '').slice(0, 500)).catch(() => null); if (txt === null) continue;
    if (CHECK.test(pg.url() + ' ' + txt)) { seen = true; clear = 0; } else if (seen && ++clear >= 3) { log('The check is cleared. Closing the window.'); break; }
  }
  if (!isClosed) { await grab(); await ctx.close().catch(() => {}); }
  save();
}
// What `sw login` says once the window is closed: the line to print and the exit code (3 = not signed in).
export function signInReport(si) {
  if (si?.state === 'yes') return { line: 'Signed in: yes', code: 0 };
  if (si?.state === 'no') return { line: `Signed in: no (${si.reason}). Sign in again with sw login.`, code: 3 };
  return { line: `Signed in: unknown (${si?.reason || 'the check gave no answer'})`, code: 0 };
}
// Opens the sign-in window for an adapter: a visible window (SUI_LOGIN_TEST_HEADLESS=1 is for tests only), with the local-network permission when the adapter opts in.
export async function openSignIn(a, chromium, log = console.log) {
  if (!a?.browser?.profile) throw new Error('the adapter has no browser.profile, so there is nothing to sign in to or save');
  log('NOTICE: a browser window is opening now and may take focus. Sign in or pass the check in it, then close it.');
  const ctx = await chromium.launchPersistentContext(a.browser.profile.replace(/^~/, process.env.HOME), { ...(a.browser.channel ? { channel: a.browser.channel } : {}), headless: !!process.env.SUI_LOGIN_TEST_HEADLESS, viewport: null, locale: 'en-GB' });
  // A local dev build loads its scripts and styles from a dev server on this machine; without the permission the sign-in page would be unstyled and the saved profile would not match the runs.
  if (a.browser.localDevAssets) { await grantLocalDev(ctx, localDevOrigins(a)); log('Local network access is allowed in this window (browser.localDevAssets), for this app only.'); }
  // A session cookie does not survive a browser restart: put back the ones saved last time, so the window shows what a run will see.
  await restoreSession(ctx, a.browser.profile.replace(/^~/, process.env.HOME), { hours: a.browser.sessionHours });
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
    await waitForClose(ctx, { profileDir: a.browser.profile.replace(/^~/, process.env.HOME) });
    // Is the saved profile now signed in? Loads the start page headless with a copy of it, the way a run would.
    const { checkSignedIn } = await import('./preflight.mjs');
    const si = await checkSignedIn(a, a.start.base + (a.start.url ?? '/')).catch(e => ({ state: 'unknown', reason: `the check could not run (${String(e?.message || e).split('\n')[0].slice(0, 160)})` }));
    const rep = signInReport(si); console.log(rep.line); process.exit(rep.code);
  } catch (e) { console.error('login did not run: ' + String(e?.message || e).split('\n')[0]); process.exit(1); }
}
