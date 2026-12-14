// One persona run: a code-owned loop. The persona model sees a screenshot and the text visible in it.
// A separate executor call maps its plain-words intention to a control. Code does the rest.
//
// node walk.mjs --persona P.yaml --task T.yaml [--adapter A.yaml] --size small-laptop --out DIR
//               [--provider claude|codex] [--model M] [--exec-model M] [--max-steps 25] [--base URL] [--zoom 1]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { sizeList, openContext, settle, snapshotAll, HUMAN_CHECK } from './lib.mjs';
import { dismissOverlays } from './dismiss.mjs';
import { ask, pickProvider, modelFor } from './providers.mjs';
import { SUI_HOME } from './env.mjs';

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > -1 ? process.argv[i + 1] : d; };
const need = k => { const v = arg(k); if (!v) throw new Error(`missing --${k}`); return v; };
const load = p => YAML.parse(fs.readFileSync(p, 'utf8'));

const persona = load(need('persona')).persona;
const task = load(need('task')).task;
const adapter = arg('adapter') ? load(arg('adapter')).adapter : {};
const size = sizeList(arg('size', 'small-laptop'))[0];
const zoom = Number(arg('zoom', persona.context?.zoom ?? 1));
const out = path.resolve(need('out')); fs.mkdirSync(path.join(out, 'steps'), { recursive: true });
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

const PERSONA_SYSTEM = `You predict what one specific person would do and expect on a web page. You are not an assistant and you are not helping to complete the task efficiently.
Rules:
- Use only what this person knows (their knowledge state below) plus what is visible on the screen. Do not use any knowledge they lack, even if you know it. If a word or control is unfamiliar to them, they guess from context, hover, look for help or give up, as this person would.
- Never assume hidden features. You only see the screenshot and the visible text you are given.
- Behave with this person's habits, patience and reading style.
- Answer the per-screen questions before choosing an action. Describe the element to use in plain words (what it says or looks like and where it is), never by id or selector.
- If nothing visible fits what they want, say so and choose scroll, back or give_up.
- To submit a form or search after typing, use press_enter (the typed text stays in the box). Never type the word Enter.`;

const personaCard = () => `ROLE: ${persona.role}
SITUATION: ${persona.context?.situation ?? ''}; familiarity: ${persona.context?.familiarity ?? ''}
KNOWS: ${(persona.knowledge?.known ?? []).join('; ') || 'nothing specific'}
HAS WRONG IDEAS ABOUT: ${Object.entries(persona.knowledge?.confused ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ') || 'nothing specific'}
DOES NOT KNOW: ${unknownTerms.join('; ') || 'nothing specific'}
HABITS: ${Object.entries(persona.tendencies ?? {}).map(([k, v]) => `${k}: ${v}`).join('; ')}
${(persona.examples ?? []).length ? 'EXAMPLES OF THIS PERSON:\n- ' + persona.examples.join('\n- ') : ''}`;

const PERSONA_SCHEMA = {
  type: 'object', additionalProperties: false,
  properties: {
    looking_for: { type: 'string' }, expects: { type: 'string', description: 'which visible element they will use and what it will do' },
    confidence: { type: 'integer', minimum: 1, maximum: 5 }, confusion: { enum: ['none', 'slight', 'very'] },
    if_wrong: { type: 'string' },
    action: { enum: ['click', 'type', 'select', 'press_enter', 'scroll_down', 'scroll_up', 'scroll_left', 'scroll_right', 'back', 'give_up', 'done'] },
    intention: { type: 'string', description: 'plain words: what to click/type/select and where it is on screen' },
    text: { type: 'string', description: 'text to type or the option to select' },
    memory_note: { type: 'string', description: 'max 300 chars: what this person now believes and has tried' },
  },
  required: ['looking_for', 'expects', 'confidence', 'confusion', 'if_wrong', 'action', 'intention', 'memory_note'],
};
const EXEC_SCHEMA = { type: 'object', additionalProperties: false, properties: { id: { type: ['integer', 'null'] }, reason: { type: 'string' } }, required: ['id', 'reason'] };
const EXEC_SYSTEM = `You turn a person's plain-words intention into one element id from a list of visible page elements. Pick the element that best matches the words, even if it is not what you would choose. If no element plausibly matches what they described, return id null and say what is missing. Never fix their mistakes or pick a better element than the one described.`;

// ---- outcome check, evaluated by code ----
const one = (c, url, text) => (c.urlIncludes && url.includes(c.urlIncludes)) || (c.urlMatches && new RegExp(c.urlMatches).test(url)) || (c.textIncludes && text.toLowerCase().includes(c.textIncludes.toLowerCase()));
const checkMet = (check, url, text) => !check ? false : check.all ? check.all.every(c => one(c, url, text)) : (check.any ?? [check]).some(c => one(c, url, text));

// ---- run ----
const allowed = new Set(adapter.safety?.allowedHosts ?? [new URL(startUrl).hostname]);
const blocked = (adapter.safety?.blockedClickNames ?? []).map(s => new RegExp(s, 'i'));
const PRIVATE = h => /^(localhost|.*\.localhost|.*\.local|.*\.internal)$/i.test(h) || /^(127\.|10\.|192\.168\.|169\.254\.|0\.0\.0\.0$|172\.(1[6-9]|2\d|3[01])\.)/.test(h) || h === '::1' || /^(fc|fd|fe80)/i.test(h);
const dialogs = [], newPages = [], blockedNav = new Set();
let toolStop = null, netStreak = 0;   // step where the tool's own rules or the network, not the app, stopped the run
const watch = pg => pg.on('dialog', d => { dialogs.push(`${d.type()}: ${d.message().slice(0, 100)}`); d.dismiss().catch(() => {}); });
let browser, context, engine, page, visible = adapter.browser?.headless === false;
async function start(cfg, url) {
  ({ browser, context, engine } = await openContext(size, zoom, cfg));
  // Safety: the top-level page may only navigate to allowed hosts. Scripts, images and challenge widgets from other hosts load normally.
  await context.route('**/*', r => { try {
    const q = r.request(); if (!(q.isNavigationRequest() && q.frame().parentFrame() === null)) return r.continue();
    const url = q.url(); if (url.startsWith('about:')) return r.continue();
    const u = new URL(url), host = u.hostname.replace(/^\[|\]$/g, '');
    const web = u.protocol === 'http:' || u.protocol === 'https:';
    // Even with "*", only web pages and never the local network, unless that host is listed by name in the adapter.
    const ok = web && (allowed.has(host) || (allowed.has('*') && !PRIVATE(host)));
    if (ok) return r.continue();
    blockedNav.add(web ? host : u.protocol); r.abort();
  } catch { r.continue(); } });
  page = await context.newPage(); watch(page);
  context.on('page', p => { if (p !== page) { watch(p); newPages.push(p); } });
  await page.goto(url, { waitUntil: 'load', timeout: 30000 }).catch(e => { throw new Error(`could not open ${url}: ${String(e).split('\n')[0]}`); });
  await settle(page, { first: true });
}
// A human check needs a person, so a headless run moves to a visible window at the same page (its own saved profile) and waits.
async function showToPerson() {
  const url = page.url();
  const dir = path.join(SUI_HOME, 'profiles', 'runs', path.basename(out).replace(/[^a-z0-9]+/gi, '-'));
  await browser.close().catch(() => {});
  visible = true; await start({ profile: dir, headless: false }, url);
}
await start(adapter.browser, startUrl);

const log = []; const memory = []; let notes = ''; let deadEnds = 0, backs = 0, outcome = 'budget', netError = false;
const stateHash = s => crypto.createHash('md5').update(page.url() + '|' + s.scrollY + '|' + s.items.length + '|' + s.items.map(i => i.name + '=' + i.value).join(';') + '|' + crypto.createHash('md5').update(s.text).digest('hex')).digest('hex');
const isCheck = async () => HUMAN_CHECK.test(page.url() + ' ' + await page.title().catch(() => '') + ' ' + await page.evaluate(() => document.body?.innerText?.slice(0, 600) ?? '').catch(() => ''));
const dist = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
const rematch = (it, now) => now.items.filter(i => i.frame === it.frame && i.tag === it.tag && i.name === it.name && (i.role || '') === (it.role || '')).sort((a, b) => dist(a.box, it.box) - dist(b.box, it.box))[0] ?? null;

for (let step = 1; step <= MAX_STEPS; step++) {
  // Human check (captcha, "are you a robot"): never bypassed. A person handles it in a visible window; the run waits, or ends.
  if (await isCheck()) {
    if (!visible) { console.error(`HUMAN CHECK: a check is blocking the page. Opening a visible window for you (${path.basename(out)}).`); try { await showToPerson(); } catch (e) { outcome = 'blocked_by_check'; log.push({ step, note: 'a human check is shown and a visible window could not be opened: ' + e.message }); break; } }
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
  const snap = await snapshotAll(page);
  const hash = stateHash(snap);
  const shot = `steps/${String(step).padStart(2, '0')}.png`;
  await page.screenshot({ path: path.join(out, shot) });
  const entry = { step, url: page.url().replace(/^https?:\/\/[^/]+/, ''), shot, viewport: snap.viewport, ...(dismissed.length ? { dismissed } : {}) };

  let p;
  try {
    p = await model('persona', {
      system: PERSONA_SYSTEM, schema: PERSONA_SCHEMA, images: [shot],
      prompt: `${personaCard()}\n\nGOAL (in this person's words): ${task.goal}\n\nSTEP ${step} of at most ${MAX_STEPS}. Dead ends in a row: ${deadEnds}. Backtracks used: ${backs}/${MAX_BACK}.\n` +
        `RECENT HISTORY:\n${memory.slice(-4).map(m => `- step ${m.step}: ${m.did} -> ${m.result}`).join('\n') || '- none yet'}\nYOUR NOTES SO FAR: ${notes || 'none'}\n\n` +
        `The attached screenshot ./${shot} shows the part of the page the person can currently see (the window is ${snap.viewport.w}x${snap.viewport.h}). Look at it.\nTEXT VISIBLE IN THE SCREENSHOT (the page may continue above or below):\n"""\n${snap.viewText}\n"""\n\nAnswer the questions, then choose one action.`,
    });
  } catch (e) { entry.error = 'persona call failed: ' + e.message; log.push(entry); outcome = 'error'; break; }
  entry.probe = { looking_for: p.looking_for, expects: p.expects, confidence: p.confidence, confusion: p.confusion, if_wrong: p.if_wrong };
  entry.action = p.action; entry.intention = p.intention; entry.text = p.text; notes = (p.memory_note || '').slice(0, 300);

  if (p.action === 'give_up') { outcome = 'gave_up'; log.push(entry); break; }
  if (p.action === 'done') { outcome = !task.success_check ? 'finished' /* no automatic check: the person decided */ : checkMet(task.success_check, page.url(), snap.text) ? 'success' : 'false_finish'; log.push(entry); break; }

  let result = '', opened = false;
  if (p.action === 'press_enter') {
    const f = await page.evaluate(() => { const a = document.activeElement; const sub = a?.form?.querySelector('[type=submit],button'); return { name: (a?.getAttribute?.('aria-label') || a?.innerText || a?.value || a?.name || '').toString().slice(0, 80), submit: (sub?.innerText || sub?.value || '').slice(0, 80) }; }).catch(() => ({ name: '', submit: '' }));
    if (blocked.some(r => r.test(f.name) || r.test(f.submit))) { result = 'blocked by test-environment safety rule'; entry.blocked = f.submit || f.name; }
    else { await page.keyboard.press('Enter'); result = 'pressed Enter'; }
  } else if (p.action === 'scroll_left' || p.action === 'scroll_right') {
    await page.mouse.wheel((p.action === 'scroll_right' ? 1 : -1) * Math.round(snap.viewport.w * 0.6), 0); result = 'scrolled sideways';
  } else if (p.action === 'scroll_down' || p.action === 'scroll_up') {
    await page.mouse.wheel(0, (p.action === 'scroll_down' ? 1 : -1) * Math.round(snap.viewport.h * 0.8)); result = 'scrolled';
  } else if (p.action === 'back') {
    backs++; if (backs > MAX_BACK) { outcome = 'gave_up'; entry.note = 'backtrack budget used up'; log.push(entry); break; }
    await page.goBack().catch(() => {}); result = 'went back';
  } else {
    // Controls on screen first, and not hidden under a banner or dialog, so long pages do not crowd out what is visible.
    const ordered = [...snap.items.filter(i => i.inView && !i.covered), ...snap.items.filter(i => !i.inView)];
    const items = ordered.slice(0, 150).map(i => `${i.id} | ${i.role || i.tag}${i.type ? ':' + i.type : ''} | "${i.name}"${i.near && !i.name ? ` next to the text "${i.near}"` : ''}${i.placeholder ? ` placeholder="${i.placeholder}"` : ''}${i.value ? ` value="${i.value}"` : ''} | at x=${i.box.x},y=${i.box.y} size ${i.box.w}x${i.box.h}${i.inView ? '' : ' (not in the visible window)'}`).join('\n');
    let ex;
    try { ex = await model('executor', { system: EXEC_SYSTEM, schema: EXEC_SCHEMA, prompt: `Action: ${p.action}${p.text ? ` with "${p.text}"` : ''}\nThe person said: ${p.intention}\n\nVisible elements (id | kind | name | position):\n${items}` }); }
    catch (e) { entry.error = 'executor call failed: ' + e.message; log.push(entry); outcome = 'error'; break; }
    entry.executor = ex;
    const it = snap.items.find(i => i.id === ex.id);
    if (!it) result = 'nothing visible matched what they described';
    else if (blocked.some(r => r.test(it.name))) { result = 'blocked by test-environment safety rule'; entry.blocked = it.name; }
    else {
      // The page may have re-rendered while the models were thinking: find the same control again just before acting.
      const now = await snapshotAll(page); const tgt = rematch(it, now);
      if (!tgt) result = `"${it.name || it.tag}" is no longer on the page`;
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
          } else if (p.action === 'type') await loc.fill(p.text ?? '', { timeout: 4000 });
          else if (p.action === 'select') {
            const opts = await loc.locator('option').allTextContents(); const want = (p.text || '').toLowerCase();
            const hit = opts.find(o => o.toLowerCase() === want) ?? opts.find(o => o.toLowerCase().includes(want));
            if (!hit) throw new Error('no such option'); await loc.selectOption({ label: hit });
          } else await loc.click({ timeout: 4000 });
          result = `${p.action} on "${it.name || it.tag}"`;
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
  const changed = h2 !== hash || opened; deadEnds = changed ? 0 : deadEnds + 1;
  if (blockedNav.size && toolStop === null) toolStop = step;
  if (page.url().startsWith('chrome-error:')) { netError = true; netStreak++; if (toolStop === null) toolStop = step; entry.note = 'the browser could not load the page (network error)'; if (netStreak >= 2) { outcome = 'error'; entry.result = result; log.push(entry); break; } } else netStreak = 0;
  entry.result = result; entry.changed = changed; if (dialogs.length) entry.dialogs = dialogs.splice(0);
  memory.push({ step, did: `${p.action}: ${p.intention}`.slice(0, 140), result: `${result}; page ${changed ? 'changed' : 'did not change'}` });
  log.push(entry);
  if (checkMet(task.success_check, page.url(), after.text)) { outcome = 'success'; entry.note = 'success check met'; await page.screenshot({ path: path.join(out, 'steps/final.png') }); break; }
  if (deadEnds >= DEAD_ENDS) { outcome = 'gave_up'; entry.note = `${DEAD_ENDS} dead ends in a row (persona limit)`; break; }
}
const finalSnap = await snapshotAll(page).catch(() => null);
if (outcome !== 'success' && finalSnap && checkMet(task.success_check, page.url(), finalSnap.text)) outcome = outcome === 'false_finish' ? 'success_after_false_finish' : 'success';
const finalUrl = page.url();
await browser.close();
fs.writeFileSync(path.join(out, 'steps.json'), JSON.stringify(log, null, 1));
const run = { final_url: finalUrl, final_page_text: finalSnap?.text?.slice(0, 2500) ?? null, persona: persona.id, task: task.id, size: size.name, zoom, browser_engine: engine,
  provider, model: MODEL, exec_model: EXEC_MODEL, ...(outcome !== 'success' && blockedNav.size ? { blocked_navigations: [...blockedNav] } : {}), ...(outcome !== 'success' && netError ? { net_error: true } : {}), ...(outcome !== 'success' && toolStop !== null ? { tool_stop_step: toolStop } : {}), outcome, steps: log.length, cost_usd: Number(cost.toFixed(3)), tokens, started_at: new Date().toISOString() };
fs.writeFileSync(path.join(out, 'run.json'), JSON.stringify(run, null, 1));
console.log(JSON.stringify(run));
