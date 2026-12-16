// Environment detection shared by doctor, setup and (later) the provider layer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const HOME = os.homedir();
import { fileURLToPath } from 'node:url';
export const SUI_HOME = path.resolve((process.env.SUI_HOME || path.join(HOME, '.synthetic-user-inspection')).replace(/^~(?=$|\/)/, HOME));
const isWin = process.platform === 'win32';

// Folders where agent commands tend to live but that non-interactive shells often miss (nvm, user bins).
export function extraBinDirs() {
  const dirs = [path.join(HOME, '.local/bin'), '/opt/homebrew/bin', '/usr/local/bin', path.join(HOME, '.npm-global/bin'), path.join(HOME, '.bun/bin'), path.join(HOME, '.claude/local'), path.join(SUI_HOME, 'node/bin')];
  const nvm = path.join(HOME, '.nvm/versions/node');
  if (fs.existsSync(nvm)) {
    const v = fs.readdirSync(nvm).filter(x => /^v\d/.test(x)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const x of v) dirs.push(path.join(nvm, x, 'bin'));
  }
  if (isWin) dirs.push(path.join(process.env.APPDATA || '', 'npm'), path.join(process.env.LOCALAPPDATA || '', 'Programs'));
  return dirs;
}

// The Claude desktop app ships its own Claude Code build in its data folder.
function desktopAppClaude() {
  const bases = [path.join(HOME, 'Library/Application Support/Claude/claude-code'), path.join(process.env.APPDATA || '', 'Claude/claude-code'), path.join(HOME, '.config/Claude/claude-code')];
  for (const base of bases) {
    try {
      const vers = fs.readdirSync(base).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      for (const v of vers) for (const h of fs.readdirSync(path.join(base, v))) for (const rel of ['claude.app/Contents/MacOS/claude', 'claude', 'claude.exe']) {
        const p = path.join(base, v, h, rel); try { if (fs.statSync(p).isFile()) return p; } catch {}
      }
    } catch {}
  }
  return null;
}

export function findCommand(name) {
  const r = findCommandIn(name);
  if (r || name !== 'claude') return r;
  const d = desktopAppClaude();
  return d ? { path: d, onPath: false, source: 'Claude desktop app' } : null;
}

function findCommandIn(name) {
  const exts = isWin ? ['.cmd', '.exe', '.ps1', ''] : [''];
  const dirs = [...(process.env.PATH || '').split(path.delimiter), ...extraBinDirs()];
  for (const d of dirs) for (const e of exts) {
    const p = path.join(d, name + e);
    try { if (fs.statSync(p).isFile()) { fs.accessSync(p, fs.constants.X_OK); return { path: p, onPath: (process.env.PATH || '').split(path.delimiter).includes(d) }; } } catch {}
  }
  return null;
}

// Run a command with the folder of the command (and our own node) first on PATH, so `#!/usr/bin/env node` scripts work.
export function run(cmd, args, { timeout = 30000, input, cwd, env = {} } = {}) {
  return new Promise(resolve => {
    const binDir = path.dirname(cmd);
    const PATH = [binDir, path.dirname(process.execPath), process.env.PATH || ''].join(path.delimiter);
    const NODE_OPTIONS = (process.env.NODE_OPTIONS || '').replace(/--import\s+"?[^"]*harness\/register\.mjs"?/g, '').trim();   // our loader is for our scripts, not for the model commands
    const p = spawn(cmd, args, { cwd, env: { ...process.env, PATH, NODE_OPTIONS, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', done = false;
    const t = setTimeout(() => { if (!done) { done = true; p.kill('SIGKILL'); resolve({ code: null, out, err, timedOut: true }); } }, timeout);
    p.stdout.on('data', d => out += d); p.stderr.on('data', d => err += d);
    p.on('error', e => { if (!done) { done = true; clearTimeout(t); resolve({ code: null, out, err: String(e) }); } });
    p.on('close', code => { if (!done) { done = true; clearTimeout(t); resolve({ code, out, err }); } });
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

export function diskFreeGB(dir = HOME) {
  try { const s = fs.statfsSync(dir); return Math.round(s.bavail * s.bsize / 1e9 * 10) / 10; } catch { return null; }
}

// Folder holding the npm packages: next to the harness (development) or in the run-data folder (installed skill).
export const HARNESS_DIR = path.dirname(fileURLToPath(import.meta.url));
export function depsModules() { const local = path.join(HARNESS_DIR, 'node_modules'); return fs.existsSync(path.join(local, 'playwright')) ? local : path.join(SUI_HOME, 'deps', 'node_modules'); }

// Opens a file in the default browser. Off with SUI_NO_OPEN=1, CI, or --no-open; skipped where there is no display.
export function openInBrowser(file) {
  if (process.env.SUI_NO_OPEN || process.env.CI) return false;
  const cmd = process.platform === 'darwin' ? ['open', [file]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', file]] : (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) ? ['xdg-open', [file]] : null;
  if (!cmd) return false;
  try { const p = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore' }); p.on('error', () => {}); p.unref(); return true; } catch { return false; }
}
