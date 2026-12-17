// A real walk against sign-in pages with a stub model command: the persona must never be asked, never type, never leave the app.
import http from 'node:http'; import { spawn } from 'node:child_process'; import { pathToFileURL } from 'node:url';
export default async function ({ check, run, here, tmp, fs, path }) {
  const YAML = (await import('yaml')).default;
  const stubDir = path.join(tmp, 'ws-stub'); fs.mkdirSync(stubDir, { recursive: true });
  const count = path.join(stubDir, 'count'), calls = path.join(stubDir, 'calls.log');
  // The stub "persona" always tries to TYPE a real email into whichever field the executor offers; the stub "executor" picks the field named by SUI_STUB_FIELD.
  fs.writeFileSync(path.join(stubDir, 'claude'), `#!/bin/sh
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${count}"
prompt=$(cat)
if echo "$prompt" | grep -q "Visible elements (id"; then
  id=$(echo "$prompt" | grep -i "$SUI_STUB_FIELD" | head -1 | cut -d' ' -f1)
  printf '{"is_error":false,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"structured_output":{"id":%s,"reason":"stub"}}' "\${id:-null}"
else
  printf '{"is_error":false,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"structured_output":{"looking_for":"a field","expects":"it takes text","confidence":3,"confusion":"none","if_wrong":"stop","action":"type","intention":"type the work email someone@dialpad.com into the field","text":"someone@dialpad.com","memory_note":"typed password123"}}'
fi
`, { mode: 0o755 });
  const pages = {
    '/login': '<title>Sign in</title><body><h1>Log in</h1><form><input type="email" name="email" placeholder="Work email"><input type="password" name="pw" placeholder="Password"><button>Log in</button></form></body>',
    '/idp': '<title>Sign In</title><body><h1>Sign in to continue</h1><input name="username" placeholder="Username"><button>Next</button></body>',
    '/app': '<title>App</title><body><h1>Inbox</h1><a href="/app/two">More</a><input name="passcode" placeholder="Search"><input name="q" placeholder="Find"><button>Go</button></body>',
    '/app/two': '<title>App 2</title><body><h1>Two</h1></body>',
  };
  const srv = http.createServer((q, s) => {
    if (q.url === '/start') { s.writeHead(302, { location: `http://localhost:${srv.address().port}/sso/saml` }); return s.end(); }
    const body = pages[q.url.split('?')[0]]; if (!body) { s.writeHead(404); return s.end('no'); } s.writeHead(200, { 'content-type': 'text/html' }); s.end(body);
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${srv.address().port}`;
  const pf = path.join(tmp, 'ws-persona.yaml'), af = path.join(tmp, 'ws-adapter.yaml');
  fs.writeFileSync(pf, YAML.stringify({ persona: { id: 'stub', role: 'A tester', context: { situation: 'testing' }, knowledge: {}, tendencies: {}, limits: { dead_ends: 3 } } }));
  fs.writeFileSync(af, YAML.stringify({ adapter: { id: 'x', start: { base, url: '/' }, safety: { allowedHosts: ['127.0.0.1'], blockedClickNames: [] } } }));
  async function walk(startUrl, label, env = {}) {
    const tf = path.join(tmp, `ws-task-${label}.yaml`), out = path.join(tmp, `ws-out-${label}`);
    fs.writeFileSync(tf, YAML.stringify({ task: { id: 't', goal: 'Look around', start: { url: startUrl }, budget: { max_steps: 4 } } }));
    fs.rmSync(count, { force: true });
    const oldPath = process.env.PATH, oldProv = process.env.SUI_PROVIDER, oldField = process.env.SUI_STUB_FIELD; process.env.PATH = stubDir + path.delimiter + oldPath; process.env.SUI_PROVIDER = 'claude'; process.env.SUI_STUB_FIELD = env.field || 'zzzz';
    let w; try { w = await run('walk.mjs', ['--persona', pf, '--task', tf, '--adapter', af, '--size', 'small-laptop', '--out', out, '--base', base]); }
    finally { process.env.PATH = oldPath; if (oldProv === undefined) delete process.env.SUI_PROVIDER; else process.env.SUI_PROVIDER = oldProv; if (oldField === undefined) delete process.env.SUI_STUB_FIELD; else process.env.SUI_STUB_FIELD = oldField; }
    const rd = f => { try { return JSON.parse(fs.readFileSync(path.join(out, f), 'utf8')); } catch { return null; } };
    let modelCalls = 0; try { modelCalls = Number(fs.readFileSync(count, 'utf8')); } catch {}
    return { w, rj: rd('run.json') || {}, sj: rd('steps.json') || [], modelCalls, raw: [JSON.stringify(rd('run.json')), JSON.stringify(rd('steps.json'))].join(' ') };
  }
  try {
    const a = await walk('/login', 'login');
    check('walk safety: a page with a password field ends the run as "blocked: sign-in required" before any model call' + (a.rj.outcome ? '' : ': ' + String(a.w?.o).slice(-200)), a.rj.outcome === 'blocked' && a.rj.blocked_reason === 'sign-in required' && a.modelCalls === 0);
    check('walk safety: nothing was typed or clicked and no persona turn exists', a.sj.length === 1 && !a.sj[0].action && !a.sj[0].probe && !/typed/.test(JSON.stringify(a.sj)));
    check('walk safety: the run says so in plain words on the terminal', /SIGN-IN REQUIRED:.*password field.*sw login/.test(a.w?.o || ''));

    const b = await walk('/start', 'redirect');
    const dbg = (x) => (x.rj.outcome === 'blocked' && x.modelCalls === 0) ? '' : ' | ' + JSON.stringify({ outcome: x.rj.outcome, err: x.rj.error, calls: x.modelCalls, detail: x.rj.blocked_detail, url: x.rj.final_url }) + ' ' + String(x.w?.o).slice(-200).replace(/\s+/g, ' ');
    check('walk safety: the app redirecting to a sign-in page (another host, /sso/saml) is blocked, not followed, before any model call' + dbg(b) + ' ', b.rj.outcome === 'blocked' && b.rj.blocked_reason === 'sign-in required' && b.modelCalls === 0 && /sign-in (page|address)/.test(b.rj.blocked_detail || ''));

    const c = await walk('/idp', 'idp');
    check('walk safety: a page that asks for a username and says "Sign in" is a wall even on a neutral path' + dbg(c) + ' ', c.rj.outcome === 'blocked' && c.modelCalls === 0);

    // not a wall: an app page with a credential-looking field; the persona's attempt to type a real email into it is refused in code
    const d = await walk('/app', 'attempt', { field: 'Search' });
    const typedStep = d.sj.find(s => s.action === 'type');
    check('walk safety: typing into a credential-looking field is refused in code ("not typed")' + (typedStep ? ' | ' + JSON.stringify(typedStep).slice(0, 300) : ': ' + String(d.w?.o).slice(-250)), !!typedStep && /not typed:/.test(typedStep.result || '') && !!typedStep.safety);
    check('walk safety: what the persona tried to type is not stored (text, intention and memory), and no email appears anywhere in run.json or steps.json', !/someone@dialpad\.com|password123/.test(d.raw) && typedStep?.text === '[not typed]');
    const e = await walk('/app', 'email', { field: 'Find' });
    const t2 = e.sj.find(s => s.action === 'type');
    check('walk safety: a real-looking email is refused even in an ordinary field', !!t2 && /real-looking email/.test(t2.result || '') && !/someone@dialpad\.com/.test(e.raw));
  } finally { srv.close(); }
}
