// sw scan URL [--size small-laptop]: what a first-time visitor meets at this link. JSON for the wizard's first step.
import { sizeList, launchChromium, settle, pageSnapshot, HUMAN_CHECK } from './lib.mjs';
import { dismissOverlays } from './dismiss.mjs';
import { watchLocalAssets, describeLocalAssets, grantLocalDev } from './localassets.mjs';
const url = process.argv.find((a, i) => i > 1 && /^https?:\/\//.test(a));
if (!url) { console.error('usage: sw scan URL'); process.exit(2); }
const out = { url, reachable: false, notes: [], blocking: [] };
let status = null;
try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'synthetic-user-inspection-scan' } }); status = r.status; out.finalUrl = r.url; out.status = status; } catch (e) { out.notes.push('The address could not be reached: ' + String(e.cause?.code || e.message)); }
const COMMON = new Set('home search menu login log sign in out up settings help about contact next back save cancel close open submit send new edit delete add remove view all more less yes no ok done continue skip privacy terms cookies accept reject account profile your my the and for with from to of a an by on at is it this that'.split(' '));
try {
  const browser = await launchChromium();
  const localDev = process.argv.includes('--local-dev');
  const ctx = await browser.newContext({ locale: 'en-GB', viewport: { width: 1366, height: 640 } });
  if (localDev) await grantLocalDev(ctx, [new URL(url).origin]);
  const page = await ctx.newPage(); const watch = watchLocalAssets(page);
  await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); await settle(page, { first: true });
  if (!HUMAN_CHECK.test(page.url() + ' ' + (await page.title()) + ' ' + (await page.evaluate(() => (document.body?.innerText || '').slice(0, 600))))) { out.dismissed = await dismissOverlays(page).catch(() => []); if (out.dismissed.length) await settle(page); }
  const snap = await page.evaluate(pageSnapshot);
  out.localDevAssets = localDev; out.localAssets = await watch.summary(snap.text);
  const info = await page.evaluate(() => ({ title: document.title, password: !!document.querySelector('input[type=password]'), headings: [...document.querySelectorAll('h1,h2,h3,label,th')].map(e => e.innerText.trim()).filter(Boolean).slice(0, 80) }));
  await browser.close();
  const blob = page.url() + ' ' + info.title + ' ' + snap.text.slice(0, 600);
  out.reachable = snap.items.length > 0 || (status && status < 400); out.title = info.title; out.landedOn = page.url();
  out.humanCheck = HUMAN_CHECK.test(blob);
  out.signInNeeded = info.password || /\/(login|signin|sign-in|auth)/i.test(page.url()) || status === 401 || status === 403;
  out.controlNames = [...new Set(snap.items.map(i => i.name).filter(n => n && n.length < 60))].slice(0, 120);
  out.visibleText = snap.viewText.slice(0, 1500);
  out.suggestedHosts = [...new Set([new URL(url).hostname, new URL(page.url()).hostname])];
  // Candidate unfamiliar words: short labels and headings that are not everyday interface words.
  const cands = new Map();
  for (const label of [...out.controlNames, ...info.headings]) {
    const t = label.replace(/\s+/g, ' ').trim(); if (!t || t.length > 40 || t.split(' ').length > 4) continue;
    if (/\./.test(t) || /^\d+\s+\w+$/.test(t) || /^[a-z0-9_-]+$/.test(t) && t.length > 6) continue;   // domains, counts ("40 comments"), usernames
    const words = t.toLowerCase().split(/[^a-z0-9+\-]+/).filter(Boolean); if (!words.length || words.every(w => COMMON.has(w))) continue;
    let score = 0; if (/\b[A-Z]{2,}\b/.test(t)) score += 3; if (/[0-9]/.test(t) && /[a-z]/i.test(t)) score += 1; if (/-/.test(t)) score += 1; if (words.some(w => w.length >= 9)) score += 1; if (/^[A-Z][a-z]+( [A-Z][a-z]+)+$/.test(t)) score += 1; if (words.length <= 2) score += 1;
    cands.set(t, Math.max(cands.get(t) ?? 0, score));
  }
  out.termCandidates = [...cands.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([term]) => term);
  { const lm = describeLocalAssets(out.localAssets, { localDevAssets: localDev }); out.blocking = lm ? [lm] : []; if (lm) out.notes.unshift('BLOCKING: ' + lm); }
  if (out.humanCheck) out.notes.push('A human check is shown to this browser. You must pass it in a visible window (sw login); it is never bypassed.');
  if (out.signInNeeded) out.notes.push('The start page asks for a sign-in; you sign in once in a visible window (sw login) and the session is saved.');
} catch (e) { out.notes.push('The browser could not open the page: ' + String(e).split('\n')[0].slice(0, 120)); }
const ii = process.argv.indexOf('--into');
if (ii > -1) {   // save the whole result under link.scan in the answers file and print a short summary
  const YAML = (await import('yaml')).default, fs = await import('node:fs'), f = process.argv[ii + 1];
  const a = fs.existsSync(f) ? (YAML.parse(fs.readFileSync(f, 'utf8')) || {}) : {};
  a.link = { ...(a.link || {}), url: a.link?.url || url, scan: out }; fs.writeFileSync(f, YAML.stringify(a));
  console.log(JSON.stringify({ saved_to: f, reachable: out.reachable, title: out.title, humanCheck: out.humanCheck, signInNeeded: out.signInNeeded, blocking: out.blocking, notes: out.notes, dismissed: out.dismissed, termCandidates: out.termCandidates, notes: out.notes }, null, 2));
} else console.log(JSON.stringify(out, null, 2));
