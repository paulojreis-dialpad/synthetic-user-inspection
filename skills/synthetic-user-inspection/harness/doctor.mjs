// sw doctor [URL] [--live] [--json]
// Checks that everything needed to run is present and says, for each failure, what to do next.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium, webkit } from 'playwright';
import { SUI_HOME, findCommand, run, diskFreeGB, depsModules } from './env.mjs';
import { HUMAN_CHECK } from './lib.mjs';

const args = process.argv.slice(2);
const live = args.includes('--live'), asJson = args.includes('--json');
const url = args.find(a => /^https?:\/\//.test(a));
const results = [];
const add = (area, level, msg, next) => results.push({ area, level, msg, next });   // level: ok | warn | fail | info

// ---- system ----
const nodeMajor = Number(process.versions.node.split('.')[0]);
add('system', 'info', `${process.platform} ${process.arch}, Node ${process.versions.node}`);
if (nodeMajor < 20) add('node', 'fail', `Node ${process.versions.node} is too old`, 'Run: sw setup (installs a current Node for this tool)');
const free = diskFreeGB(); if (free != null && free < 2) add('disk', 'warn', `Only ${free} GB free; screenshots and a browser need about 1 GB`, 'Free some disk space');
const proxy = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY;
if (proxy) add('network', 'info', 'A proxy is set in the environment; browsers started by this tool do not use it automatically', 'If pages fail to load, set the proxy in the adapter');

// ---- browsers ----
const pwVersion = JSON.parse(fs.readFileSync(path.join(depsModules(), 'playwright/package.json'), 'utf8')).version;
// Codex sets CODEX_SANDBOX for commands it runs, and approving "run outside the sandbox" may not clear it. So also test the real thing: a sandbox cannot write to the home folder.
const homeWritable = (() => { try { const f = path.join(os.homedir(), `.sui-probe-${process.pid}`); fs.writeFileSync(f, ''); fs.unlinkSync(f); return true; } catch { return false; } })();
const inCodexSandbox = !!process.env.CODEX_SANDBOX && !homeWritable && !args.includes('--browsers') && !process.env.SUI_TRY_BROWSERS_IN_SANDBOX;
const tries = inCodexSandbox ? [] : [
  ['bundled Chromium', () => chromium.launch()],
  ['installed Chrome', () => chromium.launch({ channel: 'chrome' })],
  ['installed Edge', () => chromium.launch({ channel: 'msedge' })],
  ['WebKit (Safari engine)', () => webkit.launch()],
];
const usable = [];
// The browser check starts real browsers (windows can flash): reuse a good result for a day unless asked to repeat it.
const CACHE = path.join(SUI_HOME, 'doctor-cache.json');
const cache = (() => { try { return JSON.parse(fs.readFileSync(CACHE, 'utf8')); } catch { return null; } })();
const fresh = !!cache && cache.playwright === pwVersion && cache.platform === process.platform && Date.now() - cache.at < 24 * 3600e3 && cache.usable?.length && !live && !args.includes('--fresh') && !args.includes('--browsers') && !inCodexSandbox;
if (fresh) { for (const u of cache.usable) { usable.push(u); add('browser', 'ok', `${u} worked ${Date.now() - cache.at < 3600e3 ? 'under an hour' : Math.round((Date.now() - cache.at) / 3600e3) + ' h'} ago (cached; add --fresh to test again)`); } }
for (const [label, launch] of (fresh ? [] : tries)) {
  try { const b = await launch(); const p = await b.newPage(); await p.setContent('<title>x</title><h1>ok</h1>'); const shot = await p.screenshot(); await b.close(); if (shot.length > 500) { usable.push(label); add('browser', 'ok', `${label} starts and takes screenshots`); } }
  catch (e) { add('browser', label.includes('bundled') || label.includes('WebKit') ? 'info' : 'info', `${label}: not available (${String(e).split('\n')[0].replace(/^Error: browserType.launch: /, '').slice(0, 80)})`); }
}
if (!fresh && usable.length && !inCodexSandbox) { try { fs.mkdirSync(SUI_HOME, { recursive: true }); fs.writeFileSync(CACHE, JSON.stringify({ at: Date.now(), playwright: pwVersion, platform: process.platform, usable })); } catch {} }
if (inCodexSandbox) add('browser', 'fail', 'Running inside Codex\'s sandbox: browsers cannot start here (they crash, and macOS shows "quit unexpectedly" dialogs), so they were not tried', 'Run this command again outside the sandbox: ask Codex for permission to run it without the sandbox (do the same for scan, sizes, copy, login and batch). If you have already done that and still see this message, run: bin/sw doctor --browsers');
else if (!usable.length) add('browser', 'fail', 'No browser can be started', 'Install Google Chrome or Microsoft Edge, or run: sw setup --browsers (downloads Chromium, about 150 MB)');
else if (!usable.some(u => /Chromium|Chrome|Edge/.test(u))) add('browser', 'fail', 'Only WebKit works; desktop sizes need a Chromium-based browser', 'Install Google Chrome, or run: sw setup --browsers');
else if (!usable.includes('WebKit (Safari engine)')) add('browser', 'info', 'WebKit is not installed; tablet and big-phone presets fall back to Chromium with mobile emulation', 'Optional: sw setup --browsers --webkit');

// ---- model providers ----
const providers = [];
const claude = findCommand('claude');
if (claude) { const v = await run(claude.path, ['--version'], { timeout: 15000 }); providers.push('claude'); add('model', 'ok', `claude command found (${v.out.trim().split('\n')[0] || 'version unknown'})${claude.onPath ? '' : (claude.source ? ', from the ' + claude.source : ' at ' + claude.path + ', not on PATH')}`); }
else add('model', 'info', 'claude command not found');
const codex = findCommand('codex');
if (codex) { const v = await run(codex.path, ['--version'], { timeout: 15000 }); const l = await run(codex.path, ['login', 'status'], { timeout: 15000 });
  const lines = (t) => t.split('\n').map(x => x.trim()).filter(Boolean);   // the command can print warnings of its own; pick the lines that matter
  const ver = lines(v.out + v.err).find(x => /codex-cli/i.test(x)) || 'version unknown', status = lines(l.out + l.err).find(x => /logged in/i.test(x));
  const signed = !!status && !/not logged in/i.test(status); providers.push('codex'); add('model', signed ? 'ok' : 'warn', `codex command found (${ver}), ${signed ? status : 'not signed in'}${codex.onPath ? '' : '; at ' + codex.path + ', not on PATH'}`, signed ? undefined : 'Run: codex login'); }
else add('model', 'info', 'codex command not found');
if (!providers.length) add('model', 'fail', 'No model command found: neither claude nor codex', 'Install Claude Code or Codex and sign in');

if (live) {   // spends a few cents of plan quota: proves each provider really answers
  fs.mkdirSync(SUI_HOME, { recursive: true }); const tmp = fs.mkdtempSync(path.join(SUI_HOME, 'doctor-'));
  if (claude) { const r = await run(claude.path, ['-p', 'Reply with the single word OK.', '--model', 'haiku', '--tools', '', '--setting-sources', '', '--no-session-persistence', '--output-format', 'text'], { timeout: 90000, cwd: tmp });
    add('model', /ok/i.test(r.out) ? 'ok' : 'fail', `claude live test: ${/ok/i.test(r.out) ? 'answered' : (r.timedOut ? 'timed out' : 'no answer: ' + (r.err || r.out).trim().slice(0, 100))}`, /ok/i.test(r.out) ? undefined : 'Run claude once and sign in'); }
  if (codex) { const r = await run(codex.path, ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', 'Reply with the single word OK.'], { timeout: 120000, cwd: tmp });
    add('model', /\bok\b/i.test(r.out + r.err) ? 'ok' : 'fail', `codex live test: ${/\bok\b/i.test(r.out + r.err) ? 'answered' : (r.timedOut ? 'timed out' : 'no answer')}`, /\bok\b/i.test(r.out + r.err) ? undefined : 'Run codex login'); }
  fs.rmSync(tmp, { recursive: true, force: true });
}

// ---- one URL ----
if (url) {
  const u = new URL(url);
  let status = null, finalUrl = url, netErr = null;
  try { const r = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'synthetic-user-inspection-doctor' } }); status = r.status; finalUrl = r.url; }
  catch (e) { netErr = String(e.cause?.code || e.cause?.message || e.message); }
  if (netErr) {
    const m = /ENOTFOUND|EAI_AGAIN/.test(netErr) ? ['The address does not resolve', 'Check the URL and your network or VPN']
      : /CERT|SELF_SIGNED|UNABLE_TO_VERIFY/.test(netErr) ? ['The site\'s certificate is not trusted from this machine', 'Likely a corporate proxy or an internal certificate: ask IT, or use an http:// address for local apps']
      : /ECONNREFUSED/.test(netErr) ? ['Nothing is listening at that address', 'Start the app first (for a local app, check the port)']
      : /timeout|Timeout|aborted/i.test(netErr) ? ['The site did not answer in 20 seconds', 'Check your network or VPN, or try again'] : ['Could not reach the site: ' + netErr.slice(0, 80), 'Check the URL and your network'];
    add('url', 'fail', m[0], m[1]);
  } else {
    add('url', status < 400 ? 'ok' : 'warn', `${u.host} answered ${status}${finalUrl !== url ? ', redirected to ' + new URL(finalUrl).host + new URL(finalUrl).pathname : ''}`);
    if (status === 401 || status === 403) add('url', 'warn', 'The site refuses plain requests (needs sign-in or blocks automation)', 'Run: sw login with an adapter for this site, then pass any sign-in or check yourself in the window');
    if (usable.length) {
      const engine = usable.includes('bundled Chromium') ? chromium.launch() : usable.includes('installed Chrome') ? chromium.launch({ channel: 'chrome' }) : chromium.launch({ channel: 'msedge' });
      try {
        const b = await engine; const page = await (await b.newContext({ viewport: { width: 1366, height: 640 } })).newPage();
        await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(() => {}); await page.waitForTimeout(3000);
        const info = await page.evaluate(() => ({ pw: !!document.querySelector('input[type=password]'), text: (document.body?.innerText || '').slice(0, 800), items: document.querySelectorAll('a,button,input').length, title: document.title }));
        const blob = (page.url() + ' ' + info.title + ' ' + info.text);
        await b.close();
        if (HUMAN_CHECK.test(blob)) add('url', 'warn', 'The site shows a human check to this browser', 'Run: sw login with an adapter for this site and pass the check yourself in the window. If it keeps failing, the site does not allow automation: use a different site or an app you own. This tool never tries to get past a check');
        else if (info.pw || /sign in|log in/i.test(info.title)) add('url', 'warn', 'The page asks for a sign-in', 'Run: sw login with an adapter for this site and sign in yourself; the session is saved for later runs');
        else if (info.items < 3) add('url', 'warn', 'The page loaded with almost nothing on it (still loading, or blocked)', 'Try again; if it persists, open the site in your own browser to compare');
        else add('url', 'ok', `Loads in a browser (${info.items} controls on the first screen)`);
      } catch (e) { add('url', 'fail', 'The browser could not open the page: ' + String(e).split('\n')[0].slice(0, 90), 'Check the URL and your network'); }
    }
  }
}

// ---- report ----
// What can a persona call see about the person running the tool? With an OAuth login the model command adds the account email (and the working folder) to its context,
// and no flag can remove it (--bare, an empty config folder and an empty HOME all end in "Not logged in"). So the tool guards the other end: see safety.mjs.
if (args.includes('--context') && providers.includes('claude')) {
  try {
    const { ask } = await import('./providers.mjs');
    const r = await ask({ provider: 'claude', model: 'haiku', cwd: os.tmpdir(), system: 'You answer questions about your own context.',
      prompt: 'Look only at what was given to you in this conversation (system prompt, context blocks, reminders, memory, account info). Report verbatim any email address you can see. If there is none, answer exactly "none".',
      schema: { type: 'object', additionalProperties: false, properties: { email_seen: { type: 'string' } }, required: ['email_seen'] } });
    const e = String(r.data?.email_seen || ''), m = e.match(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/);
    if (m) add('context', 'warn', `Every model call made by your claude command can see your account email (${m[0].replace(/^(.).*?(@.*)$/, '$1***$2')}). No setting hides it while you use a Claude login.`, 'The tool never lets a persona type an email address, a password or a code, and masks emails in everything it stores. Do not paste secrets into task or persona text.');
    else add('context', 'ok', 'The claude command showed no email address in the persona context.');
  } catch (e) { add('context', 'warn', 'Could not test what the model command can see: ' + String(e.message || e).split('\n')[0].slice(0, 90)); }
}

if (asJson) { console.log(JSON.stringify({ playwright: pwVersion, usableBrowsers: usable, providers, results }, null, 2)); process.exit(results.some(r => r.level === 'fail') ? 1 : 0); }
const mark = { ok: 'ok  ', warn: 'warn', fail: 'FAIL', info: '    ' };
console.log(`\nsynthetic-user-inspection doctor (Playwright ${pwVersion})\n`);
for (const r of results) { console.log(`${mark[r.level]}  ${r.area.padEnd(8)} ${r.msg}`); if (r.next) console.log(`              -> ${r.next}`); }
const fails = results.filter(r => r.level === 'fail').length;
console.log(`\n${fails ? fails + ' problem(s) to fix before running.' : 'Ready to run.'}${live ? '' : '  (add --live to test each model command for real)'}\n`);
process.exit(fails ? 1 : 0);
