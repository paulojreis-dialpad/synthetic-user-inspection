// sw setup [--yes] [--browsers] [--webkit]: second half of setup, run once Node and dependencies exist.
// Checks the machine, and offers to download a browser only when none works.
import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';
import path from 'node:path';
import { depsModules } from './env.mjs';
import { fileURLToPath } from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), yes = args.includes('--yes');
const doctor = () => spawnSync(process.execPath, [path.join(here, 'doctor.mjs'), '--json'], { encoding: 'utf8' });
let d = JSON.parse(doctor().stdout || '{}');
const chromiumOk = (d.usableBrowsers || []).some(b => /Chromium|Chrome|Edge/.test(b));
const need = [];
if (!chromiumOk) need.push('chromium');
if (args.includes('--webkit') || (args.includes('--browsers') && !(d.usableBrowsers || []).some(b => /WebKit/.test(b)))) need.push('webkit');
if (args.includes('--browsers') && !need.includes('chromium') && !chromiumOk) need.push('chromium');
if (need.length) {
  console.log(`No usable ${need.join(' / ')} browser found. The tool can use Google Chrome or Microsoft Edge if you install one,`);
  console.log(`or download ${need.join(' and ')} from the Playwright project (about ${need.includes('webkit') ? '250' : '150'} MB, stored in the Playwright cache folder).`);
  let go = yes;
  if (!go && process.stdin.isTTY) { const rl = readline.createInterface({ input: process.stdin, output: process.stdout }); go = /^y/i.test(await rl.question('Download now? [y/N] ')); rl.close(); }
  if (go) { const r = spawnSync(process.execPath, [path.join(depsModules(), 'playwright/cli.js'), 'install', ...need], { stdio: 'inherit' }); if (r.status !== 0) console.log('Download failed. Check your network or proxy, or install Google Chrome instead.'); }
  else console.log(`Skipped. To download later: sw setup --yes${need.includes('webkit') ? ' --webkit' : ''}`);
}
spawnSync(process.execPath, [path.join(here, 'doctor.mjs')], { stdio: 'inherit' });
