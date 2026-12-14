// Model calls through an agent command the person already has: `claude -p` or `codex exec`. No API keys.
// ask({ provider, system, prompt, schema, model, images, cwd }) -> { data, costUsd, tokens }
//   images: file paths inside cwd. claude reads them with its Read tool (scoped to cwd); codex gets them with -i.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findCommand, run } from './env.mjs';

export const DEFAULT_MODELS = { claude: { persona: 'sonnet', executor: 'haiku', review: 'sonnet' }, codex: { persona: null, executor: null, review: null } };

export function pickProvider(pref) {
  const want = pref || process.env.SUI_PROVIDER;
  if (want) { if (!findCommand(want)) throw new Error(`${want} command not found. Run: sw doctor`); return want; }
  for (const p of ['claude', 'codex']) if (findCommand(p)) return p;
  throw new Error('No model command found (claude or codex). Run: sw doctor');
}

// Model names are provider specific: ignore a name that belongs to the other provider.
export function modelFor(provider, requested, role) {
  if (requested) {
    if (provider === 'codex' && /^(sonnet|haiku|opus|claude)/i.test(requested)) return DEFAULT_MODELS.codex[role];
    if (provider === 'claude' && /^(gpt|o\d|codex)/i.test(requested)) return DEFAULT_MODELS.claude[role];
    return requested;
  }
  return DEFAULT_MODELS[provider][role];
}

// OpenAI-style strict schemas want every property required and optional ones nullable.
function strictSchema(s) {
  if (!s || typeof s !== 'object') return s;
  const o = Array.isArray(s) ? s.map(strictSchema) : { ...s };
  if (Array.isArray(s)) return o;
  if (o.properties) {
    const req = new Set(o.required || []);
    o.properties = Object.fromEntries(Object.entries(o.properties).map(([k, v]) => {
      let nv = strictSchema(v);
      if (!req.has(k)) nv = nv.enum ? { ...nv, enum: [...nv.enum, null] } : { ...nv, type: [].concat(nv.type || 'string', 'null') };
      return [k, nv];
    }));
    o.required = Object.keys(o.properties); o.additionalProperties = false;
  }
  return o;
}
const dropNulls = v => Array.isArray(v) ? v.map(dropNulls) : (v && typeof v === 'object') ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== null).map(([k, x]) => [k, dropNulls(x)])) : v;

function classify(text) {
  if (/usage limit|quota|credit balance|out of credits|exceeded your/i.test(text)) return 'quota';
  if (/not logged in|login|unauthori[sz]ed|invalid api key|authentication/i.test(text)) return 'auth';
  if (/rate.?limit|429|overloaded|503|502|timeout|timed out|temporar|ECONNRESET|socket/i.test(text)) return 'transient';
  return 'other';
}

async function once({ provider, system, prompt, schema, model, images = [], cwd, timeout }) {
  if (provider === 'claude') {
    const bin = findCommand('claude')?.path; if (!bin) throw Object.assign(new Error('claude command not found'), { kind: 'missing' });
    const args = ['-p', '--output-format', 'json', '--json-schema', JSON.stringify(schema), '--system-prompt', system,
      '--setting-sources', '', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk',
      '--tools', images.length ? 'Read' : ''];
    if (model) args.push('--model', model);
    if (images.length) args.push('--allowedTools', 'Read(./**)');
    const fullPrompt = images.length ? `${prompt}\n\nUse the Read tool to look at: ${images.map(i => './' + path.relative(cwd, path.resolve(cwd, i))).join(', ')}` : prompt;
    const r = await run(bin, args, { cwd, input: fullPrompt, timeout });
    if (r.timedOut) throw Object.assign(new Error('claude timed out'), { kind: 'transient' });
    let j; try { j = JSON.parse(r.out); } catch { throw Object.assign(new Error(`claude gave no JSON (exit ${r.code}): ${(r.err || r.out).slice(0, 200)}`), { kind: classify(r.err + r.out) }); }
    if (j.is_error || !j.structured_output) throw Object.assign(new Error(`claude: ${String(j.result || r.err).slice(0, 200)}`), { kind: classify(String(j.result) + r.err) });
    return { data: j.structured_output, costUsd: j.total_cost_usd || 0, tokens: (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0) };
  }
  if (provider === 'codex') {
    const bin = findCommand('codex')?.path; if (!bin) throw Object.assign(new Error('codex command not found'), { kind: 'missing' });
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-codex-'));
    try {
      const sf = path.join(tmp, 'schema.json'), of = path.join(tmp, 'out.json');
      fs.writeFileSync(sf, JSON.stringify(strictSchema(schema)));
      // -i takes several values, so it must be followed by another flag or it swallows the prompt.
      const args = ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--ignore-user-config'];
      for (const i of images) args.push('-i', path.resolve(cwd, i));
      args.push('--output-schema', sf, '-o', of, '-C', cwd);
      if (model) args.push('-m', model);
      args.push(`${system}\n\nDo not run commands or open files; answer only from this message and the attached images.\n\n${prompt}`);
      const r = await run(bin, args, { cwd, timeout });   // stdin is closed by run(); codex waits on it otherwise
      if (r.timedOut) throw Object.assign(new Error('codex timed out'), { kind: 'transient' });
      let raw; try { raw = fs.readFileSync(of, 'utf8'); } catch { throw Object.assign(new Error(`codex gave no answer (exit ${r.code}): ${(r.err + r.out).slice(-200)}`), { kind: classify(r.err + r.out) }); }
      const tok = (r.out + r.err).match(/tokens used\s+([\d,]+)/i);
      return { data: dropNulls(JSON.parse(raw)), costUsd: 0, tokens: tok ? Number(tok[1].replace(/,/g, '')) : 0 };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }
  throw new Error('unknown provider ' + provider);
}

export async function ask(opts) {
  const timeout = opts.timeout ?? (opts.provider === 'codex' ? 180000 : 120000);
  let last;
  for (let attempt = 0; attempt < 3; attempt++) {
    try { return await once({ ...opts, timeout }); }
    catch (e) {
      last = e;
      if (e.kind === 'quota') throw Object.assign(new Error(`${opts.provider} says the plan limit is reached: ${e.message}`), { kind: 'quota' });
      if (e.kind === 'auth' || e.kind === 'missing') throw Object.assign(new Error(`${opts.provider} is not ready (${e.message}). Run: sw doctor --live`), { kind: e.kind });
      await new Promise(r => setTimeout(r, [3000, 8000][attempt] ?? 0));
    }
  }
  throw last;
}
