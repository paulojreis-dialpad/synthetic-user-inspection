// Same-machine files: noticing that a page could not load them, and the opt-in permission for the tool's own browser (adapter browser.localDevAssets).
import http from 'node:http'; import { pathToFileURL } from 'node:url';
export default async function ({ check, run, here, tmp, fs, path }) {
  const la = await import(pathToFileURL(path.join(here, 'localassets.mjs')).href), lib = await import(pathToFileURL(path.join(here, 'lib.mjs')).href), pre = await import(pathToFileURL(path.join(here, 'preflight.mjs')).href);
  const ev = (kind, url, o = {}) => ({ kind, url, ...o });

  // ---- pure ----
  check('local assets: localhost, 127.x, ::1, 0.0.0.0 and *.localhost are this machine; a public host and a LAN address are not', ['localhost', '127.0.0.1', '[::1]', '0.0.0.0', 'app.localhost'].every(la.isLocalHost) && !la.isLocalHost('example.com') && !la.isLocalHost('192.168.1.5'));
  const bothFail = la.summarizeLocalAssets([ev('failed', 'https://localhost:9000/static/a.js', { reason: 'net::ERR_SSL_PROTOCOL_ERROR' }), ev('failed', 'http://localhost:9000/static/a.js', { reason: 'net::ERR_FAILED' }), { kind: 'console', text: "Access to script at 'http://localhost:9000/static/a.js' from origin 'https://app.test' has been blocked by CORS policy: Private Network Access" }]);
  check('local assets: a file that fails over https and over http is one failed file, and the browser blocking it is noticed', bothFail.failedCount === 1 && bothFail.blockedByBrowser === true && bothFail.blocking === true && bothFail.failed[0].count === 2);
  const retried = la.summarizeLocalAssets([ev('failed', 'https://localhost:9000/static/a.js', { reason: 'net::ERR_SSL_PROTOCOL_ERROR' }), ev('ok', 'http://localhost:9000/static/a.js', { status: 200 })]);
  check('local assets: https tried first and http then works is not a failure', retried.failedCount === 0 && retried.blocking === false);
  check('local assets: a 404 from this machine is a failure; requests to other hosts are ignored', la.summarizeLocalAssets([ev('http', 'http://127.0.0.1:3000/x.css', { status: 404 }), ev('failed', 'https://cdn.example.com/y.js', { reason: 'net::ERR_FAILED' })]).failedCount === 1);
  const hintText = 'Is this page missing styles? Make sure your local development webserver is running';
  check('local assets: the page saying "Is this page missing styles? ..." blocks when no file from this machine loaded, but not when some did (it is a static fallback then)', la.summarizeLocalAssets([], { pageText: hintText }).blocking === true && la.summarizeLocalAssets([ev('ok', 'http://localhost:9000/static/a.js', { status: 200 })], { pageText: hintText }).blocking === false && la.summarizeLocalAssets([], { pageText: 'Welcome' }).blocking === false);
  const off = la.describeLocalAssets(bothFail, { localDevAssets: false }), on = la.describeLocalAssets(bothFail, { localDevAssets: true });
  check('local assets: the message says what failed, why it matters, and names the adapter setting', /localhost:9000\/static\/a\.js/.test(off) && /broken page/.test(off) && /browser\.localDevAssets: true/.test(off) && /Chromium only/.test(off));
  check('local assets: with the permission already on, the message says the dev server is probably not running instead', /already allowed/.test(on) && /dev server is probably not running/.test(on) && !/set browser\.localDevAssets/.test(on));
  check('local assets: nothing wrong gives no message', la.describeLocalAssets({ blocking: false }) === null);
  check('local assets: the permission origins are the start page and named hosts, never a wildcard', JSON.stringify(la.localDevOrigins({ start: { base: 'https://app.test' }, safety: { allowedHosts: ['*', 'api.test', '*.cdn.test'] } })) === JSON.stringify(['https://app.test', 'https://api.test']));

  // ---- a real browser: a page on a public-looking origin loads its bundle from a dev server on this machine ----
  const dev = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/javascript' }); s.end('window.__loaded=1;'); });
  await new Promise(r => dev.listen(0, '127.0.0.1', r)); const port = dev.address().port;
  const html = `<title>app</title><body>hello<script src="https://localhost:${port}/a.js" onerror="var x=document.createElement('script');x.src='http://localhost:${port}/a.js';document.head.appendChild(x)"></script></body>`;
  const phone = lib.sizeList('small-laptop')[0];
  async function open(cfg, size = phone) {
    const { browser, context, engine } = await lib.openContext(size, 1, cfg);
    await context.route('https://app.example.test/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: html }));
    const page = await context.newPage(), watch = la.watchLocalAssets(page);
    await page.goto('https://app.example.test/', { waitUntil: 'load' }).catch(() => {}); await page.waitForTimeout(1200);
    const loaded = await page.evaluate(() => window.__loaded || 0), summary = await watch.summary(); await browser.close(); return { loaded, summary, engine };
  }
  try {
    const def = await open(null);
    check('local assets: by default a browser the tool starts blocks the dev-server bundle, and the watcher says so', def.loaded === 0 && def.summary.blocking && def.summary.failedCount >= 1);
    const allowed = await open({ localDevAssets: true, localDevOrigins: ['https://app.example.test'] });
    check('local assets: with browser.localDevAssets the bundle loads and nothing is reported', allowed.loaded === 1 && allowed.summary.blocking === false && /local network access allowed/.test(allowed.engine));
    const wrong = await open({ localDevAssets: true, localDevOrigins: ['https://other.example.test'] });
    check('local assets: the permission is scoped to the named origins (another origin stays blocked)', wrong.loaded === 0 && wrong.summary.blocking);
    const web = await open({ localDevAssets: true, localDevOrigins: ['https://app.example.test'] }, lib.sizeList('big-phone')[0]);
    check('local assets: a WebKit preset with the permission on runs in Chromium and says so', web.loaded === 1 && /needs Chromium/.test(web.engine));
  } finally { dev.close(); }

  // ---- scan and the batch preflight on a page whose dev server is missing ----
  const site = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<title>Login</title><body><h1>Sign in</h1><p>Is this page missing styles? Make sure your local development webserver is running</p><script src="http://127.0.0.1:1/static/compiled/single.js"></script></body>'); });
  await new Promise(r => site.listen(0, '127.0.0.1', r)); const url = `http://127.0.0.1:${site.address().port}/`;
  try {
    const sc = await run('scan.mjs', [url]); const j = JSON.parse(sc.o.slice(sc.o.indexOf('{')));
    check('local assets: sw scan reports a blocking finding for a page whose same-machine files failed, in the notes and in `blocking`', Array.isArray(j.blocking) && j.blocking.length === 1 && /^BLOCKING:/.test(j.notes[0]) && j.localAssets?.failedCount >= 1 && j.reachable === true);
    const as = await pre.assetPreflight({ start: { base: url, url: '/' } }, url, { waitMs: 500 });
    check('local assets: the batch preflight sees the same failure before any walkthrough', as.blocking === true && as.failed.some(f => /single\.js/.test(f.url)));
  } finally { site.close(); }

  // a page that shows almost nothing because its same-machine script failed: the size check errors out but still says why
  const bare = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<title>x</title><body><script src="http://127.0.0.1:1/static/compiled/app.js"></script></body>'); });
  await new Promise(r => bare.listen(0, '127.0.0.1', r));
  try {
    const sd = path.join(tmp, 'la-sweep'); fs.mkdirSync(sd, { recursive: true }); const sf = path.join(sd, 'screens.json'); fs.writeFileSync(sf, JSON.stringify([{ id: 'start', url: `http://127.0.0.1:${bare.address().port}/` }]));
    process.env.SUI_LOAD_WAIT_MS = '1500'; const sr = await run('sweep.mjs', ['--screens', sf, '--out', sd, '--base', '', '--sizes', 'small-laptop']); delete process.env.SUI_LOAD_WAIT_MS;
    const cell = JSON.parse(fs.readFileSync(path.join(sd, 'size-grid.json'), 'utf8'))[0];
    check('local assets: a page that stays blank because its same-machine script failed is recorded with the reason, not only as "a loading screen?"' + (sr.c ? ': ' + sr.o.slice(-150) : ''), !!cell.error && cell.localAssets?.blocking === true && /app\.js/.test(JSON.stringify(cell.localAssets.failed)));
    check('local assets: the size check says so on the terminal', /LOCAL ASSETS: .*app\.js/.test(sr.o));
  } finally { bare.close(); }

  // ---- the report says so ----
  const dir = path.join(tmp, 'la-report'); fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true }); fs.mkdirSync(path.join(dir, 'sweep'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'results.json'), '[]'); fs.writeFileSync(path.join(dir, 'inputs/adapter.yaml'), 'adapter:\n  id: x\n  start: { base: "https://app.test", url: "/" }\n  browser: { localDevAssets: true }\n');
  fs.writeFileSync(path.join(dir, 'inputs/test.yaml'), 'test: { checks: [sizes], base: "https://app.test" }\n');
  fs.writeFileSync(path.join(dir, 'sweep/size-grid.json'), JSON.stringify([{ screen: 'start', url: '/', size: 'laptop', zoom: 1, viewport: { w: 1536, h: 730 }, flags: [], shot: 'x.png', text: 'x', controlNames: [], localAssets: { blocking: true, failedCount: 1, failed: [{ url: 'localhost:9000/static/a.js', reason: 'net::ERR_FAILED', count: 1 }], blockedByBrowser: true, hint: false } }]));
  const rr = await run('report.mjs', [dir, '--no-model', '--no-open']); const h = fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '';
  check('local assets: the report stamps "this run allowed local-network access in the tool\'s own browser" in the limits box' + (rr.c ? ': ' + rr.o.slice(-200) : ''), /This run allowed local-network access in the tool&#39;s own browser|This run allowed local-network access in the tool's own browser/.test(h) && /development build, not production/.test(h));
  check('local assets: a failed same-machine load is listed under problems with the tool', /localhost:9000\/static\/a\.js/.test(h) && /Seen on 1 screen and size combinations/.test(h));
}
