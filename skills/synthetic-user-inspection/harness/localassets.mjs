// Pages served from https that load their scripts and styles from a dev server on this machine (http://localhost:9000/...).
// A browser the tool starts blocks those requests (Private / Local Network Access), so the app renders unstyled and every later finding is about a broken page.
// This module (1) notices failed same-machine loads, in plain words, and (2) offers an opt-in permission for the tool's own browser: adapter `browser.localDevAssets: true`.

export const LOCAL_HINT = /missing styles|local development (web ?)?server|dev(elopment)? server (is )?(not|isn't) running/i;
const BLOCK_TEXT = /Private Network Access|Local Network Access|blocked by CORS policy|insecure content|Mixed Content|ERR_BLOCKED_BY/i;

// A same-machine host: localhost, *.localhost, 127.x.x.x, ::1, 0.0.0.0.
export function isLocalHost(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d+\.\d+\.\d+$/.test(h) || h === '::1' || h === '0.0.0.0';
}
const localUrl = u => { try { const x = new URL(u); return /^https?:$/.test(x.protocol) && isLocalHost(x.hostname) ? x : null; } catch { return null; } };
// The same file asked for over https and then over http (an app that tries https://localhost:9000 first) is one file: key it by path, not by origin.
const keyOf = x => x.pathname + x.search;

// Pure: events -> what failed. An event is { kind: 'failed' | 'http' | 'ok' | 'console', url, reason?, status?, text? }.
export function summarizeLocalAssets(events = [], { pageText = '' } = {}) {
  const ok = new Set(), failed = new Map();
  const blockedFor = new Set();
  for (const e of events) {
    if (e.kind === 'console') { const m = String(e.text || '').match(/https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|\[::1\]|[\w.-]+\.localhost)[^\s'")]*/i); if (m && BLOCK_TEXT.test(e.text)) { const x = localUrl(m[0]); if (x) blockedFor.add(keyOf(x)); } continue; }
    const x = localUrl(e.url); if (!x) continue;
    const k = keyOf(x);
    if (e.kind === 'ok') ok.add(k);
    else if (e.kind === 'failed' || e.kind === 'http') { const prev = failed.get(k); failed.set(k, { url: `${x.host}${k}`, reason: e.kind === 'http' ? `answered ${e.status}` : (e.reason || 'failed'), count: (prev?.count || 0) + 1 }); }
  }
  const list = [...failed.entries()].filter(([k]) => !ok.has(k)).map(([k, v]) => ({ ...v, blocked: blockedFor.has(k) || /CORS|ERR_FAILED|BLOCKED/i.test(v.reason) && blockedFor.size > 0 }));
  // The "missing styles" message is often a static fallback that stays in the HTML even when everything loads, so on its own it blocks only when no file from this machine loaded at all.
  const hint = LOCAL_HINT.test(pageText);
  return { failed: list.slice(0, 8), failedCount: list.length, okCount: ok.size, blockedByBrowser: list.some(f => f.blocked), hint, blocking: list.length > 0 || (hint && ok.size === 0) };
}

// Attach to a page before it loads; call .summary(pageText) when it has loaded.
export function watchLocalAssets(page) {
  const events = [];
  page.on('requestfailed', r => { if (localUrl(r.url())) events.push({ kind: 'failed', url: r.url(), reason: r.failure()?.errorText || 'failed' }); });
  page.on('response', r => { if (localUrl(r.url())) events.push({ kind: r.status() >= 400 ? 'http' : 'ok', url: r.url(), status: r.status() }); });
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') events.push({ kind: 'console', text: m.text() }); });
  return { events, summary: async (pageText) => summarizeLocalAssets(events, { pageText: pageText ?? await page.evaluate(() => (document.body?.innerText || '').slice(0, 3000)).catch(() => '') }) };
}

// The plain-words finding, for scan notes, the report and the batch preflight. Returns null when there is nothing wrong.
export function describeLocalAssets(s, { localDevAssets = false } = {}) {
  if (!s?.blocking) return null;
  const files = (s.failed || []).slice(0, 3).map(f => f.url).join(', ');
  const base = s.failedCount
    ? `The page asked this machine for ${s.failedCount} file${s.failedCount === 1 ? '' : 's'} (${files}${s.failedCount > 3 ? ', ...' : ''}) and did not get ${s.failedCount === 1 ? 'it' : 'them'}${s.blockedByBrowser ? ': the browser blocked the request (local network access)' : ''}. The app will render without its scripts or styles, so a walkthrough or size check would test a broken page.`
    : 'The page itself says it is missing styles or that the local development web server is not running.';
  return base + (localDevAssets
    ? ' Local network access is already allowed for this run, so the dev server is probably not running or not on that port: start it and check this address in your own browser.'
    : ' If this is a local development build, set browser.localDevAssets: true in the adapter (this tool\'s own browser may then reach this machine; Chromium only) and make sure the dev server is running.');
}

// Origins the permission is granted for: where the app starts, plus allowed hosts named explicitly (never a wildcard).
export function localDevOrigins(adapter) {
  const out = new Set();
  const add = u => { try { const x = new URL(u); if (/^https?:$/.test(x.protocol)) out.add(x.origin); } catch {} };
  if (adapter?.start?.base) add(adapter.start.base);
  for (const h of adapter?.safety?.allowedHosts || []) if (h && h !== '*' && !h.includes('*')) add(`https://${h}`);
  return [...out];
}

// Grant the narrow permission a person grants once in desktop Chrome ("access other apps and services on this device") to this context only.
export async function grantLocalDev(context, origins) {
  for (const origin of origins?.length ? origins : [undefined]) await context.grantPermissions(['local-network-access'], origin ? { origin } : {});
}
