// sw login: it must run when started through a symlink (the skill is often installed as one), say so when it cannot, and honour browser.localDevAssets.
import http from 'node:http'; import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url';
export default async function ({ check, here, tmp, fs, path }) {
  const login = await import(pathToFileURL(path.join(here, 'login.mjs')).href);
  const skill = path.resolve(here, '..');
  const link = path.join(tmp, 'skill-link'); try { fs.symlinkSync(skill, link); } catch {}
  const go = (cmd, args, { env = {}, until = null, ms = 20000 } = {}) => new Promise(res => {
    const p = spawn(cmd, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] }); let o = '', done = false;
    const fin = c => { if (!done) { done = true; clearTimeout(t); res({ c, o }); } };
    p.stdout.on('data', d => { o += d; if (until && until.test(o)) { p.kill(); fin(null); } }); p.stderr.on('data', d => { o += d; });
    p.on('close', fin); const t = setTimeout(() => { p.kill(); fin('timeout'); }, ms);
  });

  // started through a symlink with a missing adapter: it must complain (before: no output and exit 0, the main block was skipped)
  const viaLink = await go(process.execPath, [path.join(link, 'harness/login.mjs'), '--adapter', '/nonexistent-adapter.yaml']);
  check('login: started through a symlink it runs, and a missing adapter is an error with a message, not a silent exit 0', viaLink.c === 1 && /login did not run: .*ENOENT/.test(viaLink.o));
  const noArg = await go(process.execPath, [path.join(link, 'harness/login.mjs')]);
  check('login: without --adapter it prints the usage and exits 2', noArg.c === 2 && /usage: sw login --adapter/.test(noArg.o));
  const viaSw = await go('sh', [path.join(link, 'bin/sw'), 'login', '--adapter', '/nonexistent-adapter.yaml']);
  check('login: through bin/sw on a symlinked skill folder it also runs and says why it failed', viaSw.c === 1 && /login did not run/.test(viaSw.o));
  const noProfile = path.join(tmp, 'adapter-noprofile.yaml'); fs.writeFileSync(noProfile, 'adapter:\n  id: x\n  start: { base: "https://x.test", url: "/" }\n');
  const np = await go(process.execPath, [path.join(link, 'harness/login.mjs'), '--adapter', noProfile]);
  check('login: an adapter with no browser.profile says there is nothing to sign in to', np.c === 1 && /no browser\.profile/.test(np.o));

  // the permission: a fake browser records what login asks of it
  const calls = []; const fakeCtx = { pages: () => [{ goto: async u => calls.push(['goto', u]) }], newPage: async () => ({ goto: async u => calls.push(['goto', u]) }), grantPermissions: async (perms, o) => calls.push(['grant', perms, o?.origin]) };
  const fake = { launchPersistentContext: async (dir, opts) => { calls.push(['launch', dir.endsWith('profiles/app'), opts.headless]); return fakeCtx; } };
  const logs = []; await login.openSignIn({ start: { base: 'https://app.test', url: '/login' }, safety: { allowedHosts: ['*', 'api.test'] }, browser: { profile: '~/.synthetic-user-inspection/profiles/app', localDevAssets: true } }, fake, m => logs.push(m));
  check('login: with browser.localDevAssets it grants local-network-access for the start origin and named hosts only, and says so', calls.filter(c => c[0] === 'grant').map(c => c[2]).join() === 'https://app.test,https://api.test' && calls.every(c => c[0] !== 'grant' || c[1][0] === 'local-network-access') && logs.some(l => /Local network access is allowed/.test(l)));
  check('login: the window is visible (not headless) and opens the start page', calls.some(c => c[0] === 'launch' && c[2] === false) && calls.some(c => c[0] === 'goto' && c[1] === 'https://app.test/login'));
  calls.length = 0; await login.openSignIn({ start: { base: 'https://app.test' }, browser: { profile: '~/.synthetic-user-inspection/profiles/app' } }, fake, () => {});
  check('login: without the opt-in no permission is granted', !calls.some(c => c[0] === 'grant'));

  // for real, through a symlink, in the test-only headless mode: it opens the page, creates the profile and says the window is open
  const site = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<title>Sign in</title><body><h1>Sign in</h1></body>'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  try {
    const profile = path.join(tmp, 'login-profile'), adapter = path.join(tmp, 'adapter-login.yaml');
    fs.writeFileSync(adapter, `adapter:\n  id: x\n  start: { base: "http://127.0.0.1:${site.address().port}", url: "/" }\n  browser:\n    profile: ${profile}\n`);
    const real = await go(process.execPath, [path.join(link, 'harness/login.mjs'), '--adapter', adapter], { env: { SUI_LOGIN_TEST_HEADLESS: '1' }, until: /Window open\./ });
    check('login: through a symlink it opens the page, prints the notice and "Window open", and creates the profile' + (real.c !== null ? ': ' + real.o.slice(-200) : ''), real.c === null && /NOTICE: a browser window is opening/.test(real.o) && /Window open\./.test(real.o) && fs.existsSync(profile));
  } finally { site.close(); }
}
