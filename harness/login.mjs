// Opens real Chrome with the adapter's saved profile so a person can sign in or pass a human check once.
// Close the window when done; later runs reuse the profile. node login.mjs --adapter A.yaml
import fs from 'node:fs'; import YAML from 'yaml'; import { chromium } from 'playwright';
const i = process.argv.indexOf('--adapter'); const a = YAML.parse(fs.readFileSync(process.argv[i + 1], 'utf8')).adapter;
if (!a.browser?.profile) throw new Error('adapter has no browser.profile');
const ctx = await chromium.launchPersistentContext(a.browser.profile.replace(/^~/, process.env.HOME), { ...(a.browser.channel ? { channel: a.browser.channel } : {}), headless: false, viewport: null, locale: 'en-GB' });
const page = ctx.pages()[0] ?? await ctx.newPage(); await page.goto(a.start.base + (a.start.url ?? '/'));
console.log('Window open. Complete any sign-in or check yourself, then close the window.');
// If a human check was showing and has now cleared, the page is usable: close the window ourselves so the saved profile is flushed.
const CHECK = /captcha|are you a person or a robot|verify you are (a )?human|unusual traffic|just a moment/i;
const closed = new Promise(r => ctx.on('close', r));
(async () => { let seen = false, clear = 0;
  while (true) {
    await new Promise(r => setTimeout(r, 2000));
    const pg = ctx.pages()[0]; if (!pg) return;
    const txt = await pg.evaluate(() => document.title + ' ' + (document.body?.innerText || '').slice(0, 500)).catch(() => null); if (txt === null) continue;
    if (CHECK.test(pg.url() + ' ' + txt)) { seen = true; clear = 0; } else if (seen && ++clear >= 3) { console.log('The check is cleared. Closing the window.'); await ctx.close(); return; }
  } })();
await closed;
