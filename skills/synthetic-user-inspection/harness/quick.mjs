import { fileURLToPath } from 'node:url';
// sw sizes URL / sw copy URL: the short paths. No wizard, no persona: screens at chosen sizes (and wording), then the report.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SUI_HOME } from './env.mjs';

const run = (file, args) => new Promise(res => { const p = spawn(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), file), ...args], { stdio: ['ignore', 'pipe', 'pipe'] }); let o = ''; p.stdout.on('data', d => o += d); p.stderr.on('data', d => o += d); p.on('close', c => res({ c, o })); });
export async function quick(mode) {
  const args = process.argv.slice(2); const arg = (k, d) => { const i = args.indexOf('--' + k); return i > -1 ? args[i + 1] : d; };
  const url = args.find(a => /^https?:\/\//.test(a));
  if (!url) { console.error(`usage: sw ${mode} URL [--sizes phone,small-laptop,...] [--zoom 1,2] [--out DIR] [--provider claude|codex]`); process.exit(2); }
  const sizes = arg('sizes', mode === 'sizes' ? 'phone,tablet,small-laptop,laptop,monitor,large-monitor' : 'small-laptop');
  const u = new URL(url), stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const out = path.resolve(arg('out', path.join(SUI_HOME, 'reports', `${u.hostname.replace(/[^a-z0-9]+/gi, '-')}-${mode}-${stamp}`)));
  fs.mkdirSync(path.join(out, 'inputs'), { recursive: true });
  const screens = path.join(out, 'screens.json'); fs.writeFileSync(screens, JSON.stringify([{ id: 'start', url }]));
  fs.writeFileSync(path.join(out, 'inputs/test.yaml'), `test:\n  checks: [${mode}]\n  sizes: [${sizes}]\n  base: ${u.origin}\n${process.argv.includes('--local-dev') ? '  local_dev_assets: true\n' : ''}`);
  console.error(`Opening ${url} at ${sizes.split(',').length} size(s)...`);
  const sw = await run('sweep.mjs', ['--screens', screens, '--out', path.join(out, 'sweep'), '--sizes', sizes, '--zoom', arg('zoom', '1'), '--base', '', ...(process.argv.includes('--local-dev') ? ['--local-dev'] : [])]);
  { const la = sw.o.split('\n').find(l => l.startsWith('LOCAL ASSETS:')); if (la) console.error(la); }
  if (sw.c !== 0) { console.error(sw.o.trim().split('\n').slice(-3).join('\n')); process.exit(1); }
  const rp = await run('report.mjs', [out, ...(mode === 'sizes' ? ['--no-model'] : []), ...(arg('provider') ? ['--provider', arg('provider')] : [])]);
  console.log(rp.o.trim()); process.exit(rp.c);
}
