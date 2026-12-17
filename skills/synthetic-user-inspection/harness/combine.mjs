// sw combine RUN_FOLDER... [--out DIR] [--no-report] [--provider claude|codex]
// Merges runs that were made separately (one persona each) into one folder and builds one report for all of them.
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url'; import YAML from 'yaml';
const args = process.argv.slice(2);
const oi = args.indexOf('--out'), pi = args.indexOf('--provider');
const runs = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--out' && args[i - 1] !== '--provider').map(a => path.resolve(a));
if (runs.length < 2) { console.error('usage: sw combine RUN_FOLDER RUN_FOLDER... [--out DIR] [--no-report] [--provider claude|codex]'); process.exit(2); }
const out = path.resolve(oi > -1 ? args[oi + 1] : path.join(path.dirname(runs[0]), 'combined-' + new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')));
const J = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
fs.mkdirSync(path.join(out, 'runs'), { recursive: true }); fs.mkdirSync(path.join(out, 'inputs'), { recursive: true }); fs.mkdirSync(path.join(out, 'sweep'), { recursive: true });
const results = [], grid = [], used = new Set(), seenCell = new Set(), pids = [];
// the personas of one folder: persona.yaml (older runs) or every persona-*.yaml (newer runs, one file per persona)
const personasOf = dir => { try { return fs.readdirSync(path.join(dir, 'inputs')).filter(f => /^persona.*\.ya?ml$/.test(f)).sort().map(f => YAML.parse(fs.readFileSync(path.join(dir, 'inputs', f), 'utf8'))?.persona).filter(Boolean); } catch { return []; } };
for (const [n, dir] of runs.entries()) {
  // each persona of this folder gets an id that is unique across all folders; results are renamed to match
  const idMap = new Map(), found = personasOf(dir), list = found.length ? found : [null];
  for (const [k, persona] of list.entries()) {
    let pid = String(persona?.id || 'person-' + (n + 1) + (list.length > 1 ? '-' + (k + 1) : '')).replace(/[^a-z0-9-]+/gi, '-'); for (let j = 2; used.has(pid); j++) pid = pid.replace(/-\d+$/, '') + '-' + j; used.add(pid); pids.push(pid);
    idMap.set(persona?.id ?? null, pid);
    fs.writeFileSync(path.join(out, 'inputs', `persona-${pid}.yaml`), YAML.stringify({ persona: { ...persona, id: pid } }, { lineWidth: 0 }));
  }
  const pidFor = old => idMap.get(old) ?? [...idMap.values()][0];
  for (const f of ['test.yaml', 'adapter.yaml', 'task.yaml', 'answers.yaml']) if (n === 0) try { fs.copyFileSync(path.join(dir, 'inputs', f), path.join(out, 'inputs', f)); } catch {}
  for (const r of J(path.join(dir, 'results.json'), [])) {
    const pid = pidFor(r.pid), oldId = `${r.pid}__${r.size}__r${r.r}`, newId = `${pid}__${r.size}__r${r.r}`;
    try { fs.cpSync(path.join(dir, 'runs', oldId), path.join(out, 'runs', newId), { recursive: true }); } catch { continue; }
    results.push({ ...r, pid, pf: `inputs/persona-${pid}.yaml` });
  }
  for (const c of J(path.join(dir, 'sweep/size-grid.json'), [])) {   // one cell per page and size: keep the first
    const key = c.url + '|' + c.size + '|' + (c.zoom || 1); if (seenCell.has(key)) continue; seenCell.add(key);
    const shot = c.shot && fs.existsSync(path.join(dir, 'sweep', c.shot)) ? `${[...idMap.values()][0]}-${c.shot}` : c.shot;
    if (shot !== c.shot) fs.copyFileSync(path.join(dir, 'sweep', c.shot), path.join(out, 'sweep', shot));
    grid.push({ ...c, shot, screen: c.screen });
  }
}
// give each distinct page its own screen name, whatever name each batch gave it
const names = new Map(); for (const c of grid) { if (!names.has(c.url)) names.set(c.url, `visited-${names.size + 1}`); c.screen = names.get(c.url); }
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 1));
fs.writeFileSync(path.join(out, 'sweep/size-grid.json'), JSON.stringify(grid, null, 1));
console.log(`combined ${runs.length} folders: ${pids.join(', ')}; ${results.length} runs, ${names.size} screens -> ${out}`);
if (!args.includes('--no-report')) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const p = spawn(process.execPath, [path.join(here, 'report.mjs'), out, ...(pi > -1 ? ['--provider', args[pi + 1]] : [])], { stdio: 'inherit' });
  p.on('close', c => process.exit(c));
}
