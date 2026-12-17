import { fileURLToPath } from 'node:url';
// Runs a whole test: personas x runs x sizes in parallel, then the size sweep over the screens the runs visited.
// node batch.mjs --test test.yaml --out DIR [--concurrency 3] [--no-judge] [--no-report]
// After the walkthroughs it works out where the runs ended and has a model judge each distinct end page (outcome.json), while the size check runs.
// test.yaml: { test: { adapter, task, personas: [files], runs: 5, sizes: [names], sweep_sizes: [names], zoom: [1], model, exec_model, base } }
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import YAML from 'yaml';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const testFiles = process.argv.flatMap((a, i) => a === '--test' ? [path.resolve(process.argv[i + 1])] : []);   // several --test files = several personas, one run folder, one report
const testFile = testFiles[0]; const t = YAML.parse(fs.readFileSync(testFile, 'utf8')).test;
const readT = f => YAML.parse(fs.readFileSync(f, 'utf8')).test;
const dir = path.dirname(testFile), rel = p => path.resolve(dir, p);
let out = path.resolve(arg('out', path.join(dir, 'runs', new Date().toISOString().slice(0, 19).replace(/[-:T]/g, ''))));
if (!arg('out')) { const base0 = out; for (let k = 2; fs.existsSync(out); k++) out = `${base0}-${k}`; }   // two batches in the same second get separate folders
fs.mkdirSync(out, { recursive: true });
let conc = Number(arg('concurrency', 3)); const here = path.dirname(fileURLToPath(import.meta.url));
const sizes = t.sizes ?? ['small-laptop'];
const adapterCfg = YAML.parse(fs.readFileSync(rel(t.adapter), 'utf8')).adapter;
const profileSrc = adapterCfg.browser?.profile ? adapterCfg.browser.profile.replace(/^~/, process.env.HOME) : null;
// Headless as often as we can: probe once whether the site lets a headless browser in; if not, this batch uses visible windows (see preflight.mjs).
let forceVisible = false;
if (profileSrc && adapterCfg.browser?.headless !== false && !process.env.SUI_NO_PROBE && !process.argv.includes('--no-probe')) {
  const { preflight } = await import('./preflight.mjs');
  const startUrl = (t.base || adapterCfg.start?.base || '') + (adapterCfg.start?.url || '/');
  const pf = await preflight(adapterCfg, startUrl, { fresh: process.argv.includes('--fresh-probe') });
  console.log(pf.line);
  if (pf.visible) { forceVisible = true; process.env.SUI_FORCE_VISIBLE = '1'; }
}
// A saved profile that is not signed in would send every persona into a login page. This check is never skipped: --no-probe only skips the headless and asset probes. No override flag.
if (profileSrc) {
  const { checkSignedIn } = await import('./preflight.mjs');
  const si = await checkSignedIn(adapterCfg, (t.base || adapterCfg.start?.base || '') + (adapterCfg.start?.url || '/'));
  if (si.state === 'no') { console.log(`BLOCKED: not signed in: ${si.reason}`); console.log('No walkthrough was run. Run sw login for this adapter, then try again.'); process.exit(5); }
  console.log(si.state === 'yes' ? 'Signed in: yes' : `warning: could not check whether the saved browser profile is signed in (${si.reason}). A walkthrough stops by itself if it reaches a sign-in page.`);
}
// Same-machine files: a page served from https that loads its bundles from http://localhost fails in a browser the tool starts, and every finding after that is about a broken page.
if (!process.env.SUI_NO_PROBE && !process.argv.includes('--no-probe')) {
  const { assetPreflight } = await import('./preflight.mjs'), { describeLocalAssets } = await import('./localassets.mjs');
  const startUrl2 = (t.base || adapterCfg.start?.base || '') + (adapterCfg.start?.url || '/');
  const as = await assetPreflight({ ...adapterCfg, browser: { ...(adapterCfg.browser || {}) } }, startUrl2).catch(() => null);
  const msg = as && describeLocalAssets(as, { localDevAssets: !!adapterCfg.browser?.localDevAssets });
  if (msg) { console.log('BLOCKED: ' + msg); if (!process.argv.includes('--allow-local-asset-failures')) { console.log('No walkthrough was run. Fix this and run again, or pass --allow-local-asset-failures to run anyway.'); process.exit(4); } console.log('Running anyway (--allow-local-asset-failures); the report will say so.'); }
}
// A saved browser profile can only be open once at a time, so each parallel worker gets its own copy of it (signed-in session included).
if (profileSrc && !process.argv.includes('--concurrency')) conc = adapterCfg.browser?.headless !== false && !forceVisible ? 3 : 1;   // headless runs each get their own copy of the profile; a visible window can only be one at a time
// adapter.reset: a command run before every walkthrough to put the app's data back to a known start (for tasks that change settings). Runs share the account, so they go one at a time.
if (adapterCfg.reset) conc = 1;
const cloneDir = n => path.join(os.tmpdir(), `sui-profile-${process.pid}-${n}`);
// The copy keeps the saved sign-in (sui-session.json) and leaves out locks and caches.
const { copyProfile } = await import('./session.mjs');
const cloneProfile = n => { const dst = cloneDir(n); copyProfile(profileSrc, dst); return dst; };
const jobs = [];
const people = [];   // { pf (absolute file), pid (the persona's id, unique) }
for (const tf of testFiles) { const tt = readT(tf);
  if (tf !== testFile && (tt.task !== t.task || tt.adapter !== t.adapter)) console.log(`note: ${path.basename(path.dirname(tf))} uses a different task or adapter file name; its persona is run with the first test's task and adapter`);
  for (const f of tt.personas) { const pf = path.resolve(path.dirname(tf), f); let pid = null; try { pid = YAML.parse(fs.readFileSync(pf, 'utf8')).persona?.id; } catch {}
    pid = String(pid || path.basename(f).replace(/\.ya?ml$/, '')).replace(/[^a-z0-9-]+/gi, '-'); for (let k = 2; people.some(x => x.pid === pid); k++) pid = pid.replace(/-\d+$/, '') + '-' + k;
    people.push({ pf, pid }); } }
for (const { pf, pid } of people) for (const size of sizes) for (let r = 1; r <= (t.runs ?? 5); r++) jobs.push({ pf, pid, size, r });
// Personas that are the same role text repeated, or that carry no known, unknown and confused items: said once, kept in the run folder. Never blocks.
{ const { batchPersonaWarnings, personaFromFile } = await import('./wizard-lib.mjs');
  const pw = batchPersonaWarnings(people.map(({ pf, pid }) => { let doc = null; try { doc = YAML.parse(fs.readFileSync(pf, 'utf8')); } catch {} return { ...personaFromFile(doc, pid), id: pid }; }));
  try { fs.writeFileSync(path.join(out, 'persona-warnings.json'), JSON.stringify(pw, null, 1)); } catch {}
  for (const w of pw.warnings) console.log('warning: ' + w); }
const sh = (args) => new Promise(res => { const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => { o += d; for (const l of String(d).split('\n')) if (/HUMAN CHECK/.test(l)) console.log(l.trim()); }); p.on('close', c => res({ c, o })); });
let next = 0, done = 0, resetFails = 0;
// The first run that ended at a sign-in page: no further walkthrough is started after it (running ones finish).
let signInStop = null;
{ const { estimate } = await import('./wizard-lib.mjs'); const par = Math.max(1, Math.min(conc, jobs.length)), est = estimate(jobs.length, par);
  console.log(`${jobs.length} walkthrough${jobs.length === 1 ? '' : 's'}, ${par} at a time, ${est.text}.`);
  if (adapterCfg.browser?.headless === false && !forceVisible) console.log('NOTICE: a browser window will open and may open and close during this run. It can take focus and get in the way of other work.'); } const results = [];
const live = new Map();   // runs in progress, for the heartbeat
const t0 = Date.now();
const progressLine = () => { const left = jobs.length - done, par = Math.max(1, Math.min(conc, jobs.length)); let eta = ''; if (done > 0 && left > 0) { const per = (Date.now() - t0) / done; eta = ` · about ${Math.max(1, Math.round(per * left / 60000))} min left`; } else if (left > 0) { const { estimate } = estimateMod; eta = ` · ${estimate(jobs.length, par).text} in total`; }
  const running = [...live.keys()].map(id => { let n = 0; try { n = fs.readdirSync(path.join(out, 'runs', id, 'steps')).filter(f => /^\d+\.png$/.test(f)).length; } catch {} const [pid, size] = id.split('__'); return `${pids.indexOf(pid) + 1}/${pids.length} ${size} step ${n}`; });
  return `${done} of ${jobs.length} walkthroughs done${running.length ? ' · running: persona/size ' + running.join(', ') : ''}${eta}`; };
const writeProgress = () => { try { fs.writeFileSync(path.join(out, 'progress.txt'), progressLine() + '\n'); } catch {} };
const estimateMod = await import('./wizard-lib.mjs');
const beat = setInterval(() => { writeProgress(); if (live.size) console.log('... ' + progressLine()); }, 30000);
const pids = people.map(x => x.pid), szs = sizes;
const label = j => `persona ${pids.indexOf(j.pid) + 1} of ${pids.length} (${j.pid}) · size ${szs.indexOf(j.size) + 1} of ${szs.length} (${j.size})` + ((t.runs ?? 5) > 1 ? ` · run ${j.r} of ${t.runs ?? 5}` : '');
async function worker(wn) {
  const wprofile = profileSrc && conc > 1 ? cloneProfile(wn) : null;
  while (next < jobs.length && !signInStop) { const j = jobs[next++]; const d = path.join(out, 'runs', `${j.pid}__${j.size}__r${j.r}`);
    const a = [path.join(here, 'walk.mjs'), '--persona', j.pf, '--task', rel(t.task), '--adapter', rel(t.adapter), '--size', j.size, '--out', d]; if (wprofile) a.push('--profile', wprofile);
    if (t.provider) a.push('--provider', t.provider); if (t.model) a.push('--model', t.model); if (t.exec_model) a.push('--exec-model', t.exec_model); if (t.base) a.push('--base', t.base);
    const id = `${j.pid}__${j.size}__r${j.r}`; live.set(id, 1); console.log(`[start] ${label(j)}`); writeProgress();
    if (adapterCfg.reset) { const rr = await new Promise(res => { const p = spawn('sh', ['-c', adapterCfg.reset], { env: { ...process.env, SUI_PROFILE: profileSrc || '', SUI_BASE: t.base || adapterCfg.start?.base || '' }, stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', c => res({ c, o })); });
      console.log(`[reset] ${rr.c === 0 ? 'ok' : 'FAILED'}: ${rr.o.trim().split('\n').pop().slice(0, 160)}`); if (rr.c !== 0 && ++resetFails >= 2) { console.log('STOPPED: the reset command failed twice in a row, so the app or the reset is broken and no walkthrough was run. Check that the app loads (is its local server running?), then run again. Last output: ' + rr.o.trim().split('\n').slice(-3).join(' ').slice(0, 300)); process.exit(3); }
      if (rr.c === 0) resetFails = 0; if (rr.c !== 0) { results.push({ ...j, outcome: 'error', error: 'the reset command failed: ' + rr.o.slice(-200) }); done++; live.delete(id); continue; } }
    const r = await sh(a); live.delete(id); done++; let run; try { run = JSON.parse(fs.readFileSync(path.join(d, 'run.json'), 'utf8')); } catch { run = { outcome: 'error', error: r.o.slice(-300) }; }
    results.push({ ...j, ...run }); console.log(`[${done}/${jobs.length} done] ${label(j)}: ${run.outcome}${run.blocked_reason ? ` (${run.blocked_reason})` : ''} (${run.steps ?? '-'} steps, $${run.cost_usd ?? '-'})`);
    if (run.blocked_reason === 'sign-in required' && !signInStop) { signInStop = id; console.log(`STOPPED: the session is not signed in (first seen in ${id}). No further walkthrough was started.`); } }
}
await Promise.all(Array.from({ length: Math.min(conc, jobs.length) }, (_, i) => worker(i)));
clearInterval(beat); done = jobs.length; writeProgress(); if (profileSrc) for (let n = 0; n < conc; n++) fs.rmSync(cloneDir(n), { recursive: true, force: true });
{ const { deepRedact } = await import('./safety.mjs'); fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(deepRedact(results), null, 1)); }
// Keep what was asked next to what happened (the outcome judge reads the task from here).
fs.mkdirSync(path.join(out, 'inputs'), { recursive: true });
for (const f of [testFile, rel(t.adapter), rel(t.task), path.join(dir, 'answers.yaml')]) { try { fs.copyFileSync(f, path.join(out, 'inputs', path.basename(f))); } catch {} }
for (const { pf, pid } of people) { try { fs.copyFileSync(pf, path.join(out, 'inputs', `persona-${pid}.yaml`)); } catch {} }
// Every run stopped at a sign-in page: there is no end page to judge and no signed-in screen to measure, so neither the judge (a model call) nor the size check runs.
const allSignedOut = results.length > 0 && results.every(r => r.blocked_reason === 'sign-in required');
if (allSignedOut) console.log('Outcome check and size check skipped: every walkthrough stopped at a sign-in page.');
// Where the runs ended and whether that page meets the goal: one model call per distinct end page. It runs while the size check runs.
const outcomeP = results.length && !allSignedOut
  ? import('./outcome.mjs').then(m => m.buildOutcome(out, { provider: t.provider, model: t.model, noJudge: process.argv.includes('--no-judge') }).then(o => ({ o, line: m.outcomeLine(o) }))).catch(e => ({ line: `Outcome: not worked out (${e.message})` }))
  : Promise.resolve(null);
// Sweep over every screen any run visited, plus adapter-listed extras.
const urls = new Map();
for (const r of results) { if (r.blocked_reason === 'sign-in required') continue; try { for (const s of JSON.parse(fs.readFileSync(path.join(out, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'steps.json'), 'utf8'))) if (s.url) urls.set(s.url, s.url); } catch {} }
const extra = t.extra_screens ? JSON.parse(fs.readFileSync(rel(t.extra_screens), 'utf8')) : [];
const screens = [...[...urls.keys()].slice(0, t.max_sweep_screens ?? 99).map((u, i) => ({ id: `visited-${i + 1}`, url: u })), ...extra];
const sf = path.join(out, 'screens.json'); fs.writeFileSync(sf, JSON.stringify(screens, null, 1));
const doSweep = (!t.checks || t.checks.includes('sizes')) && !allSignedOut;
const sweepP = !doSweep ? Promise.resolve({ o: 'size check skipped' }) : sh([path.join(here, 'sweep.mjs'), '--screens', sf, '--out', path.join(out, 'sweep'), '--sizes', (t.sweep_sizes ?? sizes).join(','), '--zoom', (t.zoom ?? [1]).join(','), '--base', t.base ?? adapterCfg.start?.base ?? '', '--adapter', rel(t.adapter)]);
const [sw, oc] = await Promise.all([sweepP, outcomeP]);
console.log(sw.o.trim().split('\n').pop());
if (oc) console.log(oc.line);
const cost = results.reduce((a, r) => a + (r.cost_usd || 0), 0) + (oc?.o?.cost_usd || 0);
if (!process.argv.includes('--no-report')) { const rp = await sh([path.join(here, 'report.mjs'), out]); console.log(rp.o.trim().split('\n').slice(-3).join('\n')); }
console.log(`done: ${results.length} runs, $${cost.toFixed(2)} model cost (plan quota), out: ${out}`);
if (signInStop) process.exitCode = 5;   // the batch stopped because the session was not signed in: not a success, whatever the report says
