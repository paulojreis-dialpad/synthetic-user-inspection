// Self-test with no model: serves the fixture, runs the size check, and asserts that the planted layout defects are found.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
process.env.SUI_NO_OPEN = '1';
const here = path.dirname(fileURLToPath(import.meta.url)), fixture = path.join(here, '../fixtures/flights');
const run = (file, args) => new Promise(res => { const p = spawn(process.execPath, [path.join(here, file), ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', c => res({ c, o, p })); });
const srv = spawn(process.execPath, [path.join(here, 'serve.mjs'), fixture, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
const base = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-selftest-'));
let failed = 0;
try {
  const r = await run('sweep.mjs', ['--screens', path.join(fixture, 'screens.json'), '--out', tmp, '--base', base, '--sizes', 'phone,small-laptop,monitor']);
  if (r.c !== 0) throw new Error('sweep failed:\n' + r.o.slice(-500));
  const grid = JSON.parse(fs.readFileSync(path.join(tmp, 'size-grid.json'), 'utf8'));
  const has = (screen, size, kind) => grid.some(c => c.screen === screen && c.size === size && (c.flags || []).some(f => f.kind === kind));
  const check = (name, ok) => { console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}`); if (!ok) failed++; };
  check('no screen failed to load', grid.every(c => !c.error));
  check('search button is below the fold on a small laptop', has('search', 'small-laptop', 'primary-below-fold'));
  check('...but not on a monitor', !has('search', 'monitor', 'primary-below-fold'));
  check('icon-only button has no name', has('search', 'small-laptop', 'control-without-name'));
  check('results table scrolls sideways inside the page', has('results', 'small-laptop', 'inner-horizontal-scroll'));
  check('airline names are cut off', has('results', 'small-laptop', 'clipped-text'));
  check('dialog is taller than a small laptop window', has('passenger-dialog', 'small-laptop', 'dialog-taller-than-window'));
  check('...but fits on a monitor', !has('passenger-dialog', 'monitor', 'dialog-taller-than-window'));
  check('phone shows small tap targets', has('search', 'phone', 'small-touch-target'));
  const { navDecision } = await import('./lib.mjs');
  const star = new Set(['*']), ok = u => navDecision(star, u).ok;
  check('"*" allows a public web page', ok('https://example.com/a'));
  check('"*" allows a public address that only looks private (172.32.x)', ok('http://172.32.0.1/'));
  for (const u of ['http://127.0.0.1:3000/', 'http://localhost/', 'http://10.0.0.5/', 'http://192.168.1.1/', 'http://172.20.0.1/', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/', 'file:///etc/passwd', 'ftp://example.com/'])
    check(`"*" blocks ${u}`, !ok(u));
  check('a private host listed by name is allowed', navDecision(new Set(['*', 'localhost']), 'http://localhost:3000/').ok);
  check('a named-hosts list blocks other sites', !navDecision(new Set(['example.com']), 'https://other.com/').ok);
  {  // scrolling: pointer goes to the open dialog, and the result says what moved
    const { scrollLikeAPerson, launchChromium } = await import('./lib.mjs'); const b = await launchChromium(); const pg = await b.newPage({ viewport: { width: 900, height: 500 } });
    await pg.setContent('<body style="height:3000px;margin:0"><button id=g style="position:fixed;top:0;left:0">gear</button><div role=dialog style="position:fixed;top:60px;left:200px;width:500px;height:300px;overflow:auto"><div style="height:1200px">long list</div></div></body>');
    await pg.mouse.move(5, 5);   // pointer left on the gear, outside the dialog, like after opening it
    const a = await scrollLikeAPerson(pg, 0, 200); const moved = await pg.evaluate(() => ({ d: document.querySelector('[role=dialog]').scrollTop, w: scrollY }));
    check('scroll with a dialog open moves the dialog, not the page behind', moved.d > 0 && moved.w === 0 && /dialog/.test(a));
    await pg.evaluate(() => { document.querySelector('[role=dialog]').scrollTop = 99999; }); await pg.waitForTimeout(800); const e = await scrollLikeAPerson(pg, 0, 200);
    check('scroll at the end of the dialog is not reported as scrolling the dialog: ' + e, !/scrolled the open dialog/.test(e));
    // what the person can perceive: control state, sliders, hidden checkbox inputs, scroll areas, text behind a dialog
    const { pageSnapshot } = await import('./lib.mjs'); const pg2 = await (await launchChromium()).newPage({ viewport: { width: 900, height: 500 } });
    await pg2.setContent(`<body style="margin:0"><p style="position:absolute;top:10px;left:10px">Behind text</p>
      <label style="position:absolute;top:40px;left:10px"><input type=checkbox style="opacity:0;position:absolute"> Calls</label>
      <label style="position:absolute;top:70px;left:10px"><input type=checkbox checked> Meetings</label>
      <button disabled style="position:absolute;top:100px;left:10px">Save Changes</button>
      <div role=slider aria-valuenow=40 aria-valuemin=0 aria-valuemax=100 aria-label="Volume" tabindex=0 style="position:absolute;top:140px;left:10px;width:200px;height:20px;background:#ccc"></div>
      <div style="position:absolute;top:170px;left:10px;width:300px"><div style="height:4px;background:#ccc"></div><input type=range class=thumb value=100 aria-label="" style="opacity:0;position:absolute;top:0;left:0;width:300px;height:20px"></div>
      <div style="position:fixed;inset:0;background:rgba(0,0,0,.5)"></div>
      <div role=dialog style="position:fixed;top:200px;left:300px;width:300px;height:200px;overflow:auto;background:#fff"><button>Inside button</button><div style="height:900px">Dialog text</div></div></body>`);
    const sn = await pg2.evaluate(pageSnapshot); const by = n => sn.items.find(i => i.name === n);
    check('control state is reported (unchecked, checked, disabled)', /unchecked/.test(by('Calls')?.state || '') && /^checked/.test(by('Meetings')?.state || '') && /disabled/.test(by('Save Changes')?.state || ''));
    check('an invisible checkbox input is offered through its label', !!by('Calls') && by('Calls').box.w > 20);
    check('a custom slider is listed with its value', /slider at 40/.test(by('Volume')?.state || ''));
    check('a transparent range input over a drawn track is listed as a slider', sn.items.some(i => i.type === 'range' && /slider at 100/.test(i.state)));
    check('controls inside the open dialog are marked, others are not', by('Inside button')?.inDialog === true && !by('Calls')?.inDialog);
    check('a scrolling dialog is reported as having more below', sn.scrollAreas.some(a => a.moreBelow > 100));
    check('text behind a dialog or scrim is not listed as visible', !/Behind text/.test(sn.viewText) && /Dialog text/.test(sn.viewText));
    await pg2.context().browser().close();
    await b.close();
  }
  {  // a slow app: the splash must not be photographed; an app stuck on its splash must give an error, not a screenshot
    const sf = path.join(here, '../fixtures/splash'); const s2 = spawn(process.execPath, [path.join(here, 'serve.mjs'), sf, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const b2 = await new Promise(r => s2.stdout.once('data', d => r(String(d).trim()))); const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-splash-'));
    process.env.SUI_LOAD_WAIT_MS = '6000'; await run('sweep.mjs', ['--screens', path.join(sf, 'screens.json'), '--out', t2, '--base', b2, '--sizes', 'small-laptop']); delete process.env.SUI_LOAD_WAIT_MS;
    const g2 = JSON.parse(fs.readFileSync(path.join(t2, 'size-grid.json'), 'utf8')); const slow = g2.find(c => c.screen === 'slow'), stuck = g2.find(c => c.screen === 'stuck');
    check('a slow-loading app is photographed after it has loaded, not on its splash', !!slow && !slow.error && /Open sound settings/.test((slow.controlNames || []).join(' ')));
    const ov = g2.find(c => c.screen === 'overlay');
    check('an app already in the page but hidden behind a splash is photographed after the splash is gone', !!ov && !ov.error && ov.shot && (() => { const b = fs.readFileSync(path.join(t2, ov.shot)); return b.length / (b.readUInt32BE(16) * b.readUInt32BE(20)) >= 0.012; })());
    check('an app stuck on its splash gives an error and no screenshot', !!stuck && !!stuck.error && !stuck.shot);
    s2.kill(); fs.rmSync(t2, { recursive: true, force: true });
  }
  {  // fast path: defaults fill in, estimate is sane
    const { estimate } = await import('./wizard-lib.mjs'); const e1 = estimate(6, 3), e2 = estimate(75, 1);
    check('estimate: 6 runs, 3 at a time, is a short range', e1.hi <= 12 && e1.lo >= 2);
    check('estimate: 75 serial runs is over an hour', e2.lo > 60);
    const af = path.join(tmp, 'answers-fast.yaml'); fs.writeFileSync(af, 'link: { url: "https://example.com/app" }\nflow: { goal: "Find where to change the notification sound volume on my own" }\nwho: { role: "Office manager at a 40-person company", frequency: "A few times a year" }\n');
    const cf = await run('check.mjs', ['--fill-defaults', af]); const cj = JSON.parse(cf.o.slice(cf.o.indexOf('{')));
    check('check --fill-defaults fills sizes, repeats and checks', (cj.filled_defaults || []).includes('environment.sizes') && (cj.filled_defaults || []).includes('review.runs'));
    check('after filling, only real gaps are listed as missing', !(cj.missing || []).some(m => ['sizes', 'runs', 'checks', 'zoom'].includes(m.field)));
  }
  {  // plug-in tests: every harness/tests/*.mjs
    const td = path.join(here, 'tests');
    for (const f of fs.existsSync(td) ? fs.readdirSync(td).filter(f => f.endsWith('.mjs')).sort() : []) {
      try { await (await import(path.join(td, f))).default({ check, run, here, fixture, base, tmp, fs, path }); } catch (e) { console.log(`FAIL  tests/${f} threw: ${String(e.message).split('\n')[0]}`); failed++; }
    }
  }
  const rep = await run('report.mjs', [tmp, '--no-model']);
  check('report.html is built without a model', rep.c === 0 && fs.existsSync(path.join(tmp, 'report.html')));
} catch (e) { console.error(e.message); failed++; }
finally { srv.kill(); fs.rmSync(tmp, { recursive: true, force: true }); }
console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
