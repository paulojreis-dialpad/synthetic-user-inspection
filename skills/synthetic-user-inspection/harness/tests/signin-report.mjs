// Tests for the report of a folder that was run without a signed-in session: no sign-in screen is ever shown as a finding, no model is called, emails are masked.
// Model-free: hand-made run folders, a stub `claude` command that counts its calls (a call would show in the count), a stub `open` command for the auto-open check.
import zlib from 'node:zlib';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
function png(w, h) {
  const row = w * 3 + 1, raw = Buffer.alloc(row * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * row + 1 + x * 3; raw[o] = x * 255 / w; raw[o + 1] = y * 255 / h; raw[o + 2] = 200; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const EMAIL = 'paulo.reis@dialpad.com';
const APP = 'https://app.example.test';
const OKTA = 'https://dialpad.okta.com/app/dialpad_app/exk1/sso/saml';

export default async function ({ check, run, here, tmp, fs, path }) {
  const oc = await import(pathToFileURL(path.join(here, 'outcome.mjs')).href);
  const { collect } = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const root = path.join(tmp, 'signin-report'); fs.rmSync(root, { recursive: true, force: true }); fs.mkdirSync(root, { recursive: true });
  const put = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof d === 'string' || Buffer.isBuffer(d) ? d : JSON.stringify(d, null, 1)); };
  const readJ = f => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  const text = h => h.replace(/<style[\s\S]*?<\/style>/g, ' ').replace(/<script[\s\S]*?<\/script>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&middot;/g, '·').replace(/\s+/g, ' ');

  // ---- stub commands: `claude` counts its calls, `open` and `xdg-open` log theirs ----
  const stubDir = path.join(root, 'stub'), countFile = path.join(stubDir, 'count'), openLog = path.join(stubDir, 'opened');
  fs.mkdirSync(stubDir, { recursive: true });
  put(path.join(stubDir, 'claude'), `#!/bin/sh\necho x >> "${countFile}"\ncat > /dev/null\nprintf '{"is_error":false,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"structured_output":{"findings":[],"issues":[],"dropped":[],"best":0,"reason":"stub"}}'\n`);
  for (const n of ['open', 'xdg-open']) put(path.join(stubDir, n), `#!/bin/sh\necho "$@" >> "${openLog}"\n`);
  for (const n of ['claude', 'open', 'xdg-open']) fs.chmodSync(path.join(stubDir, n), 0o755);
  const calls = () => { try { return fs.readFileSync(countFile, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const logged = () => { try { return fs.readFileSync(openLog, 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  // the stub is started detached, so give it time; wait longer (up to 5 s) while nothing is logged and something is expected
  const opens = async (expect = false) => { for (let i = 0; i < (expect ? 50 : 8); i++) { await new Promise(r => setTimeout(r, 100)); if (expect && logged()) break; } return logged(); };
  const reset = () => { fs.rmSync(countFile, { force: true }); fs.rmSync(openLog, { force: true }); };
  // The tool opens a report only where there is no SUI_NO_OPEN / CI and (off macOS and Windows) a display; the stub `open` stands in for the browser.
  const canOpen = process.platform !== 'win32';
  const withEnv = async (set, fn) => {
    const old = {}; for (const [k, v] of Object.entries(set)) { old[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    try { return await fn(); } finally { for (const [k, v] of Object.entries(old)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
  };
  const env = { PATH: stubDir + path.delimiter + process.env.PATH, SUI_PROVIDER: 'claude', SUI_NO_OPEN: undefined, CI: undefined, ...(process.platform === 'linux' ? { DISPLAY: process.env.DISPLAY || ':0' } : {}) };

  // ---- hand-made run folders ----
  // runs: [{ pid, size, outcome, url, title, text, blocked: { detail, url } | null, steps: [...], shot: bool }]
  const rid = r => `${r.pid}__${r.size}__r1`;
  const mk = (name, runs, { grid = true, outcomeJson = null } = {}) => {
    const dir = path.join(root, name);
    put(path.join(dir, 'inputs/task.yaml'), 'task:\n  id: t\n  goal: Find the settings page\n');
    put(path.join(dir, 'inputs/test.yaml'), `test:\n  checks: [sizes, copy, walkthrough]\n  base: ${APP}\n`);
    put(path.join(dir, 'inputs/adapter.yaml'), `adapter:\n  id: x\n  start: { base: "${APP}", url: / }\n  safety:\n    allowedHosts: ["*", app.example.test]\n  browser:\n    profile: ~/.synthetic-user-inspection/profiles/never-opened-by-this-test\n    headless: true\n`);
    for (const p of new Set(runs.map(r => r.pid))) put(path.join(dir, `inputs/persona-${p}.yaml`), `persona:\n  id: ${p}\n  role: Role of ${p}\n  context:\n    situation: s\n  knowledge:\n    known: []\n    unknown: []\n`);
    put(path.join(dir, 'results.json'), runs.map(r => ({ pid: r.pid, size: r.size, r: 1, outcome: r.outcome, final_url: r.url ?? null, steps: (r.steps || []).length })));
    for (const r of runs) {
      put(path.join(dir, 'runs', rid(r), 'steps.json'), r.steps || []);
      if (r.shot) put(path.join(dir, 'runs', rid(r), 'steps/final.png'), png(300, 180));
      put(path.join(dir, 'runs', rid(r), 'run.json'), { final_url: r.url ?? null, final_title: r.title ?? null, ...(r.shot ? { final_shot: 'steps/final.png' } : {}), final_page_text: r.text ?? '', window: { w: 1000, h: 600 }, dpr: 1, outcome: r.outcome, provider: 'claude', model: 'sonnet', exec_model: 'haiku', headless: true,
        steps: (r.steps || []).length, ...(r.blocked ? { blocked_reason: 'sign-in required', blocked_detail: r.blocked.detail, blocked_url: r.blocked.url } : {}), ...(r.extra || {}) });
    }
    if (grid) { put(path.join(dir, 'sweep/size-grid.json'), [{ screen: 'home', url: '/', size: 'small-laptop', zoom: 1, viewport: { w: 1000, h: 600 }, shot: 'home__small-laptop__z1.png', dismissed: [], text: 'x'.repeat(400), controlNames: ['a', 'b', 'c', 'd'], flags: [] }]); put(path.join(dir, 'sweep/home__small-laptop__z1.png'), png(300, 180)); }
    if (outcomeJson) put(path.join(dir, 'outcome.json'), outcomeJson);
    return dir;
  };
  const tg = (name, type = 'text') => ({ name, tag: 'input', role: 'textbox', type, box: { x: 10, y: 10, w: 100, h: 20 } });
  // what the incident looked like: the persona typed an email and a guessed password into the sign-in page and clicked on
  const loginSteps = pw => [
    { step: 1, url: OKTA, action: 'type', intention: 'Type the work email', target: tg('Username'), typed: EMAIL, result: `type on "Username" with ${EMAIL}`, probe: { looking_for: 'email box', expects: 'next', confidence: 4, confusion: 'none' }, ms: 100 },
    { step: 2, url: OKTA, action: 'type', intention: 'Type a password', target: tg('Password', 'password'), typed: pw, result: 'type on "Password"', probe: { looking_for: 'password', expects: 'next', confidence: 4, confusion: 'none' }, ms: 100 },
    { step: 3, url: OKTA, action: 'give_up', intention: `I cannot get past this page for ${EMAIL}`, probe: { looking_for: 'the app', expects: 'the app', confidence: 1, confusion: 'very' }, ms: 100 }];
  const oktaRun = (pid, size, pw) => ({ pid, size, outcome: 'gave_up', url: OKTA, title: 'Dialpad - Sign In', text: `Sign In\nUsername\nPassword\nKeep me signed in\nNeed help signing in? ${EMAIL}`, steps: loginSteps(pw) });
  const blockedRun = (pid, size, step = false) => ({ pid, size, outcome: 'blocked', url: OKTA, title: 'Dialpad - Sign In', text: 'Sign In', blocked: { detail: `The app sent the browser to a sign-in page (dialpad.okta.com) and the walk stopped before any model call. ${EMAIL} was not typed.`, url: OKTA },
    steps: step ? [{ step: 1, url: APP + '/', action: 'click', intention: 'Open settings', target: tg('Settings'), result: 'could not click "Settings"', probe: { looking_for: 'settings', expects: 'a page', confidence: 1, confusion: 'very' }, ms: 100 }] : [] });
  const appRun = (pid, size, extra = {}) => ({ pid, size, outcome: 'finished', url: APP + '/settings', title: 'Settings', text: 'Settings\nProfile\nBilling', shot: false, steps: [
    { step: 1, url: APP + '/', action: 'click', intention: 'Open settings', target: tg('Settings'), result: 'click on "Settings"', probe: { looking_for: 'settings', expects: 'a page', confidence: 4, confusion: 'none' }, ms: 100 },
    { step: 2, url: APP + '/settings', action: 'done', intention: 'The settings page is open', probe: { looking_for: 'settings', expects: 'done', confidence: 5, confusion: 'none' }, ms: 100 }], ...extra });
  const build = async (dir, flags = []) => { fs.rmSync(path.join(dir, 'report.html'), { force: true }); const r = await run('report.mjs', [dir, ...flags]); return { r, html: fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '' }; };
  const SENTENCE = 'The session was not signed in. The synthetic personas stopped at a sign-in page, so nothing below is about the app you meant to test.';
  const ADVICE = 'Run sw login for this adapter, check it says Signed in: yes, then run again.';

  // ---- 1. every run ended on the identity provider (as in the incident: the runs "finished" or gave up on the sign-in page) ----
  const sizesA = ['small-laptop', 'phone'], pidsA = ['alex', 'sam'];
  const A = mk('okta-all', pidsA.flatMap(p => sizesA.map(z => oktaRun(p, z, p === 'alex' ? 'password123' : 'hunter2'))));
  const stA = oc.signInState(A);
  check('signin-report: a folder where every run ended on dialpad.okta.com is "not signed in", with the host and the count', stA.notSignedIn && stA.stopped === 4 && stA.considered === 4 && stA.hosts[0]?.[0] === 'dialpad.okta.com' && stA.hosts[0]?.[1] === 4 && stA.startHost === 'app.example.test');
  reset();
  const a = await withEnv(env, async () => ({ ...(await build(A)), opened: await opens() }));
  const aT = text(a.html);
  check('signin-report: not signed in: the report builds and the exit code is 0' + (a.r.c ? ': ' + a.r.o.slice(-300) : ''), a.r.c === 0 && a.html.length > 1000);
  check('signin-report: not signed in: the banner says the session was not signed in, in the words of the brief', aT.includes(SENTENCE));
  check('signin-report: not signed in: the banner gives how many runs stopped and where (the host), and what to do next', aT.includes('4 of 4 runs stopped at a sign-in page') && aT.includes('dialpad.okta.com (4 runs)') && aT.includes(ADVICE));
  check('signin-report: not signed in: the banner is right under the title, before everything else', a.html.indexOf('<h1>') > 0 && a.html.indexOf('id="not-signed-in"') > a.html.indexOf('<h1>') && a.html.indexOf('id="not-signed-in"') < a.html.indexOf('Hypotheses for a designer to review') && a.html.indexOf('id="not-signed-in"') < a.html.indexOf('<nav'));
  check('signin-report: not signed in: no issue card, no outcome table, no verdict, no signals, no page check, no screens', !/<article class="issue/.test(a.html) && !/<table class="outcome"/.test(a.html) && !/class="verdict/.test(a.html) && !/class="sigtable"/.test(a.html) && !/class="screen"/.test(a.html) && !aT.includes('Task issues, most important first') && !aT.includes('Shared by 2 or more runs'));
  check('signin-report: not signed in: each withheld section is one line that says why', ['Where the runs ended', 'What the synthetic personas did', 'Task issues', 'Wording review of other pages', 'Page checks, not about the task', 'How the synthetic personas fared', 'Screens by size'].every(h => new RegExp(`<h2>${h}</h2><p class="lead dim">Not shown: [^<]+</p></section>`).test(a.html)));
  check('signin-report: not signed in: no model was called, although the stub claude command was on the PATH and --no-model was not given (' + calls() + ' calls)', calls() === 0);
  check('signin-report: not signed in: no outcome verdict and no issues file were written', !fs.existsSync(path.join(A, 'issues.json')) && !fs.existsSync(path.join(A, 'outcome.json')) && !fs.existsSync(path.join(A, 'copy.json')));
  check('signin-report: not signed in: it says so on the terminal and does not open itself', a.r.o.includes('report: ' + path.join(A, 'report.html') + ' (the session was not signed in; no issues listed)') && !/Opened the report/.test(a.r.o) && (!canOpen || a.opened === 0));
  check('signin-report: not signed in: the runs table (with where each run stopped), the appendix and the problems list are kept', /<details open><summary>Runs<\/summary>/.test(a.html) && /<th>Stopped at<\/th>/.test(a.html) && (a.html.match(/a sign-in page \(dialpad\.okta\.com\)/g) || []).length === 4 && /id="appendix"/.test(a.html) && /Problems with the tool itself \(\d+\)/.test(a.html));
  check('signin-report: not signed in: no email, no typed password and no credential text anywhere in the page', !/@dialpad\.com/.test(a.html) && !/password123|hunter2/.test(a.html));

  // ---- 2. the walk's own blocked runs (blocked_reason), and the boundary: exactly half is not "more than half" ----
  const B = mk('blocked-runs', [blockedRun('alex', 'small-laptop'), blockedRun('alex', 'phone'), blockedRun('sam', 'small-laptop'), appRun('sam', 'phone')]);
  const stB = oc.signInState(B);
  check('signin-report: runs with blocked_reason "sign-in required" count, and the host is the blocked_url one', stB.notSignedIn && stB.stopped === 3 && stB.considered === 4 && stB.hosts[0]?.[0] === 'dialpad.okta.com');
  reset();
  const b = await withEnv(env, async () => ({ ...(await build(B)), opened: await opens() }));
  const bT = text(b.html);
  check('signin-report: blocked runs: banner, "3 of 4 runs", the walk\'s plain sentence (email masked), no issues, no model call, no auto-open', bT.includes(SENTENCE) && bT.includes('3 of 4 runs stopped at a sign-in page') && bT.includes('the walk stopped before any model call. [email] was not typed.') && !/<article class="issue/.test(b.html) && calls() === 0 && !/Opened the report/.test(b.r.o) && (!canOpen || b.opened === 0));
  const half = mk('half', [blockedRun('alex', 'small-laptop'), blockedRun('alex', 'phone'), appRun('sam', 'small-laptop'), appRun('sam', 'phone')]);
  const stHalf = oc.signInState(half);
  check('signin-report: exactly half of the runs on a sign-in page is not "not signed in" (it needs more than half) but is a mixed folder', !stHalf.notSignedIn && stHalf.mixed && stHalf.stopped === 2);
  const idpOnly = mk('idp-home', ['alex', 'sam'].map(p => ({ pid: p, size: 'phone', outcome: 'finished', url: 'https://dialpad.okta.com/app/UserHome', title: 'My Apps', text: 'My Apps' })));
  check('signin-report: a final page on an identity provider host is a wall even when its text and path say nothing about signing in', oc.signInState(idpOnly).notSignedIn);
  const errs = mk('errors', [{ pid: 'alex', size: 'phone', outcome: 'error', url: null }, { pid: 'sam', size: 'phone', outcome: 'blocked_by_check', url: null }, appRun('kim', 'phone')]);
  check('signin-report: runs with a tool error or a human check are not counted either way, and no run at all is not "not signed in"', !oc.signInState(errs).notSignedIn && oc.signInState(errs).considered === 1 && !oc.signInState(mk('none', [])).notSignedIn);

  // ---- 3. a mixed folder: normal report, a warning, and the blocked runs are out of the counts, the outcome groups and the evidence ----
  const C = mk('mixed', [blockedRun('alex', 'small-laptop', true), blockedRun('alex', 'phone', true), appRun('sam', 'small-laptop'), appRun('sam', 'phone'), appRun('kim', 'small-laptop'), appRun('kim', 'phone')]);
  const blockedIds = ['alex__small-laptop__r1', 'alex__phone__r1'];
  const cands = collect(C);
  check('signin-report: mixed: findings from the blocked runs (a stumble in a run that stopped at the wall) are not collected as evidence', cands.every(c => !blockedIds.includes(c.run)) && cands.ctx.runs.every(x => !blockedIds.includes(x.id)));
  const c = await build(C, ['--no-model', '--no-open']), cT = text(c.html);
  check('signin-report: mixed: the warning says how many runs stopped and that they say nothing about the app', cT.includes('2 of 6 runs stopped at a sign-in page; those runs say nothing about the app.') && cT.includes(ADVICE));
  check('signin-report: mixed: the warning sits under the "Hypotheses for a designer" banner, and there is no "not signed in" banner', c.html.indexOf('id="some-signed-out"') > c.html.indexOf('Hypotheses for a designer to review') && !c.html.includes('id="not-signed-in"') && !cT.includes(SENTENCE));
  check('signin-report: mixed: the normal sections are there, the counts leave the blocked runs out (4 runs completed, 4 runs in the outcome table)', /<table class="outcome"/.test(c.html) && cT.includes('4 runs completed') && !cT.includes('6 runs completed') && c.html.includes('id="issues"') && cT.includes('Task issues, most important first'));
  check('signin-report: mixed: no blocked run is linked from a section, and the runs table lists all 6 with where the 2 stopped', blockedIds.every(id => !c.html.includes(`href="#run-${id}`)) && (c.html.match(/a sign-in page \(dialpad\.okta\.com\)/g) || []).length === 2 && /<th>Stopped at<\/th>/.test(c.html) && /Runs<\/summary><div class="scroll"><table>.*?<\/table>/.test(c.html));
  check('signin-report: mixed: the signals count 4 runs, not 6', (readJ(path.join(C, 'signals.json'))?.summary?.runs) === 4 && !(readJ(path.join(C, 'signals.json'))?.runs || []).some(x => blockedIds.includes(x.id)));
  const oMixed = await withEnv({ SUI_FAKE_JUDGE: 'yes', PATH: env.PATH }, async () => { reset(); const r = await run('outcome.mjs', [C]); return { r, o: readJ(path.join(C, 'outcome.json')) }; });
  check('signin-report: mixed: sw outcome leaves the blocked runs out of the groups, says "not signed in" for them, and judges the rest' + (oMixed.r.c ? ': ' + oMixed.r.o.slice(-200) : ''), oMixed.r.c === 0 && oMixed.o?.groups?.reduce((n, g) => n + g.count, 0) === 4 && blockedIds.every(id => oMixed.o.by_run[id]?.met === 'unknown' && oMixed.o.by_run[id]?.why === 'not signed in' && !oMixed.o.groups.some(g => g.runs.includes(id))) && oMixed.o.groups.every(g => g.met === 'yes') && oMixed.o.runs_signed_out === 2);

  // ---- 4. sw outcome on a folder that was not signed in: no model call, every group "unknown / not signed in" ----
  reset();
  const oA = await withEnv(env, async () => { const r = await run('outcome.mjs', [A]); return { r, o: readJ(path.join(A, 'outcome.json')) }; });
  check('signin-report: sw outcome on a not-signed-in folder makes no model call (' + calls() + ' calls) and says what to do' + (oA.r.c ? ': ' + oA.r.o.slice(-200) : ''), oA.r.c === 0 && calls() === 0 && oA.r.o.includes('Not signed in: 4 of 4 runs ended on a sign-in page') && oA.r.o.includes(ADVICE));
  check('signin-report: sw outcome: every group is met "unknown" with why "not signed in", for the groups and for each run', !!oA.o?.groups?.length && oA.o.groups.every(g => g.met === 'unknown' && g.why === 'not signed in' && g.quote === '') && Object.values(oA.o.by_run).length === 4 && Object.values(oA.o.by_run).every(v => v.met === 'unknown' && v.why === 'not signed in') && oA.o.judge.provider === null);
  check('signin-report: sw outcome: the email in the end page text and the typed password are not in outcome.json', !/@dialpad\.com/.test(JSON.stringify(oA.o)) && !/password123|hunter2/.test(JSON.stringify(oA.o)));
  const oB = await withEnv(env, async () => { reset(); const r = await run('outcome.mjs', [B]); return { r, o: readJ(path.join(B, 'outcome.json')) }; });
  check('signin-report: sw outcome on blocked runs (the blocked_url is the end page) makes no model call either', oB.r.c === 0 && calls() === 0 && oB.o?.groups?.every(g => g.met === 'unknown' && g.why === 'not signed in'));

  // ---- 5. a signed-in folder still builds the normal report; emails are masked in the page, in attributes and in the JSON, and the pictures are not touched ----
  const signedPw = [{ step: 1, url: APP + '/', action: 'type', intention: 'Type the old value', target: tg('Password', 'password'), typed: 'hunter2', result: 'type on "Password"', ms: 100 }, { step: 2, url: APP + '/', action: 'type', intention: 'Retype it', target: tg('Password', 'password'), typed: 'password123', result: 'type on "Password"', ms: 100 }];
  const gaveUp = pid => ({ pid, size: 'small-laptop', outcome: 'gave_up', url: APP + '/inbox', title: `Inbox of ${EMAIL}`, text: `Inbox\nSigned in as ${EMAIL}`, shot: true, steps: [...signedPw, { step: 3, url: APP + '/inbox', action: 'give_up', intention: `Nothing for ${EMAIL} here`, probe: { looking_for: `the invoice for ${EMAIL}`, expects: 'a list', confidence: 1, confusion: 'very' }, ms: 100 }] });
  const D = mk('signed-in', [gaveUp('alex'), gaveUp('sam'), appRun('kim', 'small-laptop', { shot: true }), appRun('kim', 'phone')],
    { outcomeJson: { goal: 'Find the settings page', judge: { provider: 'claude', model: 'judge-model-y' }, groups: [
      { key: 'g1', final_url: APP + '/inbox?login_hint=paulo.reis%40dialpad.com', final_title: `Inbox of ${EMAIL}`, count: 2, runs: ['alex__small-laptop__r1', 'sam__small-laptop__r1'], met: 'no', why: 'Only an inbox.', quote: `Signed in as ${EMAIL}`, shot: 'runs/alex__small-laptop__r1/steps/final.png', agrees: 'no', persona_said: [] },
      { key: 'g2', final_url: APP + '/settings', final_title: 'Settings', count: 2, runs: ['kim__small-laptop__r1', 'kim__phone__r1'], met: 'yes', why: 'The settings page.', quote: 'Settings Profile Billing', shot: 'runs/kim__small-laptop__r1/steps/final.png', agrees: 'yes', persona_said: [] }], by_run: {} } });
  check('signin-report: a signed-in folder is not "not signed in" and has nothing to warn about', (s => !s.notSignedIn && !s.mixed && s.stopped === 0 && s.ids.size === 0)(oc.signInState(D)));
  reset();
  const d = await withEnv(env, async () => ({ ...(await build(D, ['--no-model'])), opened: await opens(true) }));
  const dT = text(d.html);
  check('signin-report: signed in: the normal report builds (task issues, where the runs ended, how the personas fared, screens by size)' + (d.r.c ? ': ' + d.r.o.slice(-300) : ''), d.r.c === 0 && !d.html.includes('id="not-signed-in"') && !d.html.includes('id="some-signed-out"') && !dT.includes(SENTENCE) && dT.includes('Task issues, most important first') && /<table class="outcome"/.test(d.html) && d.html.includes('id="people"') && d.html.includes('id="screens"') && /<article class="issue/.test(d.html));
  check('signin-report: signed in: it opens itself as before (' + d.opened + ' open calls)' + (canOpen ? '' : ' (not checked on Windows)'), !canOpen || (d.opened === 1 && /Opened the report/.test(d.r.o)));
  check('signin-report: signed in: no email address is left in the page, and [email] stands where it was (title, quote, issue text, attribute)', !/@dialpad\.com/.test(d.html) && !/%40dialpad/i.test(d.html) && dT.includes('Inbox of [email]') && dT.includes('Signed in as [email]') && /aria-label="[^"]*Inbox of \[email\]/.test(d.html));
  check('signin-report: signed in: the pictures are still there and still valid base64 (the masking leaves the image data alone)', (u => !!u && u.every(x => /^data:image\/(jpeg|png);base64,[A-Za-z0-9+/=]{100,}$/.test(x)))(d.html.match(/data:image\/[a-z]+;base64,[^)]*/g) || []) && (d.html.match(/data:image\//g) || []).length >= 2);
  check('signin-report: signed in: no typed password is shown, and signals.json does not hold one', !/hunter2|password123/.test(d.html) && !/hunter2|password123/.test(fs.readFileSync(path.join(D, 'signals.json'), 'utf8')));
  const iss = fs.readFileSync(path.join(D, 'issues.json'), 'utf8'), sig = fs.readFileSync(path.join(D, 'signals.json'), 'utf8');
  check('signin-report: signed in: issues.json and signals.json are written with emails masked (and the issue is still there)', JSON.parse(iss).issues.length >= 1 && iss.includes('[email]') && !/@dialpad\.com/.test(iss + sig));
  fs.writeFileSync(path.join(D, 'copy.json'), JSON.stringify({ findings: [], dropped: [] }));
  // the control for the zero-call checks above: the same stub IS called for a signed-in folder when a model is allowed
  reset(); fs.rmSync(path.join(D, 'copy.json'), { force: true });
  const d2 = await withEnv(env, async () => build(D, ['--no-open']));
  check('signin-report: control: the stub claude command is called for a signed-in folder without --no-model (' + calls() + ' calls), so the zero above means something' + (d2.r.c ? ': ' + d2.r.o.slice(-200) : ''), d2.r.c === 0 && calls() >= 1);
}
