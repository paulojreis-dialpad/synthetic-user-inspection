// The walk always ends after the persona stops, and a stop signal still leaves a run.json.
import http from 'node:http'; import { spawn } from 'node:child_process';
export default async function ({ check, here, tmp, fs, path }) {
  const YAML = (await import('yaml')).default;
  const stubDir = path.join(tmp, 'we-stub'); fs.mkdirSync(stubDir, { recursive: true });
  // a model command that never answers, so the walk is stuck in a persona turn
  fs.writeFileSync(path.join(stubDir, 'claude'), '#!/bin/sh\nsleep 60\n', { mode: 0o755 });
  const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end('<title>App</title><body><h1>Inbox</h1><button>Go</button></body>'); });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const pf = path.join(tmp, 'we-persona.yaml'), af = path.join(tmp, 'we-adapter.yaml'), tf = path.join(tmp, 'we-task.yaml'), out = path.join(tmp, 'we-out');
  fs.writeFileSync(pf, YAML.stringify({ persona: { id: 'stub', role: 'A tester', context: { situation: 'testing' }, knowledge: {}, tendencies: {}, limits: { dead_ends: 3 } } }));
  fs.writeFileSync(af, YAML.stringify({ adapter: { id: 'x', start: { base, url: '/' }, safety: { allowedHosts: ['127.0.0.1'], blockedClickNames: [] } } }));
  fs.writeFileSync(tf, YAML.stringify({ task: { id: 't', goal: 'Look around', start: { url: '/' }, budget: { max_steps: 3 } } }));
  try {
    const child = spawn(process.execPath, ['--import', path.join(here, 'register.mjs'), path.join(here, 'walk.mjs'), '--persona', pf, '--task', tf, '--adapter', af, '--size', 'small-laptop', '--out', out, '--base', base],
      { env: { ...process.env, PATH: stubDir + path.delimiter + process.env.PATH, SUI_PROVIDER: 'claude' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let log = ''; child.stdout.on('data', d => log += d); child.stderr.on('data', d => log += d);
    const closed = new Promise(r => child.on('close', (code, sig) => r({ code, sig })));
    await new Promise(r => setTimeout(r, 6000));
    child.kill('SIGTERM');
    const res = await Promise.race([closed, new Promise(r => setTimeout(() => r(null), 15000))]);
    if (!res) child.kill('SIGKILL');
    let rj = null; try { rj = JSON.parse(fs.readFileSync(path.join(out, 'run.json'), 'utf8')); } catch {}
    check('walk exit: a walk stopped by SIGTERM ends at once and still leaves a run.json that says it was stopped' + (rj ? '' : ' | ' + log.slice(-200)), !!res && rj?.outcome === 'error' && /stopped by SIGTERM/.test(rj.error));
  } finally { srv.close(); }
}
