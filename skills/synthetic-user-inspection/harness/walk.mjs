// One persona run: a code-owned loop. The persona model sees a screenshot and the text visible in it.
// A separate executor call maps its plain-words intention to a control. Code does the rest.
//
// node walk.mjs --persona P.yaml --task T.yaml [--adapter A.yaml] --size small-laptop --out DIR
//               [--provider claude|codex] [--model M] [--exec-model M] [--max-steps 25] [--base URL] [--zoom 1]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { watchLocalAssets, describeLocalAssets, localDevOrigins } from './localassets.mjs';
import { classifyWall, inspectSignIn, isCredentialField, typedTextProblem, allowedStringsFrom, deepRedact, IDP_HOST, LOGIN_PATH } from './safety.mjs';
import { sizeList, openContext, settle, snapshotAll, retryNav, buildTarget, HUMAN_CHECK, navDecision, scrollLikeAPerson, waitUntilLoaded } from './lib.mjs';
import { dismissOverlays } from './dismiss.mjs';
import { ask, pickProvider, modelFor } from './providers.mjs';
import { SUI_HOME } from './env.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const need = k => { const v = arg(k); if (!v) throw new Error(`missing --${k}`); return v; };
const load = p => YAML.parse(fs.readFileSync(p, 'utf8'));

const runStart = Date.now();
const persona = load(need('persona')).persona;
const task = load(need('task')).task;
const adapter = arg('adapter') ? load(arg('adapter')).adapter : {};
const size = sizeList(arg('size', 'small-laptop'))[0];
const zoom = Number(arg('zoom', persona.context?.zoom ?? 1));
const out = path.resolve(need('out')); fs.mkdirSync(path.join(out, 'steps'), { recursive: true });
// A crash must leave a readable record (the batch only keeps the end of the output, so the message used to be lost).
const crash = e => { try { fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify({ outcome: 'error', error: String(e?.message ?? e).split('\n').slice(0, 6).join(' | ').slice(0, 700), stack: String(e?.stack ?? '').split('\n').slice(1, 5).join(' | ').slice(0, 500), steps: 0 }, null, 1)); } catch {} console.error(e); process.exit(1); };
let finishing = false;
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { try { if (!fs.existsSync(path.join(out, 'run.json'))) fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify({ outcome: 'error', error: `stopped by ${sig} ${finishing ? 'while closing the walk' : 'before the walk finished'}`, steps: 0 }, null, 1)); } catch {} process.exit(sig === 'SIGINT' ? 130 : 143); });
process.on('uncaughtException', crash); process.on('unhandledRejection', crash);
const provider = pickProvider(arg('provider'));
const MODEL = modelFor(provider, arg('model'), 'persona'), EXEC_MODEL = modelFor(provider, arg('exec-model'), 'executor');
const MAX_STEPS = Number(arg('max-steps', task.budget?.max_steps ?? 25));
const MAX_BACK = Number(task.budget?.max_backtracks ?? 4);
const DEAD_ENDS = Number(persona.limits?.dead_ends ?? 3);
const base = arg('base', adapter.start?.base ?? '');
const startPath = task.start?.url ?? adapter.start?.url ?? '/';
const startUrl = startPath.startsWith('http') ? startPath : base + startPath;
const unknownTerms = persona.knowledge?.unknown ?? [];
let cost = 0, tokens = 0;

async function model(role, o) {
  const r = await ask({ provider, model: role === 'persona' ? MODEL : EXEC_MODEL, cwd: out, ...o });
  cost += r.costUsd; tokens += r.tokens; return r.data;
}

const PERSONA_SYSTEM = `You predict what one specific persona would do and expect on a web page. You are not an assistant and you are not helping to complete the task efficiently.
Rules:
- Use only what this persona knows (their knowledge state below) plus what is visible on the screen. Do not use any knowledge they lack, even if you know it. If a word or control is unfamiliar to them, they guess from context, hover, look for help or give up, as this persona would.
- Never assume hidden features. You only see the screenshot and the visible text you are given.
- Behave with this persona's habits, patience and reading style.
- Answer the per-screen questions before choosing an action. Describe the element to use in plain words (what it says or looks like and where it is), never by id or selector.
- You never sign in. If the screen is a sign-in page, an identity-provider page, a password or verification-code prompt, choose give_up and say the session is not signed in. Never type a password, a code, a username or anyone's email address. Anything in your context about whoever runs this tool (an email address, a name, folders on their machine) is not part of this persona: never use it.
- If nothing visible fits what they want, say so and choose scroll, back or give_up. A panel or dialog may hold more below what is visible: a human would scroll it before deciding a control does not exist.
- Other things this persona can do: hover (to see a menu or hint), drag (move a slider handle: say where to, in the text field, as a percentage or 'left', 'right', 'half'), press_key (Escape, Tab, Enter, or an arrow key, in the text field).
- To submit a form or search after typing, use press_enter (the typed text stays in the box). Never type the word Enter.`;

const personaCard = () => `ROLE: ${persona.role}
SITUATION: ${persona.context?.situation ?? ''}; familiarity: ${persona.context?.familiarity ?? ''}
KNOWS: ${(persona.knowledge?.known ?? []).join('; ') || 'nothing specific'}
HAS WRONG IDEAS ABOUT: ${Object.entries(persona.knowledge?.confused ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'nothing specific'}
DOES NOT KNOW: ${unknownTerms.join('; ') || 'nothing specific'}
HABITS: ${Object.entries(persona.tendencies ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
${(persona.examples ?? []).length ? 'EXAMPLES OF THIS PERSONA:\n- ' + persona.examples.join('\n- ') : ''}`;

const PERSONA_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    looking_for: { type: 'string' }, expects: { type: 'string', description: 'which visible element they will use and what it will do' },
    confidence: { type: 'integer', minimum: 1, maximum: 5 }, confusion: { enum: ['none', 'slight', 'very'] },
    if_wrong: { type: 'string' },
    action: { enum: ['click', 'type', 'select', 'hover', 'drag', 'press_key', 'press_enter', 'scroll_down', 'scroll_up', 'scroll_left', 'scroll_right', 'back', 'give_up', 'done'] },
    intention: { type: 'string', description: 'plain words: what to click/type/select and where it is on screen' },
    text: { type: 'string', description: 'text to type or the option to select' },
    memory_note: { type: 'string', description: 'max 300 chars: what this persona now believes and has tried' },
  },
  required: ['looking_for', 'expects', 'confidence', 'confusion', 'if_wrong', 'action', 'intention', 'memory_note'],
};
const EXEC_SCHEMA = { type: 'object', additionalProperties: false, properties: { id: { type: ['integer', 'null'] }, reason: { type: 'string' } }, required: ['id', 'reason'] };
const EXEC_SYSTEM = `You turn a persona's plain-words intention into one element id from a list of visible page elements. Never pick a password, verification-code, username or email field for a typing action: return id null and say why. You are also given the screenshot the persona is looking at. Match what the persona DESCRIBES: how a control looks (its icon) and where it is on the screen matter more than its name, because names can be wrong or misleading (a button named "Settings" may be a three-dot menu, and the gear may be named something else). Positions in the list are in CSS pixels from the top left of the window; the screenshot may be larger by the device pixel ratio. Pick the element that best matches the description, even if it is not what you would choose. If no element plausibly matches what they described, return id null and say what is missing. Never fix their mistakes or pick a better element than the one described.`;

// ---- outcome check, evaluated by code ----
const one = (c, url, text) => (c.urlIncludes && url.includes(c.urlIncludes)) || (c.urlMatches && new RegExp(c.urlMatches).test(url)) || (c.textIncludes && text.toLowerCase().includes(c.textIncludes.toLowerCase()));
const checkMet = (check, url, text) => !check ? false : check.all ? check.all.every(c => one(c, url, text)) : (check.any ?? [check]).some(c => one(c, url, text));

// ---- run ----
// The whole text of the page the persona ended on, up to FINAL_TEXT_MAX characters (the outcome judge reads it). Main page first, then visible frames.
const FINAL_TEXT_MAX = 12000;
async function readFinalText(pg, snap) {
  try {
    const grab = fr => fr.evaluate(() => (document.body?.innerText || '').replace(/\n{3,}/g, '\n\n').trim()).catch(() => '');
    let text = await retryNav(pg, () => grab(pg.mainFrame()));
    for (const fr of pg.frames()) {
      if (text.length >= FINAL_TEXT_MAX) break;
      if (fr === pg.mainFrame()) continue;
      const t = await grab(fr); if (t) text += '\n' + t;
    }
    if (text) return text.slice(0, FINAL_TEXT_MAX);
  } catch {}
  return snap?.text?.slice(0, FINAL_TEXT_MAX) ?? null;
}
const allowed = new Set(adapter.safety?.allowedHosts ?? [new URL(startUrl).hostname]);
const blocked = (adapter.safety?.blockedClickNames ?? []).map(s => new RegExp(s, 'i'));
const dialogs = [], newPages = [], blockedNav = new Set();
let safetyProblem = null, signInRedirect = null, blockedReason = null, blockedDetail = null, blockedUrl = null;
// Only addresses the author wrote in the input files may be typed; anything else that looks like a real email is refused.
const allowedStrings = allowedStringsFrom([need('persona'), need('task'), arg('adapter')].filter(Boolean).map(f => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } }));
let toolStop = null, netStreak = 0;   // step where the tool's own rules or the network, not the app, stopped the run
const watch = pg => pg.on('dialog', d => { dialogs.push(`${d.type()}: ${d.message().slice(0, 100)}`); d.dismiss().catch(() => {}); });
const browserCfg0 = adapter.browser?.localDevAssets ? { ...adapter.browser, localDevOrigins: localDevOrigins(adapter) } : adapter.browser;
let assets = null;
let browser, context, engine, page, visible = adapter.browser?.headless === false || !!process.env.SUI_FORCE_VISIBLE;
async function start(cfg, url) {
  ({ browser, context, engine } = await openContext(size, zoom, cfg));
  // Safety: the top-level page may only navigate to allowed hosts. Scripts, images and challenge widgets from other hosts load normally.
  await context.route('**/*', r => { try {
    const q = r.request(); if (!(q.isNavigationRequest() && q.frame().parentFrame() === null)) return r.continue();
    const d = navDecision(allowed, q.url()); if (d.ok) return r.continue();
    blockedNav.add(d.blocked); try { const bu = new URL(q.url()); if (IDP_HOST.test(bu.hostname) || LOGIN_PATH.test(bu.pathname + bu.search)) signInRedirect = q.url(); } catch {}
    r.abort();
  } catch { r.continue(); } });
  page = await context.newPage(); watch(page); assets = watchLocalAssets(page);
  context.on('page', p => { if (p !== page) { watch(p); newPages.push(p); } });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(e => { if (signInRedirect) return; throw new Error(`could not open ${url}: ${String(e).split('\n')[0]}`); });
  if (!signInRedirect) await settle(page, { first: true });
}
// A human check needs a person, so a headless run moves to a visible window at the same page (its own saved profile) and waits.
async function showToPerson() {
  const url = page.url();
  // Reuse the saved profile (its cookies may already clear the check); only without one, a fresh profile for this run.
  const pi2 = process.argv.indexOf('--profile'), saved = String((pi2 > -1 ? process.argv[pi2 + 1] : adapter.browser?.profile) || '').replace(/^~/, process.env.HOME);
  const dir = saved && fs.existsSync(saved) ? saved : path.join(SUI_HOME, 'profiles', 'runs', path.basename(out).replace(/[^a-z0-9]+/gi, '-'));
  await browser.close().catch(() => {});
  visible = true; await start({ ...(browserCfg0 || {}), profile: dir, headless: false }, url);
}
{ const pi = process.argv.indexOf('--profile'); await start(pi > -1 && browserCfg0 ? { ...browserCfg0, profile: process.argv[pi + 1], headless: adapter.browser.headless } : browserCfg0, startUrl); }

let stepStart = Date.now();
const log = [];
// Every step records how long it took, model calls included (ms), when it is added to the log.
const pushEntry = e => { e.ms = Date.now() - stepStart; log.push(e); };
const memory = []; let notes = ''; let prevItems = 0, entry0note = null; let deadEnds = 0, backs = 0, outcome = 'budget', netError = false, gaveUpBy = null, missStreak = 0;
const stateHash = s => crypto.createHash('md5').update(page.url() + '|' + s.scrollY + '|' + s.items.length + '|' + s.items.map(i => i.name + '=' + i.value + '|' + (i.state || '')).join(';') + '|' + crypto.createHash('md5').update(s.text).digest('hex')).digest('hex');
const isCheck = async () => HUMAN_CHECK.test(page.url() + ' ' + await retryNav(page, () => page.title()).catch(() => '') + ' ' + await retryNav(page, () => page.evaluate(() => document.body?.innerText?.slice(0, 600) ?? '')).catch(() => ''));
const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const rematch = (it, now) => now.items.filter(i => i.frame === it.frame && i.tag === it.tag && i.name === it.name && (i.role || '') === (it.role || '')).sort((a, b) => dist(a.box, it.box) - dist(b.box, it.box))[0] ?? null;

for (let step = 1; step <= MAX_STEPS; step++) {
  stepStart = Date.now();
  // Human check (captcha, "are you a robot"): never bypassed. A person handles it in a visible window; the run waits, or ends.
  if (await isCheck()) {
    if (!visible) { console.error(`HUMAN CHECK: the site is showing a check. A browser window is opening now and may take focus (${path.basename(out)}).`); try { await showToPerson(); } catch (e) { outcome = 'blocked_by_check'; log.push({ step, note: 'a human check is shown and a visible window could not be opened: ' + e.message }); break; } }
    await dismissOverlays(page).catch(() => []);   // a consent dialog in the fresh window must not cover the check
    if (await isCheck()) {
      console.error(`HUMAN CHECK: please pass the check in the browser window now (waiting up to 5 minutes). Run: ${path.basename(out)}`);
      let waited = 0; while (await isCheck() && waited < 300) { await dismissOverlays(page).catch(() => []); await page.waitForTimeout(3000); waited += 3; }
      if (await isCheck()) { outcome = 'blocked_by_check'; log.push({ step, note: 'human check not passed in time' }); break; }
      log.push({ step, note: `paused ${waited}s for a person to pass a check` }); step--; continue;
    }
  }
  if (adapter.hide?.length) await page.addStyleTag({ content: adapter.hide.map(s => `${s}{visibility:hidden!important}`).join('') }).catch(() => {});
  const dismissed = await dismissOverlays(page).catch(() => []);   // cookie banners, promos, sign-in prompts: cleared before the person looks
  if (dismissed.length) await settle(page);
  // Do not photograph a loading splash: wait (up to 15 s) until the app shows something to use. Also after a step that sent the page back to a near-empty screen.
  let snap = await snapshotAll(page);
  if (step === 1 || (prevItems >= 10 && snap.items.length < 3)) {
    const lw = await waitUntilLoaded(page, () => snapshotAll(page)); snap = lw.snap;
    if (!lw.loaded) entry0note = 'the page still showed almost nothing after the wait (a loading screen?)';
  }
  prevItems = snap.items.length;
  const hash = stateHash(snap);
  const shot = `steps/${String(step).padStart(2, '0')}.png`;
  await retryNav(page, () => page.screenshot({ path: path.join(out, shot) }));
  const entry = { step, items: snap.items.length, text_len: snap.viewText.length, ...(entry0note ? { loading_note: entry0note } : {}), url: page.url().replace(/^https?:\/\/[^/]+/, ''), shot, viewport: snap.viewport, ...(dismissed.length ? { dismissed } : {}) };

  // HARD STOP: at a sign-in wall the run ends here, before any model call. A persona never signs in, types credentials or follows a login redirect.
  {
    const info = await retryNav(page, () => page.evaluate(inspectSignIn)).catch(() => ({}));
    const pw = snap.items.some(i => String(i.type).toLowerCase() === 'password');
    const wall = classifyWall({ url: page.url(), title: info.title, text: info.text, hasPassword: !!info.hasPassword || pw, hasUserField: !!info.hasUserField }, { startHost: new URL(startUrl).hostname, allowedHosts: [...allowed], redirectedTo: signInRedirect });
    const here = page.url(), offHost = !allowed.has('*') && !/^(about:|chrome-error:|data:)/.test(here) && !navDecision(allowed, here).ok;
    if (!wall.wall && offHost) {
      outcome = 'blocked'; blockedReason = 'left the allowed hosts'; blockedDetail = `the browser ended up on ${(() => { try { return new URL(here).hostname; } catch { return here; } })()}, which this adapter does not allow (a redirect the app made)`; blockedUrl = here;
      entry.note = `blocked: ${blockedDetail}`; pushEntry(entry);
      console.error(`LEFT THE ALLOWED HOSTS: ${blockedDetail}. This run stopped before the persona did anything. Name the host in the adapter (safety.allowedHosts) only if it is meant to be part of the test.`);
      break;
    }
    if (wall.wall) {
      outcome = 'blocked'; blockedReason = 'sign-in required'; blockedDetail = wall.reason; blockedUrl = page.url();
      entry.note = `blocked: sign-in required (${wall.reason})`; entry.blocked_kind = wall.kind; pushEntry(entry);
      console.error(`SIGN-IN REQUIRED: ${wall.reason}. This run stopped before the persona did anything. Run sw login for this adapter and check it says "Signed in: yes".`);
      break;
    }
  }

  let p;
  try {
    p = await model('persona', {
      system: PERSONA_SYSTEM, schema: PERSONA_SCHEMA, images: [shot],
      prompt: `${personaCard()}\n\nGOAL (in this persona's words): ${task.goal}\n\nSTEP ${step} of at most ${MAX_STEPS}. Dead ends in a row: ${deadEnds}. Backtracks used: ${backs}/${MAX_BACK}.\n` +
        `RECENT HISTORY:\n${memory.slice(-4).map(m => `- step ${m.step}: ${m.did} -> ${m.result}`).join('\n') || '- none yet'}\nYOUR NOTES SO FAR: ${notes || 'none'}\n\n` +
        `The attached screenshot ./${shot} shows the part of the page the persona can currently see (the window is ${snap.viewport.w}x${snap.viewport.h}). Look at it.\n${snap.scrollAreas?.length ? 'PARTS OF THE SCREEN THAT SCROLL (content hidden until scrolled): ' + snap.scrollAreas.map(a => `"${a.label}"${a.moreBelow > 24 ? ` has about ${a.moreBelow}px more below` : ''}${a.moreAbove > 24 ? ` and ${a.moreAbove}px above` : ''}`).join('; ') + '\n' : ''}TEXT VISIBLE IN THE SCREENSHOT (the page may continue above or below):\n"""\n${snap.viewText}\n"""\n\nAnswer the questions, then choose one action.`,
    });
  } catch (e) { entry.error = 'persona call failed: ' + e.message; pushEntry(entry); outcome = 'error'; break; }
  entry.probe = { looking_for: p.looking_for, expects: p.expects, confidence: p.confidence, confusion: p.confusion, if_wrong: p.if_wrong };
  entry.action = p.action; entry.intention = p.intention; entry.text = p.text; notes = (p.memory_note || '').slice(0, 300);
  if (notes) entry.memory_note = notes;

  if (p.action === 'give_up') { outcome = 'gave_up'; gaveUpBy = 'chose'; pushEntry(entry); break; }
  if (p.action === 'done') { outcome = !task.success_check ? 'finished' /* no automatic check: the person decided */ : checkMet(task.success_check, page.url(), snap.text) ? 'success' : 'false_finish'; pushEntry(entry); break; }

  let result = '', opened = false;
  if (p.action === 'press_key') {
    const k = ({ esc: 'Escape', escape: 'Escape', tab: 'Tab', enter: 'Enter', space: 'Space', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight' })[String(p.text || '').trim().toLowerCase().replace(/^arrow ?/, '')] || (/^(Escape|Tab|Enter|Space|Arrow(Up|Down|Left|Right)|Home|End|PageUp|PageDown)$/.test(String(p.text || '').trim()) ? String(p.text).trim() : null);
    if (!k) result = `that key is not available to try (${p.text})`; else { await page.keyboard.press(k); result = `pressed ${k}`; }
  } else if (p.action === 'press_enter') {
    const f = await retryNav(page, () => page.evaluate(() => { const a = document.activeElement; const sub = a?.form?.querySelector('[type=submit],button'); return { name: (a?.getAttribute?.('aria-label') || a?.innerText || a?.value || a?.name || '').toString().slice(0, 80), submit: (sub?.innerText || sub?.value || '').slice(0, 80) }; })).catch(() => ({ name: '', submit: '' }));
    if (blocked.some(r => r.test(f.name) || r.test(f.submit))) { result = 'blocked by test-environment safety rule'; entry.blocked = f.submit || f.name; }
    else { await page.keyboard.press('Enter'); result = 'pressed Enter'; }
  } else if (p.action === 'scroll_left' || p.action === 'scroll_right') {
    result = await scrollLikeAPerson(page, (p.action === 'scroll_right' ? 1 : -1) * Math.round(snap.viewport.w * 0.6), 0);
  } else if (p.action === 'scroll_down' || p.action === 'scroll_up') {
    result = await scrollLikeAPerson(page, 0, (p.action === 'scroll_down' ? 1 : -1) * Math.round(snap.viewport.h * 0.8));
  } else if (p.action === 'back') {
    backs++; if (backs > MAX_BACK) { outcome = 'gave_up'; entry.note = 'backtrack budget used up'; pushEntry(entry); break; }
    await page.goBack().catch(() => {}); result = 'went back';
  } else {
    // Controls on screen first, and not hidden under a banner or dialog, so long pages do not crowd out what is visible.
    const inDlg = snap.items.filter(i => i.inDialog);   // an open dialog: its controls first, including those below its fold
    const rest = snap.items.filter(i => !i.inDialog);
    const ordered = [...inDlg, ...rest.filter(i => i.inView && !i.covered), ...rest.filter(i => !i.inView)];
    const items = ordered.slice(0, 250).map(i => `${i.id} | ${i.role || i.tag}${i.type ? ':' + i.type : ''} | "${i.name}"${i.near && !i.name ? ` next to the text "${i.near}"` : ''}${i.placeholder ? ` placeholder="${i.placeholder}"` : ''}${i.value ? ` value="${i.value}"` : ''}${i.state ? ` [${i.state}]` : ''} | at x=${i.box.x},y=${i.box.y} size ${i.box.w}x${i.box.h}${i.inView ? '' : ' (not in the visible window)'}`).join('\n');
    let ex;
    try { ex = await model('executor', { system: EXEC_SYSTEM, schema: EXEC_SCHEMA, images: [shot], prompt: `Action: ${p.action}${p.text ? ` with "${p.text}"` : ''}\nThe persona said: ${p.intention}\n\nVisible elements (id | kind | name | position):\n${items}` }); }
    catch (e) { entry.error = 'executor call failed: ' + e.message; pushEntry(entry); outcome = 'error'; break; }
    entry.executor = ex;
    const it = snap.items.find(i => i.id === ex.id);
    if (!it) { result = 'no control on the screen matched that description (it may be described differently, be out of view in a panel that scrolls, or not exist); look at the screenshot again before repeating it'; entry.miss = true; }
    else if (blocked.some(r => r.test(it.name))) { result = 'blocked by test-environment safety rule'; entry.blocked = it.name; }
    else if (['type', 'select'].includes(p.action) && (safetyProblem = typedTextProblem(p.text, { type: it.type, name: `${it.name} ${it.nameAttr || ''}`, placeholder: it.placeholder, autocomplete: it.autocomplete, id: it.idAttr }, allowedStrings))) { result = `not typed: ${safetyProblem}`; entry.safety = safetyProblem; entry.blocked = it.name; entry._attempt = String(p.text ?? ''); }
    else {
      // The page may have re-rendered while the models were thinking: find the same control again just before acting.
      const now = await snapshotAll(page); const tgt = rematch(it, now);
      // What the step acted on and where it was just before the action (CSS px in the main window), so the report can mark it on the screenshot.
      if (tgt) entry.target = buildTarget(tgt);
      if (!tgt) { result = `"${it.name || it.tag}" is no longer on the page`; entry.miss = true; }
      else if (/disabled/.test(tgt.state || '') && ['click', 'type', 'select', 'drag'].includes(p.action)) { result = `"${it.name || it.tag}" is greyed out (disabled), so nothing happens`; entry.disabled = true; }
      else {
        const loc = (now.frames[tgt.frame] || page).locator(`[data-sw="${tgt.id}"]`).first();
        try {
          if (p.action === 'type' && tgt.type === 'date') {
            // A person types digits into the native date box; locale is en-GB (dd/mm/yyyy).
            let t = (p.text ?? '').trim(); const d = new Date(t);
            if (!/^\d{1,2}[\/.\- ]?\d{1,2}[\/.\- ]?\d{4}$/.test(t) && !isNaN(d)) t = `${String(d.getDate()).padStart(2, '0')}${String(d.getMonth() + 1).padStart(2, '0')}${d.getFullYear()}`;
            await loc.click({ position: { x: 10, y: 10 }, timeout: 4000 }); await page.keyboard.type(t.replace(/\D/g, ''), { delay: 40 });
            if (!(await loc.inputValue())) {   // stand-in for the calendar picker: same date, ISO form
              const m = t.replace(/\D/g, '').match(/^(\d{2})(\d{2})(\d{4})$/); if (!m) throw new Error('date not accepted');
              await loc.fill(`${m[3]}-${m[2]}-${m[1]}`);
            }
          } else if (p.action === 'type') {
            const editable = await loc.evaluate(e => /^(INPUT|TEXTAREA)$/.test(e.tagName) || e.isContentEditable || e.getAttribute('role') === 'textbox' || e.getAttribute('role') === 'combobox').catch(() => false);
            if (editable) { await loc.fill(p.text ?? '', { timeout: 4000 }).catch(async () => { await loc.click({ timeout: 4000 }); await page.keyboard.type(p.text ?? '', { delay: 25 }); }); }
            else { await loc.click({ timeout: 4000 }); await page.waitForTimeout(400); await page.keyboard.type(p.text ?? '', { delay: 25 }); }   // a search button that opens a box: click it, then type, as a person would
          } else if (p.action === 'hover') { await loc.hover({ timeout: 4000 }); await page.waitForTimeout(500); }
          else if (p.action === 'drag') {
            const bx = await loc.boundingBox(); if (!bx) throw new Error('control has no size');
            const want = String(p.text || '').toLowerCase(); const m = want.match(/(\d+(?:\.\d+)?)\s*%?/);
            const frac = /half|middle/.test(want) ? 0.5 : /max|right|full|up|louder|top/.test(want) ? 1 : /min|left|zero|mute|off|down|quiet|bottom/.test(want) ? 0 : m ? Math.min(1, Math.max(0, Number(m[1]) / 100)) : 0.5;
            const cur = await loc.evaluate(e => { const a = n => e.getAttribute(n); if (e.type === 'range') return (e.value - (e.min || 0)) / ((e.max || 100) - (e.min || 0)); if (a('aria-valuenow') != null) return (a('aria-valuenow') - (a('aria-valuemin') || 0)) / ((a('aria-valuemax') || 100) - (a('aria-valuemin') || 0)); return null; }).catch(() => null);
            const y = bx.y + bx.height / 2, x1 = bx.x + bx.width * frac, x0 = bx.x + bx.width * (cur ?? 0.5);
            await page.mouse.move(x0, y); await page.mouse.down(); await page.mouse.move((x0 + x1) / 2, y, { steps: 6 }); await page.mouse.move(x1, y, { steps: 6 }); await page.mouse.up();
          }
          else if (p.action === 'select') {
            const opts = await loc.locator('option').allTextContents(); const want = (p.text || '').toLowerCase();
            const hit = opts.find(o => o.toLowerCase() === want) ?? opts.find(o => o.toLowerCase().includes(want));
            if (!hit) throw new Error('no such option'); await loc.selectOption({ label: hit });
          } else await loc.click({ timeout: 4000 });
          result = `${p.action} on "${it.name || it.tag}"`;
          if (p.action === 'type') entry.typed = String(p.text ?? '').slice(0, 200);
          if (p.action === 'drag') { const st = await loc.evaluate(e => e.type === 'range' ? e.value : e.getAttribute('aria-valuenow')).catch(() => null); if (st != null) result += ` (slider now at ${st})`; }
        } catch (e) { result = `could not ${p.action} "${it.name}" (${String(e).split('\n')[0].slice(0, 80)})`; }
      }
    }
  }
  await page.waitForTimeout(500);
  if (newPages.length) {   // a click opened a new tab or window: carry on there, as a person would
    page = newPages.pop(); newPages.length = 0; opened = true; result += ' (opened in a new tab)';
    await page.waitForLoadState('load', { timeout: 15000 }).catch(() => {});
  }
  await settle(page);
  const after = await snapshotAll(page); const h2 = stateHash(after);
  const changed = h2 !== hash || opened; deadEnds = changed || entry.disabled || entry.miss ? 0 : deadEnds + 1; missStreak = entry.miss ? missStreak + 1 : 0;   // a greyed-out control is information, not a dead end
  if (blockedNav.size && toolStop === null) toolStop = step;
  if (page.url().startsWith('chrome-error:')) { netError = true; netStreak++; if (toolStop === null) toolStop = step; entry.note = 'the browser could not load the page (network error)'; if (netStreak >= 2) { outcome = 'error'; entry.result = result; pushEntry(entry); break; } } else netStreak = 0;
  entry.result = result; entry.changed = changed; if (dialogs.length) entry.dialogs = dialogs.splice(0);
  memory.push({ step, did: `${p.action}: ${p.intention}`.slice(0, 140), result: `${result}; page ${changed ? 'changed' : 'did not change'}` });
  pushEntry(entry);
  if (checkMet(task.success_check, page.url(), after.text)) { outcome = 'success'; entry.note = 'success check met'; break; }
  if (missStreak >= 4) { outcome = 'gave_up'; gaveUpBy = 'no-match'; entry.note = '4 descriptions in a row matched no control on the screen'; break; }
  if (deadEnds >= DEAD_ENDS) { outcome = 'gave_up'; gaveUpBy = 'patience'; entry.note = `${DEAD_ENDS} dead ends in a row (persona limit)`; break; }
}
// The persona is done. Whatever state the page is in (a permission prompt, a media-device wait), every step below has a time limit, so the walk always ends.
const within = (ms, p, fallback = null) => { let t; return Promise.race([Promise.resolve(p).catch(() => fallback), new Promise(r => { t = setTimeout(() => r(fallback), ms); })]).finally(() => clearTimeout(t)); };
finishing = true;
const finalSnap = await within(15000, snapshotAll(page));
const localAssets = await within(10000, assets?.summary(finalSnap?.text ?? ''));
if (localAssets?.blocking) console.error('LOCAL ASSETS: ' + describeLocalAssets(localAssets, { localDevAssets: !!adapter.browser?.localDevAssets }));
if (outcome !== 'success' && finalSnap && checkMet(task.success_check, page.url(), finalSnap.text)) outcome = outcome === 'false_finish' ? 'success_after_false_finish' : 'success';
const finalText = await within(15000, readFinalText(page, finalSnap), finalSnap?.text ?? '');
const finalUrl = page.url(); const dprNow = await within(5000, retryNav(page, () => page.evaluate(() => devicePixelRatio)));
// Whatever the outcome, keep what the persona ended on: its title and a screenshot.
const finalTitle = await within(5000, retryNav(page, () => page.title()));
const finalShot = await within(20000, retryNav(page, () => page.screenshot({ path: path.join(out, 'steps/final.png'), timeout: 15000 })).then(() => 'steps/final.png', () => null));
// Nothing a persona tried to type into a refused field is kept, and emails are masked everywhere that is stored.
for (const e of log) { if (e._attempt) { const hide = v => typeof v === 'string' ? v.split(e._attempt).join('[not stored]') : v; e.intention = hide(e.intention); e.memory_note = hide(e.memory_note); if (e.probe) for (const k of Object.keys(e.probe)) e.probe[k] = hide(e.probe[k]); delete e._attempt; }
  if (e.safety) { e.text = '[not typed]'; if ('typed' in e) e.typed = '[not typed]'; if (e.memory_note) e.memory_note = '[not stored: the persona was acting on a refused field]'; } else if (e.action === 'type' && isCredentialField({ type: e.target?.type, name: e.target?.name })) { e.text = '[credential, not stored]'; if ('typed' in e) e.typed = '[credential, not stored]'; } }
fs.writeFileSync(path.join(out, 'steps.json'), JSON.stringify(deepRedact(log), null, 1));
const run = { final_url: finalUrl, final_title: finalTitle, final_shot: finalShot, final_page_text: finalText, persona: persona.id, task: task.id, size: size.name, zoom, browser_engine: engine, window: log[0]?.viewport ?? null, dpr: dprNow, headless: !visible,
  provider, model: MODEL, exec_model: EXEC_MODEL, local_dev_assets: !!adapter.browser?.localDevAssets, ...(localAssets?.blocking ? { local_assets: localAssets } : {}), ...(outcome !== 'success' && blockedNav.size ? { blocked_navigations: [...blockedNav] } : {}), ...(outcome !== 'success' && netError ? { net_error: true } : {}), ...(outcome !== 'success' && toolStop !== null ? { tool_stop_step: toolStop } : {}), outcome, ...(outcome === 'gave_up' ? { gave_up_by: gaveUpBy, executor_misses: log.filter(e => e.miss).length } : { executor_misses: log.filter(e => e.miss).length }), steps: log.length, cost_usd: Number(cost.toFixed(3)), tokens, started_at: new Date().toISOString(), duration_ms: Date.now() - runStart };
if (blockedReason) Object.assign(run, { blocked_reason: blockedReason, blocked_detail: blockedDetail, blocked_url: blockedUrl });
fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify(deepRedact(run), null, 1));
console.log(JSON.stringify(deepRedact(run)));
// Closing the browser comes last, after the results are on disk, and it cannot hold the walk: after 10 s the browser is killed and the process exits.
await within(10000, browser.close());
try { browser.process?.()?.kill('SIGKILL'); } catch {}
process.exit(0);
