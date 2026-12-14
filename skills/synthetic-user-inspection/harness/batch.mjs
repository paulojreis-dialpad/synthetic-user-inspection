import { fileURLToPath } from 'node:url';
// Runs a whole test: personas x runs x sizes in parallel, then the size sweep over the screens the runs visited.
// node batch.mjs --test test.yaml --out DIR [--concurrency 3]
// test.yaml: { test: { adapter, task, personas: [files], runs: 5, sizes: [names], sweep_sizes: [names], zoom: [1], model, exec_model, base } }
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process'; import YAML from 'yaml';
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const testFile = path.resolve(arg('test')); const t = YAML.parse(fs.readFileSync(testFile, 'utf8')).test;
const dir = path.dirname(testFile), rel = p => path.resolve(dir, p);
let out = path.resolve(arg('out', path.join(dir, 'runs', new Date().toISOString().slice(0, 19).replace(/[-:T]/g, ''))));
if (!arg('out')) { const base0 = out; for (let k = 2; fs.existsSync(out); k++) out = `${base0}-${k}`; }   // two batches in the same second get separate folders
fs.mkdirSync(out, { recursive: true });
let conc = Number(arg('concurrency', 3)); const here = path.dirname(fileURLToPath(import.meta.url));
const sizes = t.sizes ?? ['small-laptop'];
const adapterCfg = YAML.parse(fs.readFileSync(rel(t.adapter), 'utf8')).adapter;
if (adapterCfg.browser?.profile) conc = 1;   // a saved browser profile can only be open once at a time
const jobs = [];
for (const pf of t.personas) { const pid = path.basename(pf).replace(/\.ya?ml$/, '');
  for (const size of sizes) for (let r = 1; r <= (t.runs ?? 5); r++) jobs.push({ pf, pid, size, r }); }
const sh = (args) => new Promise(res => { const p = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => { o += d; for (const l of String(d).split('\n')) if (/HUMAN CHECK/.test(l)) console.log(l.trim()); }); p.on('close', c => res({ c, o })); });
let next = 0, done = 0; const results = [];
const live = new Map();   // runs in progress, for the heartbeat
const beat = setInterval(() => { if (!live.size) return; const parts = [...live.keys()].map(id => { let n = 0; try { n = fs.readdirSync(path.join(out, 'runs', id, 'steps')).filter(f => /^\d+\.png$/.test(f)).length; } catch {} return `${id.replace('__', ' ').replace('__', ' ')} (step ${n})`; }); console.log(`... working: ${parts.join(', ')}`); }, 30000);
async function worker() {
  while (next < jobs.length) { const j = jobs[next++]; const d = path.join(out, 'runs', `${j.pid}__${j.size}__r${j.r}`);
    const a = [path.join(here, 'walk.mjs'), '--persona', rel(j.pf), '--task', rel(t.task), '--adapter', rel(t.adapter), '--size', j.size, '--out', d];
    if (t.provider) a.push('--provider', t.provider); if (t.model) a.push('--model', t.model); if (t.exec_model) a.push('--exec-model', t.exec_model); if (t.base) a.push('--base', t.base);
    const id = `${j.pid}__${j.size}__r${j.r}`; live.set(id, 1); console.log(`[start] ${j.pid} ${j.size} run ${j.r}`);
    const r = await sh(a); live.delete(id); done++; let run; try { run = JSON.parse(fs.readFileSync(path.join(d, 'run.json'), 'utf8')); } catch { run = { outcome: 'error', error: r.o.slice(-300) }; }
    results.push({ ...j, ...run }); console.log(`[${done}/${jobs.length}] ${j.pid} ${j.size} r${j.r}: ${run.outcome} (${run.steps ?? '-'} steps, $${run.cost_usd ?? '-'})`); }
}
await Promise.all(Array.from({ length: Math.min(conc, jobs.length) }, worker));
clearInterval(beat);
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1));
// Sweep over every screen any run visited, plus adapter-listed extras.
const urls = new Map();
for (const r of results) { try { for (const s of JSON.parse(fs.readFileSync(path.join(out, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'steps.json'), 'utf8'))) if (s.url) urls.set(s.url, s.url); } catch {} }
const extra = t.extra_screens ? JSON.parse(fs.readFileSync(rel(t.extra_screens), 'utf8')) : [];
const screens = [...[...urls.keys()].slice(0, t.max_sweep_screens ?? 99).map((u, i) => ({ id: `visited-${i + 1}`, url: u })), ...extra];
const sf = path.join(out, 'screens.json'); fs.writeFileSync(sf, JSON.stringify(screens, null, 1));
const doSweep = !t.checks || t.checks.includes('sizes');
const sw = !doSweep ? { o: 'size check skipped' } : await sh([path.join(here, 'sweep.mjs'), '--screens', sf, '--out', path.join(out, 'sweep'), '--sizes', (t.sweep_sizes ?? sizes).join(','), '--zoom', (t.zoom ?? [1]).join(','), '--base', t.base ?? adapterCfg.start?.base ?? '', '--adapter', rel(t.adapter)]);
console.log(sw.o.trim().split('\n').pop());
// Keep what was asked next to what happened, then build the report.
fs.mkdirSync(path.join(out, 'inputs'), { recursive: true });
for (const f of [testFile, rel(t.adapter), rel(t.task), ...t.personas.map(rel), path.join(dir, 'answers.yaml')]) { try { fs.copyFileSync(f, path.join(out, 'inputs', path.basename(f))); } catch {} }
const cost = results.reduce((a, r) => a + (r.cost_usd || 0), 0);
if (!process.argv.includes('--no-report')) { const rp = await sh([path.join(here, 'report.mjs'), out]); console.log(rp.o.trim().split('\n').slice(-3).join('\n')); }
console.log(`done: ${results.length} runs, $${cost.toFixed(2)} model cost (plan quota), out: ${out}`);
