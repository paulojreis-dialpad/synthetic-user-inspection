// Headless as often as we can: the default, the decision, the cache, and a real probe against a site that turns headless browsers away.
import http from 'node:http'; import { pathToFileURL } from 'node:url';
export default async function ({ check, here, tmp, fs, path }) {
  const pre = await import(pathToFileURL(path.join(here, 'preflight.mjs')).href), lib = await import(pathToFileURL(path.join(here, 'lib.mjs')).href);
  check('headless: a saved profile with no headless key is not a visible adapter (headless is the default)', lib.isVisibleAdapter({ profile: '~/p' }) === false);
  check('headless: headless: false is still visible', lib.isVisibleAdapter({ profile: '~/p', headless: false }) === true);
  check('headless: no profile is never a visible adapter', lib.isVisibleAdapter({}) === false);
  check('headless: a human check, a 403 and a 429 mean headless is not welcome; a normal page does not', pre.isBlocked({ title: 'Just a moment...' }) && pre.isBlocked({ status: 403 }) && pre.isBlocked({ status: 429 }) && !pre.isBlocked({ status: 200, title: 'Help Center', text: 'Welcome' }));

  const cache = path.join(tmp, 'headless-cache.json'); process.env.SUI_HEADLESS_CACHE = cache; fs.rmSync(cache, { force: true });
  let calls = 0; const blocked = async () => { calls++; return { status: 403, title: 'Just a moment...', url: 'https://site.test/', text: '' }; }, fine = async () => { calls++; return { status: 200, title: 'Home', url: 'https://site.test/', text: 'hello' }; };
  const cfg = { browser: { profile: '~/profiles/site' } };
  const a = await pre.preflight(cfg, 'https://site.test/', { probe: blocked });
  check('headless: a site that blocks headless makes the batch visible, with a notice that a window will open', a.visible === true && /NOTICE: site\.test blocked a headless browser/.test(a.line) && /window will open/.test(a.line));
  const b = await pre.preflight(cfg, 'https://site.test/', { probe: fine });
  check('headless: the answer is remembered (the second batch does not probe again)', b.visible === true && b.cached === true && calls === 1);
  const c = await pre.preflight(cfg, 'https://site.test/', { probe: fine, fresh: true });
  check('headless: --fresh-probe tests again and a site that now lets headless in stays headless', c.visible === false && calls === 2 && /loaded without a human check/.test(c.line));
  const d = await pre.preflight(cfg, 'https://site.test/', { probe: async () => { throw new Error('browser did not start'); }, fresh: true });
  check('headless: if the probe itself fails, headless is kept and the notice says why', d.visible === false && /skipped/.test(d.line));
  const old = await pre.preflight(cfg, 'https://site.test/', { probe: blocked, fresh: true, now: Date.now() });
  const later = await pre.preflight(cfg, 'https://site.test/', { probe: fine, now: Date.now() + 25 * 3600e3 });
  check('headless: a "blocked" answer expires after a day', old.visible === true && later.cached === false && later.visible === false);

  // a real probe against a site that turns away headless browsers (their user agent says HeadlessChrome)
  const srv = http.createServer((req, res) => { const bot = /HeadlessChrome/i.test(req.headers['user-agent'] || ''); res.writeHead(bot ? 403 : 200, { 'content-type': 'text/html' }); res.end(bot ? '<title>Just a moment...</title><body>Performing security verification</body>' : '<title>Help</title><body><h1>Help center</h1><button>Search</button></body>'); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${srv.address().port}/`;
  try {
    const seen = await pre.probeOnce({ browser: { profile: path.join(tmp, 'no-such-profile') } }, url, { waitMs: 500 });
    check('headless: a real headless probe is turned away by a site that blocks headless browsers, and sees the check page', pre.isBlocked(seen) && /Just a moment/.test(seen.title));
  } finally { srv.close(); delete process.env.SUI_HEADLESS_CACHE; }
}
