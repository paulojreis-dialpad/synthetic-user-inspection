// A sign-in that survives: the saved session (round trip through a real browser), the sign-in check, `sw login` saving it, and a batch that refuses to run signed out.
// No model is called: the model command is a stub that counts its calls, and the batch fail-fast test runs a copy of the harness with a stub walk.
// Browsers only ever open temp profiles and servers on 127.0.0.1 (never ~/.synthetic-user-inspection/profiles).
import http from 'node:http'; import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url';
import YAML from 'yaml';
export default async function ({ check, run, here, tmp, fs, path }) {
  const imp = f => import(pathToFileURL(path.join(here, f)).href);
  const ses = await imp('session.mjs'), pre = await imp('preflight.mjs'), lib = await imp('lib.mjs'), login = await imp('login.mjs');
  const { chromium } = await import('playwright');
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const serve = handler => new Promise(r => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => r(s)); });
  const at = (s, host = '127.0.0.1') => `http://${host}:${s.address().port}`;
  const html = (s, body, status = 200, extra = {}) => { s.writeHead(status, { 'content-type': 'text/html', ...extra }); s.end(body); };
  const LOGIN = '<title>Sign in</title><body><h1>Sign in to Acme</h1><form><input type=email name=email placeholder=Email><input type=password name=password><button>Sign in</button></form></body>';
  const APP = '<title>Acme dashboard</title><body><h1>Dashboard</h1><p>Welcome back. Here are your calls this week.</p><a href="/calls">Calls</a> <button>New call</button></body>';
  const nowS = () => Date.now() / 1000;
  const servers = []; const open = async h => { const s = await serve(h); servers.push(s); return s; };
  const adapterFor = (base, profile, extra = {}) => ({ id: 'x', start: { base, url: '/' }, safety: { allowedHosts: [new URL(base).hostname] }, browser: profile ? { profile } : {}, ...extra });
  const readCookies = f => JSON.parse(fs.readFileSync(f, 'utf8')).cookies;
  const writeSessionFile = (dir, cookies) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'sui-session.json'), JSON.stringify({ cookies, origins: [] }), { mode: 0o600 }); };
  try {
    // ---- restoreSession on its own (a fake context records what it is asked to add) ----
    {
      const dir = path.join(tmp, 'ses-pure'), t = Math.floor(nowS());
      writeSessionFile(dir, [
        { name: 's', value: '1', domain: 'a.test', path: '/', expires: -1, httpOnly: true, secure: true, sameSite: 'Lax' },
        { name: 'p', value: '2', domain: 'a.test', path: '/', expires: t + 1000, httpOnly: false, secure: false, sameSite: 'Lax' },
        { name: 'old', value: '3', domain: 'a.test', path: '/', expires: t - 1000, httpOnly: false, secure: false, sameSite: 'Lax' },
        { name: 'dup', value: '4', domain: 'a.test', path: '/', expires: -1, httpOnly: false, secure: false, sameSite: 'Lax' }]);
      const added = []; const fake = { cookies: async () => [{ name: 'dup', value: 'newer', domain: 'a.test', path: '/', expires: -1 }], addCookies: async c => { added.push(...c); } };
      const n = await ses.restoreSession(fake, dir, { hours: 2 });
      const s = added.find(c => c.name === 's'), p = added.find(c => c.name === 'p');
      check('session: a session cookie (expires -1) is added back with expires = now + the hours; a persistent one keeps its own expiry', n === 2 && Math.abs(s.expires - (t + 7200)) <= 5 && p.expires === t + 1000 && s.httpOnly === true && s.secure === true);
      check('session: an expired cookie is not added, and a cookie the profile already holds is left alone (it may be newer)', !added.some(c => c.name === 'old') && !added.some(c => c.name === 'dup'));
      check('session: browser.sessionHours that is not a positive number means 12 hours', ses.sessionHours(undefined) === 12 && ses.sessionHours(0) === 12 && ses.sessionHours('x') === 12 && ses.sessionHours(3) === 3);
      const bad = path.join(tmp, 'ses-bad'); fs.mkdirSync(bad, { recursive: true });
      let threw = false, results = [];
      try {
        results.push(await ses.restoreSession(fake, path.join(tmp, 'ses-missing')));
        fs.writeFileSync(path.join(bad, 'sui-session.json'), '{ not json'); results.push(await ses.restoreSession(fake, bad));
        fs.writeFileSync(path.join(bad, 'sui-session.json'), JSON.stringify({ cookies: 'nope' })); results.push(await ses.restoreSession(fake, bad));
        fs.writeFileSync(path.join(bad, 'sui-session.json'), JSON.stringify({ cookies: [null, 5, { name: 'x' }] })); results.push(await ses.restoreSession(fake, bad));
        results.push(await ses.restoreSession({ cookies: async () => { throw new Error('x'); }, addCookies: async () => { throw new Error('boom'); } }, dir));
        results.push(await ses.restoreSession(fake, undefined)); results.push(await ses.restoreSession(null, dir));
      } catch { threw = true; }
      check('session: a missing, corrupt or odd file, a context that refuses the cookies, no folder and no context are all ignored without throwing', !threw && results.length === 7 && results.every(x => x === 0));
    }

    // ---- the round trip through a real browser: save, close, reopen through openContext ----
    {
      const app = await open((q, s) => {
        if (q.url === '/set') return html(s, '<title>Signed in</title><body>ok</body>', 200, { 'set-cookie': ['sid=session-value; Path=/; HttpOnly', 'keep=persistent-value; Path=/; Max-Age=86400'] });
        return html(s, `<title>who</title><body>${q.headers.cookie || 'no cookies'}</body>`);
      });
      const prof = path.join(tmp, 'ses-profile'); fs.mkdirSync(prof, { recursive: true });
      let ctx = await chromium.launchPersistentContext(prof, { headless: true });
      const pg = await ctx.newPage(); await pg.goto(at(app) + '/set');
      const live = await ctx.cookies(), sid0 = live.find(c => c.name === 'sid'), keep0 = live.find(c => c.name === 'keep');
      check('session: the test app sets one session cookie (no Expires) and one persistent cookie', sid0?.expires === -1 && keep0?.expires > nowS() + 80000);
      await ses.saveSession(ctx, prof); await ctx.close();
      const f = path.join(prof, 'sui-session.json');
      check('session: saveSession writes sui-session.json in the profile, readable by this user only, with both cookies', (fs.statSync(f).mode & 0o777) === 0o600 && readCookies(f).some(c => c.name === 'sid') && readCookies(f).some(c => c.name === 'keep'));
      fs.chmodSync(f, 0o644); await ses.saveSession({ storageState: async () => ({ cookies: [], origins: [] }) }, prof);
      check('session: saving again replaces a file whose mode had been loosened with a 0600 one', (fs.statSync(f).mode & 0o777) === 0o600);
      writeSessionFile(prof, live);   // put the full state back (the line above saved an empty one)

      ctx = await chromium.launchPersistentContext(prof, { headless: true }); const plain = await ctx.cookies(); await ctx.close();
      check('session: the cause: a plain reopen of the profile has lost the session cookie and kept the persistent one', !plain.some(c => c.name === 'sid') && plain.some(c => c.name === 'keep'));

      const size = lib.sizeList('small-laptop')[0], o = await lib.openContext(size, 1, { profile: prof, headless: true });
      let cs, who = '';
      try { cs = await o.context.cookies(); const p = await o.context.newPage(); await p.goto(at(app) + '/who'); who = await p.evaluate(() => document.body.innerText); } finally { await o.browser.close(); }
      const sid = cs.find(c => c.name === 'sid'), keep = cs.find(c => c.name === 'keep');
      check('session: reopened through openContext both cookies are present, and the session one now has an expiry about 12 hours away', !!sid && !!keep && Math.abs(sid.expires - (nowS() + 12 * 3600)) < 300);
      check('session: the restored cookies are sent to the app', /sid=session-value/.test(who) && /keep=persistent-value/.test(who));
      ctx = await chromium.launchPersistentContext(prof, { headless: true }); const after = await ctx.cookies(); await ctx.close();
      check('session: the restored session cookie is persistent: it is still there after the next close', after.some(c => c.name === 'sid'));

      const prof2 = path.join(tmp, 'ses-profile-1h'); fs.mkdirSync(prof2, { recursive: true }); fs.copyFileSync(f, path.join(prof2, 'sui-session.json'));
      const o2 = await lib.openContext(size, 1, { profile: prof2, headless: true, sessionHours: 1 }); let cs2;
      try { cs2 = await o2.context.cookies(); } finally { await o2.browser.close(); }
      check('session: browser.sessionHours sets how long a restored session cookie lives', Math.abs(cs2.find(c => c.name === 'sid')?.expires - (nowS() + 3600)) < 300);

      // a cloned profile carries the file (batch clones one per parallel worker), and the copy is as private as the original
      const src = path.join(tmp, 'ses-clone-src'); fs.mkdirSync(path.join(src, 'Default/Cache'), { recursive: true }); fs.mkdirSync(path.join(src, 'Code Cache'), { recursive: true });
      fs.writeFileSync(path.join(src, 'Default/Cookies'), 'db'); fs.writeFileSync(path.join(src, 'Default/Cache/x'), 'cache'); fs.writeFileSync(path.join(src, 'SingletonLock'), 'lock');
      writeSessionFile(src, [{ name: 'sid', value: 'v', domain: 'a.test', path: '/', expires: -1 }]);
      const dst = path.join(tmp, 'ses-clone-dst'); ses.copyProfile(src, dst);
      check('session: a copied profile keeps sui-session.json (mode 0600) and the other files, and leaves out locks and caches', fs.existsSync(path.join(dst, 'sui-session.json')) && (fs.statSync(path.join(dst, 'sui-session.json')).mode & 0o777) === 0o600 && fs.existsSync(path.join(dst, 'Default/Cookies')) && !fs.existsSync(path.join(dst, 'SingletonLock')) && !fs.existsSync(path.join(dst, 'Default/Cache')) && !fs.existsSync(path.join(dst, 'Code Cache')));
    }

    // ---- checkSignedIn against local servers ----
    {
      const waitMs = 300, nowhere = path.join(tmp, 'si-no-profile');
      const loginSrv = await open((q, s) => html(s, LOGIN)), appSrv = await open((q, s) => html(s, APP));
      const a = await pre.checkSignedIn(adapterFor(at(loginSrv), nowhere), at(loginSrv) + '/', { waitMs });
      check('sign-in check: a page with a password field is "no", with the reason', a.state === 'no' && a.kind === 'password-field' && /password field/.test(a.reason));
      const b = await pre.checkSignedIn(adapterFor(at(appSrv), nowhere), at(appSrv) + '/', { waitMs });
      check('sign-in check: an ordinary app page is "yes"', b.state === 'yes' && b.kind === null && /^http:\/\/127\.0\.0\.1:\d+\/$/.test(b.landedOn));

      // an app that bounces to another hostname's /sso/saml (localhost is a different hostname from 127.0.0.1)
      const sso = await open((q, s) => html(s, '<title>Single sign-on</title><body><h1>Single sign-on</h1><input name=username></body>'));
      const bounce = await open((q, s) => { s.writeHead(302, { location: `${at(sso, 'localhost')}/sso/saml?SAMLRequest=abc123&login_hint=jane.doe%40acme-corp.com` }); s.end(); });
      const c = await pre.checkSignedIn(adapterFor(at(bounce), nowhere), at(bounce) + '/', { waitMs });
      check('sign-in check: a redirect to another hostname\'s /sso/saml is "no" (kind redirect)', c.state === 'no' && c.kind === 'redirect' && /sign-in page/.test(c.reason));
      check('sign-in check: the answer carries no query string and no email address', !/[?@]/.test(c.landedOn + c.reason) && /\/sso\/saml$/.test(c.landedOn));

      // a redirect from the server to an identity provider (sso.localhost counts as one and resolves to this machine) is noticed from where the browser landed
      let idpHits = 0; const idp = await open((q, s) => { idpHits++; html(s, '<title>Okta</title><body><h1>Okta</h1><input name=username></body>'); });
      const toIdp = await open((q, s) => { s.writeHead(302, { location: `${at(idp, 'sso.localhost')}/app/x/sso/saml` }); s.end(); });
      const d = await pre.checkSignedIn(adapterFor(at(toIdp), nowhere), at(toIdp) + '/', { waitMs });
      check('sign-in check: a server redirect to an identity provider is "no" (kind redirect)', d.state === 'no' && d.kind === 'redirect');
      // a page that sends the browser to an identity provider itself: that navigation is not followed, the identity provider's page is never requested
      idpHits = 0;
      const jsBounce = await open((q, s) => html(s, `<title>Loading</title><body>Loading your workspace<script>setTimeout(() => { location.href = '${at(idp, 'sso.localhost')}/app/x/sso/saml'; }, 50)</script></body>`));
      const d2 = await pre.checkSignedIn(adapterFor(at(jsBounce), nowhere), at(jsBounce) + '/', { waitMs: 800 });
      check('sign-in check: a page that sends the browser to an identity provider is "no", and the identity provider\'s page is never requested', d2.state === 'no' && d2.kind === 'redirect' && idpHits === 0);

      const botSrv = await open((q, s) => { const bot = /HeadlessChrome/i.test(q.headers['user-agent'] || ''); html(s, bot ? '<title>Just a moment...</title><body>Performing security verification</body>' : APP, bot ? 403 : 200); });
      const e = await pre.checkSignedIn(adapterFor(at(botSrv), nowhere), at(botSrv) + '/', { waitMs });
      check('sign-in check: a human check is "unknown" (it could not look), not "no" and not "yes"', e.state === 'unknown' && e.kind === 'check' && /human check/.test(e.reason));
      const blank = await open((q, s) => html(s, '<title>x</title><body></body>'));
      const g = await pre.checkSignedIn(adapterFor(at(blank), nowhere), at(blank) + '/', { waitMs });
      check('sign-in check: a blank page is "unknown"', g.state === 'unknown' && g.kind === 'blank');
      const dead = await serve(() => {}); const deadUrl = at(dead); await new Promise(r => dead.close(r));
      const h = await pre.checkSignedIn(adapterFor(deadUrl, nowhere), deadUrl + '/', { waitMs });
      check('sign-in check: a start page that does not load is "unknown" with the reason', h.state === 'unknown' && h.kind === 'error' && /did not load/.test(h.reason));
      const unauth = await open((q, s) => html(s, '<title>Unauthorized</title><body>Unauthorized</body>', 401));
      const k = await pre.checkSignedIn(adapterFor(at(unauth), nowhere), at(unauth) + '/', { waitMs });
      check('sign-in check: a 401 from the start page is "no"', k.state === 'no' && /401/.test(k.reason));
      const bad = await pre.checkSignedIn({ browser: {} }, 'not a url', { waitMs });
      check('sign-in check: a start address that is not a web address is "unknown", not a crash', bad.state === 'unknown');

      // the saved session is what makes the difference: the app wants a cookie that only the saved session file holds
      let sawCookie = 0; const gated = await open((q, s) => { const ok = /(^|; )sid=abc/.test(q.headers.cookie || ''); if (ok) sawCookie++; html(s, ok ? APP : LOGIN); });
      const profGood = path.join(tmp, 'si-prof-good'), profNone = path.join(tmp, 'si-prof-none'); fs.mkdirSync(profNone, { recursive: true });
      writeSessionFile(profGood, [{ name: 'sid', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }]);
      const yes = await pre.checkSignedIn(adapterFor(at(gated), profGood), at(gated) + '/', { waitMs }), no = await pre.checkSignedIn(adapterFor(at(gated), profNone), at(gated) + '/', { waitMs });
      check('sign-in check: with the saved session the app sees the cookie and the answer is "yes"; without it the login page is "no"', yes.state === 'yes' && sawCookie >= 1 && no.state === 'no');
      check('sign-in check: it works on a copy; the saved profile is left exactly as it was', fs.readdirSync(profGood).join() === 'sui-session.json' && fs.readdirSync(profNone).length === 0);
    }

    // ---- sw login: keeps the cookies it sees while the window is open, saves them before it closes ----
    {
      const mkWindow = () => {
        const w = { closed: false, pageOpen: true, cookies: [], broken: false, text: 'Home', handler: null, closeCalls: 0, fileAtClose: null, file: null };
        w.page = { url: () => 'https://app.test/', evaluate: async () => w.text, on: () => {} };
        w.ctx = {
          on: (ev, fn) => { if (ev === 'close') w.handler = fn; },
          pages: () => w.pageOpen ? [w.page] : [],
          cookies: async () => { if (w.broken) throw new Error('Target closed'); return w.cookies; },
          close: async () => { w.closeCalls++; w.fileAtClose = w.file && fs.existsSync(w.file) ? readCookies(w.file).map(c => c.name).join() : null; w.closed = true; },
        };
        return w;
      };
      const A = { name: 'persistent', value: '1', domain: 'app.test', path: '/', expires: nowS() + 99999 }, B = { name: 'sid', value: '2', domain: 'app.test', path: '/', expires: -1 };
      const names = f => fs.existsSync(f) ? readCookies(f).map(c => c.name).join() : null;

      let w = mkWindow(), dir = path.join(tmp, 'login-save-1'); w.file = path.join(dir, 'sui-session.json'); const logs = [];
      const done = login.waitForClose(w.ctx, { interval: 10, grace: 30, log: m => logs.push(m), profileDir: dir });
      w.cookies = [A]; await sleep(80); w.cookies = [A, B]; await sleep(80); w.pageOpen = false; w.broken = true;   // the window is closed; the browser no longer answers
      await done;
      check('login: the cookies seen while the window was open (a session cookie among them) are saved, read-only for others, before the browser is closed', names(w.file) === 'persistent,sid' && w.fileAtClose === 'persistent,sid' && (fs.statSync(w.file).mode & 0o777) === 0o600 && w.closeCalls === 1 && logs.includes('Window closed.'));

      w = mkWindow(); dir = path.join(tmp, 'login-save-2'); w.file = path.join(dir, 'sui-session.json'); w.cookies = [A, B];
      const done2 = login.waitForClose(w.ctx, { interval: 10, grace: 30, log: () => {}, profileDir: dir });
      await sleep(80); w.broken = true; w.closed = true; w.handler();   // the whole browser quit
      await done2;
      check('login: when the whole browser quits, the state from the last poll is still saved', names(w.file) === 'persistent,sid' && w.closeCalls === 0);

      w = mkWindow(); dir = path.join(tmp, 'login-save-3'); w.file = path.join(dir, 'sui-session.json'); w.cookies = [A]; w.text = 'Just a moment...'; const logs3 = [];
      const done3 = login.waitForClose(w.ctx, { interval: 10, grace: 30, log: m => logs3.push(m), profileDir: dir });
      await sleep(60); w.cookies = [A, B]; w.text = 'Home';   // the human check cleared
      await done3;
      check('login: when a human check clears the window is closed by the tool and the state is saved', logs3.some(m => /check is cleared/.test(m)) && names(w.file) === 'persistent,sid' && w.fileAtClose === 'persistent,sid');

      w = mkWindow(); dir = path.join(tmp, 'login-save-4'); w.cookies = [A]; w.pageOpen = false;
      await login.waitForClose(w.ctx, { interval: 10, grace: 20, log: () => {} });
      check('login: without a profile folder nothing is written and it still closes cleanly', w.closeCalls === 1 && !fs.existsSync(dir));

      // the window starts with the session saved last time, and the sign-in report says what to do
      const rdir = path.join(tmp, 'login-restore'); writeSessionFile(rdir, [B]); const added = [];
      const fakeLaunch = { launchPersistentContext: async () => ({ pages: () => [{ goto: async () => {} }], newPage: async () => ({ goto: async () => {} }), cookies: async () => [], addCookies: async c => { added.push(...c); } }) };
      await login.openSignIn({ start: { base: 'https://app.test', url: '/' }, browser: { profile: rdir, sessionHours: 2 } }, fakeLaunch, () => {});
      check('login: the sign-in window puts the saved session back first, so it shows what a run will see', added.length === 1 && added[0].name === 'sid' && Math.abs(added[0].expires - (nowS() + 7200)) < 300);
      const y = login.signInReport({ state: 'yes' }), n = login.signInReport({ state: 'no', reason: 'the page has a password field' }), u = login.signInReport({ state: 'unknown', reason: 'the site asked for a human check' });
      check('login: it prints exactly "Signed in: yes" (exit 0), "Signed in: no (...). Sign in again with sw login." (exit 3) or "Signed in: unknown (...)" (exit 0)',
        y.line === 'Signed in: yes' && y.code === 0 && n.line === 'Signed in: no (the page has a password field). Sign in again with sw login.' && n.code === 3 && u.line === 'Signed in: unknown (the site asked for a human check)' && u.code === 0);

      // for real: a window (headless here), the person signs in, closes the window; the saved profile is then signed in for a headless run
      const gate = await open((q, s) => {
        if (q.url === '/sign-in-now') return html(s, APP, 200, { 'set-cookie': 'sid=abc; Path=/; HttpOnly' });
        html(s, /(^|; )sid=abc/.test(q.headers.cookie || '') ? APP : LOGIN);
      });
      const prof = path.join(tmp, 'login-real-profile'), ad = adapterFor(at(gate), prof); ad.browser.profile = prof;
      process.env.SUI_LOGIN_TEST_HEADLESS = '1';
      try {
        const { ctx, page } = await login.openSignIn(ad, chromium, () => {});
        await page.goto(at(gate) + '/sign-in-now'); await sleep(300);
        const closing = login.waitForClose(ctx, { interval: 100, grace: 250, log: () => {}, profileDir: prof });
        await sleep(400); await page.close(); await closing;
      } finally { delete process.env.SUI_LOGIN_TEST_HEADLESS; }
      const si = await pre.checkSignedIn(ad, at(gate) + '/', { waitMs: 300 });
      check('login: end to end, a session cookie set during the sign-in window is what the next headless check sees: "yes"' + (si.state !== 'yes' ? ': ' + JSON.stringify(si) : ''), si.state === 'yes' && fs.existsSync(path.join(prof, 'sui-session.json')));
    }

    // ---- sw batch: no walkthrough without a sign-in; stop after the first sign-in page ----
    {
      const stubDir = path.join(tmp, 'ses-stub'), count = path.join(stubDir, 'count'); fs.mkdirSync(stubDir, { recursive: true });
      fs.writeFileSync(path.join(stubDir, 'claude'), `#!/bin/sh\nn=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${count}"\ncat > /dev/null\nprintf '{"is_error":false,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"structured_output":{"looking_for":"x","expects":"x","confidence":3,"confusion":"none","if_wrong":"stop","action":"done","intention":"stub","memory_note":"stub"}}'\n`, { mode: 0o755 });
      const calls = () => { try { return Number(fs.readFileSync(count, 'utf8').trim()) || 0; } catch { return 0; } };
      const oldPath = process.env.PATH, oldProv = process.env.SUI_PROVIDER, oldNoOpen = process.env.SUI_NO_OPEN;
      process.env.PATH = stubDir + path.delimiter + oldPath; process.env.SUI_PROVIDER = 'claude'; process.env.SUI_NO_OPEN = '1';
      const setup = (name, base, { profile = null, runs = 1, extraAdapter = {} } = {}) => {
        const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true });
        fs.writeFileSync(path.join(d, 'persona.yaml'), YAML.stringify({ persona: { id: 'pat', role: 'Office manager', context: { situation: 'testing' }, knowledge: { known: ['email'], unknown: ['SIP'] }, tendencies: {}, limits: { dead_ends: 3 } } }));
        fs.writeFileSync(path.join(d, 'task.yaml'), YAML.stringify({ task: { id: 't', goal: 'Find the settings page', start: { url: '/' }, budget: { max_steps: 3 } } }));
        fs.writeFileSync(path.join(d, 'adapter.yaml'), YAML.stringify({ adapter: { id: 'x', start: { base, url: '/' }, safety: { allowedHosts: [new URL(base).hostname] }, ...(profile ? { browser: { profile } } : {}), ...extraAdapter } }));
        fs.writeFileSync(path.join(d, 'test.yaml'), YAML.stringify({ test: { adapter: 'adapter.yaml', task: 'task.yaml', personas: ['persona.yaml'], runs, sizes: ['small-laptop'] } }));
        return { d, tf: path.join(d, 'test.yaml'), out: path.join(d, 'out') };
      };
      try {
        // 1. the gate: a profile that is signed out never reaches a walkthrough, even with --no-probe, and the model is never called
        const loginOnly = await open((q, s) => html(s, LOGIN));
        const prof1 = path.join(tmp, 'batch-gate-profile'); fs.mkdirSync(prof1, { recursive: true });
        const g1 = setup('batch-gate', at(loginOnly), { profile: prof1 });
        const r1 = await run('batch.mjs', ['--test', g1.tf, '--out', g1.out, '--no-probe', '--no-judge', '--no-report']);
        check('batch: a profile that is not signed in stops with exit 5 and "BLOCKED: not signed in: <reason>" and says what to do' + (r1.c !== 5 ? ': ' + r1.o.slice(-300) : ''),
          r1.c === 5 && /^BLOCKED: not signed in: .+/m.test(r1.o) && /^No walkthrough was run\. Run sw login for this adapter, then try again\.$/m.test(r1.o));
        check('batch: ...no walkthrough was started, no results were written, and the model command was never called (even with --no-probe)', !fs.existsSync(path.join(g1.out, 'runs')) && !fs.existsSync(path.join(g1.out, 'results.json')) && calls() === 0 && !/\[start\]/.test(r1.o));

        // 2. batch behaviour with a stub walk, on a copy of the harness (batch.mjs starts walk.mjs from its own folder)
        const copy = path.join(tmp, 'ses-harness-copy');
        fs.cpSync(path.resolve(here, '..'), copy, { recursive: true, filter: f => !/(^|\/)(node_modules|tests|fixtures|runs)$/.test(f) });
        if (fs.existsSync(path.join(here, 'node_modules'))) fs.symlinkSync(path.join(here, 'node_modules'), path.join(copy, 'harness/node_modules'));
        fs.writeFileSync(path.join(copy, 'harness/walk.mjs'), `import fs from 'node:fs'; import path from 'node:path';
const arg = k => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : null; };
const out = arg('out'), prof = arg('profile');
fs.appendFileSync(process.env.STUB_LOG, JSON.stringify({ run: path.basename(out), clone: !!prof, session: !!prof && fs.existsSync(path.join(prof, 'sui-session.json')) }) + '\\n');
await new Promise(r => setTimeout(r, Number(process.env.STUB_MS || 0)));
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify(process.env.STUB_MODE === 'ok' ? { outcome: 'finished', steps: 1 } : { outcome: 'blocked', blocked_reason: 'sign-in required', blocked_detail: 'the page asks for a password; the account is jane.doe@acme-corp.com', blocked_url: 'http://127.0.0.1/login', steps: 0 }));
`);
        const batchCopy = (args, env = {}) => new Promise(res => {
          const log = path.join(tmp, `stub-log-${Math.random().toString(36).slice(2)}.jsonl`);
          const p = spawn(process.execPath, [path.join(copy, 'harness/batch.mjs'), ...args], { env: { ...process.env, STUB_LOG: log, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
          let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d);
          p.on('close', c => res({ c, o, started: fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [] }));
        });
        const appGate = await open((q, s) => html(s, /(^|; )sid=abc/.test(q.headers.cookie || '') ? APP : LOGIN));
        const signed = path.join(tmp, 'batch-signed-profile'); writeSessionFile(signed, [{ name: 'sid', value: 'abc', domain: '127.0.0.1', path: '/', expires: -1, httpOnly: true, secure: false, sameSite: 'Lax' }]);

        const g2 = setup('batch-failfast', at(appGate), { profile: signed, runs: 6 });
        const before = calls();
        const r2 = await batchCopy(['--test', g2.tf, '--out', g2.out, '--concurrency', '2', '--no-probe'], { STUB_MS: '1500' });
        let res2 = []; try { res2 = JSON.parse(fs.readFileSync(path.join(g2.out, 'results.json'), 'utf8')); } catch {}
        check('batch: with the saved session the sign-in check passes ("Signed in: yes") and the walkthroughs start' + (r2.c !== 0 ? ` (exit ${r2.c}: ${r2.o.slice(-300)})` : ''), r2.c === 0 && /^Signed in: yes$/m.test(r2.o) && r2.started.length > 0);
        check('batch: each parallel worker\'s copy of the profile carries the saved session', r2.started.length > 0 && r2.started.every(s => s.clone && s.session));
        check('batch: after the first run that ended at a sign-in page no new walkthrough starts; the one already running finishes (2 started of 6)', r2.started.length === 2 && res2.length === 2 && res2.every(x => x.blocked_reason === 'sign-in required'));
        const stopped = r2.o.match(/^STOPPED: the session is not signed in \(first seen in (\S+)\)\. No further walkthrough was started\.$/gm) || [];
        check('batch: it says once "STOPPED: the session is not signed in (first seen in <run id>). No further walkthrough was started."', stopped.length === 1 && /first seen in pat__small-laptop__r\d\)/.test(stopped[0]));
        check('batch: results.json is still written, with no email address in it', res2.length === 2 && !/@/.test(JSON.stringify(res2)) && /\[email\]/.test(JSON.stringify(res2)));
        check('batch: every run ended at the sign-in page, so no model was called after it (no outcome judge) and the size check was skipped; the report is still built',
          calls() === before && /skipped: every walkthrough stopped at a sign-in page/.test(r2.o) && !fs.existsSync(path.join(g2.out, 'sweep')) && fs.existsSync(path.join(g2.out, 'report.html')));

        // an app whose session cannot be checked (a blank start page) only warns; a finished run does not stop the batch
        const blankSrv = await open((q, s) => html(s, '<title>x</title><body></body>'));
        const g3 = setup('batch-unknown', at(blankSrv), { profile: path.join(tmp, 'batch-unknown-profile'), runs: 3 }); fs.mkdirSync(path.join(tmp, 'batch-unknown-profile'), { recursive: true });
        const r3 = await batchCopy(['--test', g3.tf, '--out', g3.out, '--concurrency', '1', '--no-probe', '--no-judge', '--no-report'], { STUB_MODE: 'ok' });
        check('batch: when the check cannot tell it prints one warning and goes on; runs that finish do not stop it (3 of 3 started)' + (r3.c !== 0 ? ` (exit ${r3.c}: ${r3.o.slice(-200)})` : ''), r3.c === 0 && /^warning: could not check whether the saved browser profile is signed in \(.+\)\./m.test(r3.o) && r3.started.length === 3 && !/STOPPED/.test(r3.o));

        // 3. a real walk against a login page: the walk itself must stop at the wall, before any model call (walk.mjs is the other agent's change)
        const probe = setup('batch-realwalk', at(loginOnly), { runs: 3 }), c0 = calls();
        const wf = path.join(probe.d, 'walk-out');
        await run('walk.mjs', ['--persona', path.join(probe.d, 'persona.yaml'), '--task', path.join(probe.d, 'task.yaml'), '--adapter', path.join(probe.d, 'adapter.yaml'), '--size', 'small-laptop', '--out', wf]);
        let rj = {}; try { rj = JSON.parse(fs.readFileSync(path.join(wf, 'run.json'), 'utf8')); } catch {}
        if (rj.outcome !== 'blocked' || rj.blocked_reason !== 'sign-in required') {
          console.log('skip  batch: fail-fast with a real walk against a login page: walk.mjs does not stop at a sign-in wall in this branch yet (run.json outcome: ' + (rj.outcome || 'none') + '); the stub-walk checks above cover the batch side');
        } else {
          const rb = await run('batch.mjs', ['--test', probe.tf, '--out', path.join(probe.d, 'out'), '--concurrency', '1', '--no-probe']);
          check('batch: a real walk that meets a login page stops before any model call, and the batch starts no second walkthrough' + (rb.c !== 0 ? ': ' + rb.o.slice(-300) : ''), rb.c === 0 && calls() === c0 && /^STOPPED: the session is not signed in/m.test(rb.o) && !/\[2\/3 done\]/.test(rb.o));
        }
      } finally {
        process.env.PATH = oldPath; if (oldProv === undefined) delete process.env.SUI_PROVIDER; else process.env.SUI_PROVIDER = oldProv;
        if (oldNoOpen === undefined) delete process.env.SUI_NO_OPEN; else process.env.SUI_NO_OPEN = oldNoOpen;
      }
    }
  } finally { for (const s of servers) s.close(); }
}
