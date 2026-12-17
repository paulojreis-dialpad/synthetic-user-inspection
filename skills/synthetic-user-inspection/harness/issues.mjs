// Turns what a test run found into a short, ordered list of issues.
// collect(): candidate findings from the size check, the walkthroughs and the copy review (code only).
// review():  one model call merges duplicates and drops what the screenshots and logs don't support.
// order():   recounts every issue from the runs' own steps (see applyEvidence), sorts into sections (task issues, other wording findings, probably the tool, page checks),
//            adds the end page issue the outcome shows (see shortcutIssues), cross-checks every count against a simpler independent count (see countCheck),
//            then, inside the task section only, by the stated rule:
//            persona did not complete the task, then repeated across personas, runs or sizes, then confusion, then cosmetic.
// pageChecks(): the size-check-only issues, regrouped into one entry per check kind.
// Also the small geometry helpers the report uses to point at a control (clampBox, cropRect, scaleBox).
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { ask, modelFor } from './providers.mjs';
import { readCopy } from './copy-review.mjs';
import { signalsFromRuns, independentRuns } from './signals.mjs';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// What each code flag means in plain words, and how seriously to start from.
const FLAG = {
  'dialog-taller-than-window': { label: 'Dialog taller than the window', problem: 'stops_task', title: 'A dialog is taller than the window, so its buttons may be out of reach', why: 'If the confirm button is below the edge and the dialog does not scroll, a synthetic persona may not be able to finish.', q: 'Can real users on a small laptop reach the dialog\'s main button without scrolling or zooming out?' },
  'control-off-screen-right': { label: 'Control past the right edge', problem: 'confusion', title: 'A control sits partly off the right edge of the window', why: 'Real users may not see it, or may not know the page scrolls sideways.', q: 'Do real users notice and reach the control at this window size?' },
  'horizontal-scroll': { label: 'Page scrolls sideways', problem: 'confusion', title: 'The page scrolls sideways', why: 'Sideways scrolling is easy to miss and hides content.', q: 'Do real users find the content that sits off to the right?' },
  'inner-horizontal-scroll': { label: 'Area scrolls sideways', problem: 'confusion', title: 'A table or area scrolls sideways inside the page', why: 'Columns, such as a price or a button, may be hidden until someone scrolls that area.', q: 'Do real users realise they can scroll this area to reach everything in it?' },
  'primary-below-fold': { label: 'Main button below the fold', problem: 'confusion', title: 'The main button starts below the visible window', why: 'On a short window the main action takes a scroll to reach.', q: 'How long does it take real users on a small laptop to find the main button?' },
  'clipped-text': { label: 'Text cut off', problem: 'confusion', title: 'Text is cut off with no way to read the rest', why: 'A name or label that is cut short can be misread or look like a different item.', q: 'Can real users tell these items apart when the names are cut off?' },
  'control-without-name': { label: 'Control without a name', problem: 'cosmetic', title: 'Some controls have no text name', why: 'Icon-only or unlabeled controls are hard to find and unusable with a screen reader.', q: 'Do real users know what these icon-only controls do?' },
  'small-touch-target': { label: 'Small tap target', problem: 'cosmetic', title: 'Many tap targets are small on a phone', why: 'Small, close-together targets are easy to miss with a finger.', q: 'Do real users tap the right target first time on a phone?' },
};
const NOISY = new Set(['small-touch-target', 'control-without-name', 'clipped-text']);

// ---- Where on the screen ----
// Boxes are in CSS px in the window ("viewport") the screenshot was taken in; the screenshot itself is bigger by its device pixel ratio.
const r1 = n => Math.round(n * 10) / 10;
// The part of a box that is inside the window, or null when none of it is (or the box is missing or malformed).
export function clampBox(box, vp) {
  if (!box || !vp || ![box.x, box.y, box.w, box.h, vp.w, vp.h].every(Number.isFinite)) return null;
  const x0 = Math.max(0, box.x), y0 = Math.max(0, box.y), x1 = Math.min(vp.w, box.x + box.w), y1 = Math.min(vp.h, box.y + box.h);
  if (x1 - x0 <= 0 || y1 - y0 <= 0) return null;
  return { x: r1(x0), y: r1(y0), w: r1(x1 - x0), h: r1(y1 - y0) };
}
// A size-check flag's box, only if it can be seen: new runs mark `offscreen`, old runs only have a box that may lie outside the window.
export const flagBox = (f, vp) => (!f || f.offscreen ? null : clampBox(f.box, vp));
// The part of the screen to show around a box: padding of 25% of the window width on every side, at least 320x200, kept inside the screen.
export function cropRect(box, frame, { pad = 0.25, minW = 320, minH = 200 } = {}) {
  const p = pad * frame.w;
  const w = Math.min(Math.max(minW, box.w + 2 * p), frame.w), h = Math.min(Math.max(minH, box.h + 2 * p), frame.h);
  const x = Math.min(Math.max(0, box.x + box.w / 2 - w / 2), frame.w - w), y = Math.min(Math.max(0, box.y + box.h / 2 - h / 2), frame.h - h);
  return { x: r1(x), y: r1(y), w: r1(w), h: r1(h) };
}
// CSS px in the window -> pixels of the screenshot file (imgW is the file's width).
export function scaleBox(box, vp, imgW) { const k = imgW / vp.w; return { x: Math.round(box.x * k), y: Math.round(box.y * k), w: Math.round(box.w * k), h: Math.round(box.h * k) }; }

// What the persona did to a control, in the words used on the screenshot's tag.
// what a step's result says when the action itself did not work (a click that timed out, no matching control, a blocked page)
export const FAILED = /could not|timed? ?out|timeout|no control|nothing (?:visible )?matched|no longer on the page|blocked/i;
export function stepMark(s, vp) {
  const t = s?.target; if (!t?.box) return { marks: [], offscreen: false };
  const box = clampBox(t.box, vp || s.viewport); const name = String(t.name || t.tag || 'control').replace(/\s+/g, ' ').trim();
  const verb = s.action === 'type' ? 'Typed in' : s.action === 'hover' ? 'Hovered over' : s.action === 'select' ? 'Chose from' : s.action === 'drag' ? 'Dragged' : FAILED.test(s.result || '') ? 'Tried to click' : 'Clicked';
  return box ? { marks: [{ box, label: `${verb}: ${name.length > 60 ? name.slice(0, 60).replace(/\s+\S*$/, '') + '…' : name}` }], offscreen: false } : { marks: [], offscreen: true };
}

// ---- What a run's own steps say (all counting is done from these, never from what a model wrote) ----
// Lowercase words only, padded with spaces, so that a term can be looked up as the start of a word ("scroll" finds "scrolled", not "unscrolled").
const squash = t => ' ' + String(t ?? '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
const GENERIC = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'page', 'click', 'clicked', 'step', 'task', 'persona', 'synthetic', 'user', 'users', 'run', 'runs']);
// The 2 to 6 terms an issue needs: lowercase, trimmed, no duplicates, nothing too short or too generic to mean anything.
export function cleanTerms(list) {
  const seen = new Set(), out = [];
  for (const t of Array.isArray(list) ? list : []) {
    const shown = String(t ?? '').toLowerCase().replace(/\s+/g, ' ').trim(), n = squash(shown).trim();
    if (n.length < 3 || GENERIC.has(n) || seen.has(n)) continue;
    seen.add(n); out.push(shown); if (out.length === 6) break;
  }
  return out;
}
// What a step says about what the persona looked for, expected, meant to do and got.
// The tool's own advice after a miss ("... be out of view in a panel that scrolls ...") is not something the persona or the page said, so it is left out.
export const stepText = s => squash([s?.probe?.looking_for, s?.probe?.expects, s?.intention, /^(no control|nothing visible)/i.test(s?.result || '') ? String(s.result).replace(/\(.*$/s, '') : s?.result, s?.note].filter(Boolean).join(' . '));
// A step where the persona doubted (rated itself unsure) or the action failed: what a stumble finding is made of.
export const isDoubt = s => !!s && (s.probe?.confusion === 'slight' || s.probe?.confusion === 'very' || (s.probe?.confidence && s.probe.confidence <= 2) || failedStep(s));
// Words of the interface itself. A term made only of these says nothing about one issue, because they turn up in almost every step.
const STOP = ['search', 'suggest', 'suggestion', 'dropdown', 'click', 'page', 'result', 'button', 'link', 'scroll', 'article', 'answer', 'box', 'list', 'menu', 'field', 'screen', 'site', 'text', 'icon', 'tab', 'section', 'heading', 'open', 'type'];
const FILLER = new Set(['a', 'an', 'the', 'of', 'to', 'on', 'in', 'for', 'and', 'or', 'with', 'is', 'it', 'at', 'by', 'as', 'be', 'my', 'our', 'your', 'from', 'this', 'that']);
const isStopWord = w => STOP.some(x => w === x || w === x + 's' || w === x + 'es' || w === x + 'd' || w === x + 'ed' || w === x + 'ing');
// The words of a term that carry meaning: no filler words ("the", "to").
const contentWords = t => squash(t).trim().split(' ').filter(w => w && !FILLER.has(w));
// A multi-word term (2 or more words that carry meaning) that is not just interface words ("suggested result", "search results").
export const isSpecificPhrase = t => { const w = contentWords(t); return w.length >= 2 && !w.every(isStopWord); };
// The distinct terms a step's text carries. A term that sits inside a longer matched one ("quick answer" in "quick answer box") is not a second term.
const matchedTerms = (hay, terms) => { const hit = [...new Set(terms.map(t => squash(t).trim()).filter(t => t && hay.includes(' ' + t)))]; return hit.filter(t => !hit.some(u => u !== t && u.includes(t))); };
// Does one step count for the issue? Only if its text carries 2 distinct terms, or one specific multi-word phrase. A single word, however fitting, never counts alone.
export const stepMatches = (hay, terms) => { const hit = matchedTerms(hay, terms); return hit.length >= 2 || hit.some(isSpecificPhrase); };
// A candidate's text without the bracketed notes and the "Step N on url:" lead-in that the code adds.
const candText = c => squash(String(c?.text || '').replace(/\[[^\]]*\]/g, ' ').replace(/^Step \d+ on \S+?:\s/, ''));
// Did the action itself not work (a click that timed out, no matching control)?
const failedStep = s => !!s && (!!s.miss || FAILED.test(s.result || ''));
// A step the tool may have spoiled: it failed, the one before it failed (a doubt right after a timed-out click is not a doubt about the app), or the tool had stopped the run.
export const toolAffected = (steps, idx, stop = null) => { const s = steps[idx]; return failedStep(s) || (idx > 0 && failedStep(steps[idx - 1])) || (stop !== null && stop !== undefined && s?.step >= stop); };
// A key for what happened at one step: <action>:<target name>:<what the result says, without the target>. Two runs with the same key hit the same thing.
export function causeKey(s) {
  if (!s) return null;
  const t = s.target, name = typeof t === 'string' ? t : t?.name || t?.tag || '';
  const res = String(s.result || ''), err = (res.match(/\b(\w*Error)\b/) || [])[1];
  const head = squash(res.replace(/"[^"]*"/g, ' ').replace(/\(.*$/s, ' ')).trim();
  const target = squash(name).trim().slice(0, 60).trim();
  // a step with no target and nothing in its result (a "done") says nothing about a cause
  return target || head ? `${s.action || ''}:${target}:${head}${err ? ' ' + err.toLowerCase() : ''}` : null;
}
// A page's address without host, query and hash, so that a search results page is the same page whatever was searched for.
export const urlKey = u => { try { const p = new URL(String(u ?? ''), 'https://x.invalid').pathname.replace(/\/+$/, ''); return p || '/'; } catch { return null; } };

// skip: a Set of run ids to leave out (runs that stopped at a sign-in page say nothing about the app). A run whose outcome is "blocked" is always left out.
export function collect(runDir, { skip = null } = {}) {
  const out = []; let n = 0;
  const grid = readJson(path.join(runDir, 'sweep/size-grid.json'), []);
  // size check: one candidate per kind and screen, with the sizes it shows at
  const groups = new Map();
  for (const c of grid) for (const f of c.flags || []) {
    const key = f.kind + '|' + c.screen;
    if (!groups.has(key)) groups.set(key, { kind: f.kind, screen: c.screen, url: c.url, cells: [] });
    groups.get(key).cells.push({ c, f });
  }
  for (const g of groups.values()) {
    const sizes = [...new Set(g.cells.map(x => x.c.size))];
    const seen = g.cells.map(x => ({ ...x, box: flagBox(x.f, x.c.viewport) }));
    const flagged = seen.filter(x => x.box).sort((a, b) => a.c.viewport.w - b.c.viewport.w);
    const show = flagged[0] || seen[0];
    // every flag of this kind that can be seen in the chosen screenshot (the first one is the one the crop is built around)
    const marks = seen.filter(x => x.c === show.c && x.box).slice(0, 8).map(x => ({ box: x.box, label: FLAG[g.kind]?.label || g.kind }));
    const details = [...new Set(g.cells.filter(x => x.c === g.cells[0].c || NOISY.has(g.kind)).map(x => x.f.detail))].slice(0, 3);
    const count = g.cells.filter(x => x.c.size === g.cells[0].c.size).length;
    out.push({ id: 'S' + (++n), source: 'size check', kind: g.kind, screen: g.screen, url: g.url, sizes, text: `${g.kind}${NOISY.has(g.kind) ? ` (${count} on this screen)` : ''}: ${details.join('; ')}`, shot: 'sweep/' + show.c.shot, size: show.c.size, box: marks[0]?.box, marks, offscreen: !marks.length, viewport: show.c.viewport, runs: [] });
  }
  // walkthroughs
  const results = readJson(path.join(runDir, 'results.json'), []);
  const ctx = { runs: [], startUrl: null, outcome: readJson(path.join(runDir, 'outcome.json'), null) };
  // an outcome.json made before the sign-in check may still list the runs that are left out here
  if (skip?.size && Array.isArray(ctx.outcome?.groups)) ctx.outcome = { ...ctx.outcome, groups: ctx.outcome.groups.map(g => { const runs = (g.runs || []).filter(x => !skip.has(x)); return { ...g, runs, count: runs.length }; }).filter(g => g.runs.length) };
  try { ctx.startUrl = YAML.parse(fs.readFileSync(path.join(runDir, 'inputs/task.yaml'), 'utf8'))?.task?.start?.url || null; } catch {}
  let w = 0;
  for (const r of results) {
    const id = `${r.pid}__${r.size}__r${r.r}`, d = path.join(runDir, 'runs', id), steps = readJson(path.join(d, 'steps.json'), []);
    const rj = readJson(path.join(d, 'run.json'), {});
    if (skip?.has(id) || (rj.outcome ?? r.outcome) === 'blocked') continue;
    // from the stop step on, the tool's own rules or the network stopped the run: a tool problem, not an app issue
    const stop = rj.tool_stop_step ?? null;
    ctx.runs.push({ id, pid: r.pid, size: r.size, outcome: r.outcome, steps, stop, finalUrl: rj.final_url || r.final_url || null });
    const shotOf = s => s?.shot ? `runs/${id}/${s.shot}` : null;
    const misses = steps.filter(x => x.miss).length;
    if (['gave_up', 'false_finish', 'budget'].includes(r.outcome) && stop === null) {
      const last = steps[steps.length - 1] || {}, probe = last.probe || {};
      out.push({ id: 'W' + (++w), source: 'walkthrough', kind: 'task-not-completed', run: id, step: last.step, size: r.size, sizes: [r.size], maybeTool: misses > 0, ...stepMark(last), text: `The run ${r.outcome === 'gave_up' ? (rj.gave_up_by === 'patience' ? 'stopped after repeated steps with no visible change (its patience limit)' : rj.gave_up_by === 'no-match' ? 'stopped after four descriptions in a row matched no control (possibly a limit of the tool)' : 'gave up') : r.outcome === 'budget' ? 'ran out of steps' : 'ended early believing it was done'} after ${steps.length} steps. Last wanted: ${probe.looking_for || last.intention || 'unknown'}. ${last.note || ''}${misses ? ` [${misses} step(s) in this run found no matching control, which can be a limit of the tool and not of the app]` : ''}`.trim(), shot: shotOf(last), viewport: last.viewport, runs: [id] });
    }
    steps.forEach((s, idx) => {
      if (stop !== null && s.step >= stop) return;
      const p = s.probe || {}, res = s.result || '';
      // a loading screen says nothing about the app; a greyed-out control is the app saying 'not yet', not a stumble
      if (s.disabled || s.loading_note) return;
      if (p.confusion === 'slight' || p.confusion === 'very' || (p.confidence && p.confidence <= 2) || /nothing visible matched|no control on the screen matched|could not|no longer on the page|blocked/i.test(res))
        out.push({ id: 'T' + (++w), source: 'walkthrough', kind: 'stumble', run: id, step: s.step, size: r.size, sizes: [r.size], url: s.url, text: `Step ${s.step} on ${s.url}: looking for "${p.looking_for}"; expected "${p.expects}"; confusion ${p.confusion}, confidence ${p.confidence}/5; result: ${res || s.note || ''}. [This run ${r.outcome === 'finished' || r.outcome === 'success' ? 'went on to finish the task, so the synthetic persona did find what it was after' : r.outcome === 'gave_up' ? 'later gave up' : r.outcome}.]`, shot: shotOf(s), viewport: s.viewport, runs: [id], maybeTool: toolAffected(steps, idx, stop), ...stepMark(s) });
    });
  }
  // copy review
  const copy = readCopy(runDir).findings;
  copy.forEach((c, i) => {
    const cell = grid.find(g => 'sweep/' + g.shot === c.shot) || grid.find(g => g.screen === c.screen && g.size === c.size);
    const box = clampBox(c.box, cell?.viewport), quote = String(c.text || '').replace(/\s+/g, ' ').trim();
    out.push({ id: 'C' + (i + 1), source: 'copy review', kind: c.type, screen: c.screen, url: cell?.url, sizes: [c.size], size: c.size, text: `"${c.text}" (${c.type}): ${c.why}`, question: c.question_for_people, shot: c.shot, viewport: cell?.viewport, box, marks: box ? [{ box, label: `“${quote.length > 60 ? quote.slice(0, 60).replace(/\s+\S*$/, '') + '…' : quote}”` }] : [], offscreen: !!c.box && !box, runs: [] });
  });
  // Keep every finding about a run that did not finish and every size-check finding; limit the small stumbles per run, not overall.
  const keep = []; const perRun = new Map();
  for (const c of out) { if (c.kind !== 'stumble') { keep.push(c); continue; } const k = (perRun.get(c.run) || 0) + 1; perRun.set(c.run, k); if (k <= 5) keep.push(c); }
  keep.cut = out.length - keep.length;
  // every candidate can reach the runs' own steps (not saved anywhere, not shown): the recount needs them even for runs that made no candidate
  for (const c of keep) Object.defineProperty(c, 'ctx', { value: ctx, enumerable: false });
  keep.ctx = ctx;
  return keep;
}

const REVIEW_SCHEMA = { type: 'object', additionalProperties: false, properties: {
  issues: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    title: { type: 'string' }, what: { type: 'string' }, why: { type: 'string' }, question_for_people: { type: 'string' },
    problem: { enum: ['stops_task', 'confusion', 'cosmetic'] }, theme: { enum: ['wayfinding', 'wording', 'layout', 'accessibility', 'visual', 'other'] }, alternative_explanations: { type: 'array', items: { type: 'string' } }, tool_limit_suspected: { type: 'boolean' }, evidence: { type: 'array', items: { type: 'string' } }, evidence_terms: { type: 'array', items: { type: 'string' }, description: '2 to 6 lowercase words or short phrases the claim needs' }, evidence_kind: { enum: ['doubt', 'seen'] }, screenshot_from: { type: 'string' } },
    required: ['title', 'what', 'why', 'question_for_people', 'problem', 'theme', 'alternative_explanations', 'tool_limit_suspected', 'evidence', 'evidence_terms', 'evidence_kind', 'screenshot_from'] } },
  dropped: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'] } } },
  required: ['issues', 'dropped'] };

export async function review(runDir, candidates, { provider, model }) {
  if (!candidates.length) return { issues: [], dropped: [] };
  const lines = candidates.map(c => `${c.id} [${c.source}${c.run ? ', run ' + c.run : ''}${c.sizes?.length ? ', ' + c.sizes.join('/') : ''}${c.maybeTool ? ', POSSIBLE TOOL LIMIT' : ''}] ${c.text}${c.shot ? ' (screenshot: ' + c.shot + ')' : ''}`).join('\n');
  const imgs = [...new Set(candidates.filter(c => c.shot).sort((a, b) => (a.source === 'size check') - (b.source === 'size check')).map(c => c.shot))].filter(p => fs.existsSync(path.join(runDir, p))).slice(0, 6);
  const r = await ask({ provider, model, cwd: runDir, schema: REVIEW_SCHEMA, images: imgs,
    system: `You tidy the findings of an automated inspection of a web app into a short issue list for a designer. The findings are hypotheses, not test results. They come from code checks, from synthetic personas (a language model role-playing a described persona) trying a task, and from a wording review. Be accurate and plain; do not invent anything.`,
    prompt: `Candidate findings (id, where it came from, text):\n${lines}\n\nAttached are some of the screenshots they refer to.\n\nDo this:\n- Merge candidates that describe the same underlying problem into one issue (list all their ids in "evidence").\n- Drop a candidate (put it in "dropped" with a short reason) if the screenshots and text do not support it, if it is a duplicate you merged, or if it is noise (for example dozens of small-target flags that do not matter, or a stumble that is only the synthetic persona scrolling). Do not drop a size-check finding about the main button being out of view, a dialog's buttons being out of reach, or content cut off, unless it is plainly harmless: designers rarely check small laptop windows.\n- For each issue write: a short title; "what" (what happens, one sentence, concrete); "why" (why it might matter to real users, one sentence, hedged, no certainty); "question_for_people" (one open question a researcher could ask real users to check it, for example \"Where would you look first to ...?\"); "problem": stops_task if the synthetic persona did not complete the task because of it, confusion if it may slow or mislead, which INCLUDES any finding about where the persona expected something to be, or a label or icon that points somewhere other than where the feature lives (a wayfinding problem), even when the run finished; cosmetic ONLY for purely visual polish (spacing, alignment, colour, typography) that does not change what a persona would understand or where it would look; "theme": wayfinding (where something is, or what an icon or label promises), wording, layout, accessibility, visual, or other; "screenshot_from": the id of the one candidate whose screenshot shows it best.\n- A run marked as having gone on to finish the task DID find what it was after. A hesitation, a scroll or a slight confusion in such a run is a sign of effort or doubt, never of "not found" or "cannot". Titles and descriptions must say what actually happened (for example "needed a scroll to reach the slider"), and an issue whose evidence comes only from runs that finished is at most "confusion", never "stops the task".
- For each issue give "evidence_terms": 2 to 6 lowercase words or short phrases (for example "quick answer", "scroll") that a run's own steps must contain, in what the persona looked for, expected, meant to do or got, for that run to count as evidence for the issue. Use the words of the thing in question (the label, widget or action), not generic words such as "page", "click" or "company". The code searches ALL runs for these terms and does the counting itself, so a term that never occurs gives 0 runs; give them for wording findings too (the quoted wording).
- Do not write how many runs, personas or sizes did something, and no "most", "all", "several" or "both" about them, in any field: the code adds the counts.
- For each issue give "evidence_kind": "doubt" if the claim is that the synthetic persona hesitated, doubted or rated itself unsure (the code then counts only steps where it did, and leaves out doubts that came right after a failed action, which may be the tool); "seen" if the claim is about something the persona saw, read, used or did.
- Never write that a control or setting does not exist; write that the synthetic persona did not find it. For each issue list "alternative_explanations": other reasons this could have happened, always including any limit of the tool (it cannot always see hidden or scrollable content, cannot always drag or hover, and may have clicked the wrong control) and the test account's state. Set "tool_limit_suspected" true if evidence is mostly candidates marked POSSIBLE TOOL LIMIT, or if the synthetic persona never reached the place where the thing would be.
- "question_for_people" must be addressed to real users, open, and must not assume the finding (for example \"Where would you look first to ...?\", not \"Could you find the missing thing?\").
- In titles, "what", "why" and alternatives say "the synthetic persona", never "the person", "users" or "people". Stay hedged: write "did not find" or "hesitated", never "cannot" or "failed". Treat each issue as a hypothesis for real users to confirm. Do not give severity scores. Keep each field short.` });
  return r.data;
}

export const SECTIONS = ['task', 'tool', 'wording_other', 'page'];
// Which part of the report an issue belongs to.
//   page:          found only by the size check (generic page lint, no persona behind it)
//   tool:          a walkthrough finding whose evidence is mostly failed actions (a click that timed out, no matching control) or steps right after one.
//                  A model's suspicion of the tool is not enough on its own: a scroll, or a layout observation, is not a failed action.
//   task:          walkthrough evidence, or a wording finding about a page that at least one counted run visited
//   wording_other: wording findings about pages no counted run visited, or that no run's steps mention
// `info` is what applyEvidence found ({ runs, visited, visitedAny, unverified, failedEvidence, seenByRuns }). Without it (hand-made issues, old data) a wording finding is a task issue and the model's suspicion of the tool decides, as before.
export function sectionOf(issue, info) {
  const ev = issue.evidenceCandidates || [];
  const by = issue.foundBy || [...new Set(ev.map(c => c.source))];
  if (by.length && by.every(s => s === 'size check')) return 'page';
  // a wording finding can't be a click problem, so the tool suspicion only counts where a walkthrough is part of the evidence
  const mostlyTool = ev.length && ev.filter(c => c.maybeTool).length / ev.length > 0.5;
  if (by.includes('walkthrough') && (info ? info.failedEvidence : (issue.tool_limit_suspected || mostlyTool))) return 'tool';
  if (!info) return 'task';
  const pages = ev.filter(c => c.source === 'copy review' && c.url).map(c => urlKey(c.url));
  // nothing in any run's steps backs it: it is a finding about the page's wording, not about what the personas did.
  // Without terms (old issues.json, no model) nothing could be checked, so the pages every run visited decide instead.
  if (!info.runs.length) return info.unverified && pages.some(k => k && info.visitedAny.has(k)) ? 'task' : 'wording_other';
  if (ev.some(c => c.source === 'walkthrough' && info.runs.includes(c.run))) return 'task';
  return pages.some(k => k && info.visited.has(k)) ? 'task' : 'wording_other';
}

const TOOL_NOTE = 'Steps that failed or came right after a failed action';
const COUNT_NOTE = 'The run count may be off: an independent count found';
// The pages (urlKey) some runs visited: where they started, where they ended and every page one of their steps was on.
const seenBy = (ctx, list) => { const set = new Set(); for (const r of list) for (const x of [ctx?.startUrl, r?.finalUrl, ...(r?.steps || []).map(s => s.url)]) { const k = x && urlKey(x); if (k) set.add(k); } return set; };
// Counts, runs, personas, sizes and a cause key for one issue, worked out from the runs' own steps and not from what the model wrote.
//   The model only says which words the claim needs (evidence_terms). Every step of every run is searched for them (see stepMatches: 2 distinct terms, or one specific multi-word phrase; a single word never counts alone),
//   so a run counts when its own steps match, whether or not the model cited it, and a run it cited does not count when nothing in it does.
//   An issue whose evidence is mostly failed actions (a click that timed out, no matching control) is a tool issue: it counts the failed steps and nothing else (counts.steps = failed steps).
//   Any other issue: evidence_kind "doubt" (the claim is that a persona hesitated) counts only steps where it did; "seen" (anything else) counts only steps whose action worked.
//   A wording finding that cites no walkthrough is always counted as a doubt: a persona that quotes the text and goes on has not shown that the wording is a problem.
//   A doubt that the tool may have spoiled (a failed step, or the step right after one) is not counted, unless the issue is about the tool or nothing else is left; the overlap is stated in alternative_explanations.
//   A page check (found only by the size check) has no run counts at all: 0 runs, 0 personas, 0 steps, no evidence_runs, whatever the steps say.
//   Without terms (old issues.json, no model) the cited candidates are counted as before, with the same rule for the tool.
// `ctx` = { runs: [{ id, pid, size, steps, stop, finalUrl }], startUrl, outcome }, as made by collect(). Returns the info sectionOf() needs.
export function applyEvidence(issue, ctx) {
  const ev = issue.evidenceCandidates || [], runs = ctx?.runs || [], byId = new Map(runs.map(r => [r.id, r]));
  const terms = cleanTerms(issue.evidence_terms);
  const by = issue.foundBy || [...new Set(ev.map(c => c.source))];
  // A wording finding (no walkthrough cited) can only be shown by a persona that doubted: a persona that quotes the text while it succeeds says nothing about the wording.
  const doubt = issue.evidence_kind === 'doubt' || (by.includes('copy review') && !by.includes('walkthrough'));
  issue.evidence_terms = terms;
  const verified = terms.length > 0 && runs.length > 0;
  const sizesOfCited = [...new Set(ev.flatMap(c => c.sizes || []))];
  if (by.length > 0 && by.every(x => x === 'size check')) {
    Object.assign(issue, { evidence_runs: [], personas: [], runsWith: 0, counts: { runs: 0, personas: 0, steps: 0 }, sizes: sizesOfCited, cause_keys: {}, cause_key: null });
    return { runs: [], visited: new Set(), visitedAny: seenBy(ctx, runs), unverified: !verified, failedEvidence: false, seenByRuns: null };
  }
  const walk = ev.filter(c => c.source === 'walkthrough' && c.run);
  const idxOf = c => { const r = byId.get(c.run); return r ? r.steps.findIndex(s => s.step === c.step) : -1; };
  // 0. is the evidence a failed action? Cited walkthrough findings from a step that failed or came right after one, against everything cited (a wording finding can't be a click problem, so it only dilutes).
  const marks = walk.map(c => { const k = idxOf(c), r = byId.get(c.run); return k >= 0 ? { own: failedStep(r.steps[k]), near: toolAffected(r.steps, k, r.stop) } : { own: !!c.maybeTool && FAILED.test(c.text || ''), near: !!c.maybeTool }; });
  const failedEvidence = by.includes('walkthrough') && marks.some(m => m.own) && marks.filter(m => m.near).length / ev.length > 0.5;
  // 1. the steps that carry the claim
  // "run#step" -> { run, step, s, tool, cited }
  const hits = new Map();
  const add = (run, s, tool, cited = false) => { const k = `${run}#${s?.step ?? ''}`; const h = hits.get(k); if (h) h.tool = h.tool || tool; else hits.set(k, { run, step: s?.step ?? null, s, tool, cited }); };
  if (verified) {
    for (const r of runs) r.steps.forEach((s, idx) => { if (stepMatches(stepText(s), terms)) add(r.id, s, toolAffected(r.steps, idx, r.stop)); });
    // a cited walkthrough finding whose step cannot be looked up: its own text has to match
    for (const c of walk) if (idxOf(c) < 0 && stepMatches(candText(c), terms)) add(c.run, c.step != null ? { step: c.step } : null, !!c.maybeTool, true);
  } else {
    for (const c of walk) { const r = byId.get(c.run), idx = idxOf(c); add(c.run, idx >= 0 ? r.steps[idx] : c.step != null ? { step: c.step } : null, !!c.maybeTool || (idx >= 0 && toolAffected(r.steps, idx, r.stop)), true); }
  }
  const all = [...hits.values()];
  // 2. what is counted (pool: the steps that could count; counted: the ones that do)
  let pool, counted;
  if (!verified) {
    // old data: the cited findings; a doubt the tool may have spoiled is not counted unless nothing else is left
    pool = all; const clean = pool.filter(h => !h.tool);
    counted = !issue.tool_limit_suspected && clean.length ? clean : pool;
  } else if (failedEvidence) pool = counted = all.filter(h => failedStep(h.s));
  else if (doubt) { pool = all.filter(h => h.cited || isDoubt(h.s)); const clean = pool.filter(h => !h.tool); counted = !issue.tool_limit_suspected && clean.length ? clean : pool; }
  else pool = counted = all.filter(h => !failedStep(h.s));
  let ids = runs.length ? runs.filter(r => counted.some(h => h.run === r.id)).map(r => r.id) : [...new Set(counted.map(h => h.run))];
  const scrollClaim = /\bscroll/i.test(`${issue.title} ${issue.what}`) && runs.length > 0;
  if (scrollClaim) {
    const before = ids.length;
    ids = ids.filter(id => (byId.get(id)?.steps || []).some(s => /^scroll/.test(String(s.action || ''))));
    issue.scroll_note = before > ids.length ? `Only ${ids.length} of ${before} runs that mention this scrolled; the others only noted the content was below the fold.` : null;
  }
  const pidOf = id => byId.get(id)?.pid ?? String(id).split('__')[0];
  issue.evidence_runs = ids;
  issue.personas = [...new Set(ids.map(pidOf))];
  issue.runsWith = ids.length;
  issue.counts = { runs: ids.length, personas: issue.personas.length, steps: counted.filter(h => h.step != null && ids.includes(h.run)).length };
  issue.sizes = ids.length ? [...new Set(ids.map(id => byId.get(id)?.size ?? ev.find(c => (c.runs || []).includes(id))?.sizes?.[0]).filter(Boolean))] : sizesOfCited;
  // 3. the cause: what happened at the step where the issue occurs, per run (its first counted step); one key only when every counted run has the same one
  const keys = {};
  for (const id of ids) { const first = counted.filter(h => h.run === id && h.s?.action).sort((a, b) => a.step - b.step)[0]; keys[id] = first ? causeKey(first.s) : null; }
  const distinct = new Set(Object.values(keys));
  issue.cause_keys = keys;
  issue.cause_key = ids.length && distinct.size === 1 && !distinct.has(null) ? [...distinct][0] : null;
  // 4. say what was left out: a doubt the tool may have spoiled
  const alt = (issue.alternative_explanations || []).filter(a => !String(a).startsWith(TOOL_NOTE) && !String(a).startsWith(COUNT_NOTE));
  if (issue.scroll_note) alt.push(issue.scroll_note);
  if (counted.length < pool.length) { const spoiled = pool.filter(h => h.tool), lost = new Set(spoiled.map(h => h.run)); alt.push(`${TOOL_NOTE} (${spoiled.length} of ${pool.length} matching steps, in ${lost.size} run${lost.size === 1 ? '' : 's'}) may reflect a limit of the tool and not a doubt about the app, so they are not counted here.`); }
  if (issue.alternative_explanations || alt.length) issue.alternative_explanations = alt;
  // 5. where it was visited, for the wording findings: every run that was on one of the issue's pages (null when the issue has no page)
  const pages = [...new Set(ev.filter(c => c.source === 'copy review' && c.url).map(c => urlKey(c.url)).filter(Boolean))];
  const seenByRuns = pages.length ? runs.filter(r => { const v = seenBy(ctx, [r]); return pages.some(k => v.has(k)); }).map(r => r.id) : null;
  return { runs: ids, visited: seenBy(ctx, ids.map(id => byId.get(id))), visitedAny: seenBy(ctx, runs), unverified: !verified, failedEvidence, seenByRuns };
}

// ---- the issue the outcome shows: runs that ended on another page than the largest group ----
const clip = (t, n) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
const jaccard = (a, b) => { const x = new Set(a), y = new Set(b), both = [...x].filter(k => y.has(k)).length, any = new Set([...x, ...y]).size; return any ? both / any : 0; };
// The site name that every page title ends with ("… – Dialpad") is left off, when the end pages share it.
const titleTail = t => (String(t || '').match(/\s[–—|-]\s[^–—|]+$/) || [''])[0];
const pageNamer = groups => {
  const tails = groups.map(g => titleTail(g.final_title)), shared = tails[0] && tails.every(t => t === tails[0]) ? tails[0] : '';
  return g => {
    let t = String(g.final_title || '').trim(); if (shared && t.endsWith(shared)) t = t.slice(0, -shared.length).trim();
    if (!t) { try { t = decodeURIComponent(new URL(String(g.final_url || g.key || ''), 'https://x.invalid').pathname.split('/').filter(Boolean).pop() || '').replace(/^\d+-/, '').replace(/[-_+]+/g, ' '); } catch { t = ''; } }
    return t || 'an unnamed page';
  };
};
// outcome.json says where the runs ended and a model judged each end page. When a smaller group of runs ended on another page than the largest group, and the judge says that page gave the answer ("yes" or "partly"),
// those runs may have taken a shortcut: a summary box, or another page, instead of the page most runs ended on. When the judge says "no", the runs ended on a page without what the goal needs.
// One issue per such group, none when an issue already covers that group (evidence_runs overlap above 50%, intersection over union). Facts only come from outcome.json and the runs' steps.
export function shortcutIssues(existing, ctx) {
  const groups = (ctx?.outcome?.groups || []).filter(g => g && Array.isArray(g.runs) && g.runs.length);
  if (groups.length < 2) return [];
  const sorted = [...groups].sort((a, b) => b.runs.length - a.runs.length), main = sorted[0];
  // two groups tied for the largest: there is no single largest group to compare with
  if (sorted[1].runs.length === main.runs.length) return [];
  const name = pageNamer(groups), byId = new Map((ctx.runs || []).map(r => [r.id, r])), total = ctx.runs?.length || groups.reduce((n, g) => n + g.runs.length, 0);
  const mainKey = urlKey(main.final_url || main.key), mainName = name(main), out = [];
  for (const g of sorted.slice(1)) {
    const yes = g.met === 'yes' || g.met === 'partly', no = g.met === 'no' && (main.met === 'yes' || main.met === 'partly');
    if (!yes && !no) continue;
    const ids = [...new Set(g.runs)], n = ids.length, runWord = k => `${k} run${k === 1 ? '' : 's'}`;
    if (existing.some(i => i.section !== 'page' && jaccard(ids, i.evidence_runs || []) > 0.5)) continue;
    // a run that opened the largest group's page on its way is not a run that skipped it
    const opened = ids.filter(id => (byId.get(id)?.steps || []).some(s => mainKey && urlKey(s.url) === mainKey)).length;
    if (yes && opened === n) continue;
    const here = name(g), said = (Array.isArray(g.persona_said) && g.persona_said.length ? g.persona_said : ids.map(id => ({ text: ctx.outcome.by_run?.[id]?.persona_said }))).map(x => Array.isArray(x?.text) ? x.text.join(' ') : x?.text).filter(Boolean);
    const quote = g.quote ? `“${clip(g.quote, 160)}”${g.quote_verified === false ? ' (the code did not find this quote in the saved page text)' : ''}` : '';
    const box = /\b(box|summary|snippet|quick answer|ai answer)\b/i.test([...said, g.why, g.quote].join(' '));
    const personas = [...new Set(ids.map(id => byId.get(id)?.pid ?? String(id).split('__')[0]))];
    const reached = g.met === 'partly' ? 'partly reached the goal' : 'reached the goal';
    const widget = (([...said, g.why, g.quote].join(' ').match(/\b(quick answer|ai summary|ai answer|summary box|answer box|featured snippet|ai suggestion)\b/i) || [])[1] || '').replace(/^./, c => c.toUpperCase());
    const via = yes && widget ? ` from the ${widget}` : '';
    const title = !yes ? `${runWord(n)} ended on ${here} without the steps` : opened ? `${runWord(n)} ${reached}${via} on ${here}, ${n - opened} of them without opening ${mainName}` : `${runWord(n)} ${reached}${via} on ${here} without opening ${mainName}`;
    const stopped = said.length ? ` When it stopped, the synthetic persona said: “${clip(said[0], 200)}”${said[1] ? ` (another run: “${clip(said[1], 200)}”)` : ''}.` : '';
    out.push({
      title,
      what: yes
        ? `${n} of ${total} runs ended on “${here}”, not on “${mainName}”, where ${main.runs.length} runs ended.${stopped} A model judging that end page said the goal was ${g.met === 'yes' ? 'met' : 'partly met'}${quote ? `, quoting ${quote}` : ''}.`
        : `${n} of ${total} runs ended on “${here}”, not on “${mainName}”, where ${main.runs.length} runs ended.${stopped} A model judging that end page said the goal was not met${g.why ? `: ${clip(g.why, 240)}` : ''}${quote ? ` It quoted ${quote}.` : '.'}`,
      why: yes ? (box ? 'Real users may rely on a summary box instead of the full article, so check that the summary matches the article.' : 'Real users may also stop on this page instead of the one most synthetic personas reached, so check that it gives them what the full page does.')
        : 'A page that looks like an answer but lacks the steps may lead real users to stop too early.',
      question_for_people: box ? 'When you see this box on the results page, what do you do next?' : 'When you reach this page, what do you do next?',
      problem: 'confusion', theme: 'wayfinding',
      alternative_explanations: yes ? ['The synthetic persona may have stopped early.', 'The judge is a model and may be wrong about whether the goal was met.', 'The content of what the page shows may differ from the full page.']
        : ['The synthetic persona may have stopped early.', 'The judge is a model and may be wrong about what the page was missing.', 'The test account\'s state may change what the page shows.'],
      tool_limit_suspected: false, evidence_terms: [], evidence_kind: 'seen', foundBy: ['walkthrough', 'outcome'], derived: 'shortcut', end_page: g.final_url || g.key || null,
      evidenceCandidates: [], shotCandidate: { id: 'none' }, section: 'task',
      evidence_runs: ids, personas, runsWith: n, counts: { runs: n, personas: personas.length, steps: 0 }, sizes: [...new Set(ids.map(id => byId.get(id)?.size).filter(Boolean))], cause_keys: {}, cause_key: null,
    });
  }
  return out;
}

// ---- the issue what the runs did shows (see signals.mjs) ----
// A pattern of kind backtrack, requery, repeat or detour that 2+ runs share becomes one task issue. It says what the runs did, never how the personas felt, and states its doubts.
// None is made from dead ends alone, from failed actions (a retry right after a failed action is not a pattern), or when an existing issue already covers the same runs (evidence_runs overlap above 50%).
const SIGNAL_ISSUE_KINDS = new Set(['backtrack', 'requery', 'repeat', 'detour']);
const SIGNAL_DOUBTS = ['The synthetic persona may have been testing the page rather than looking for the goal, so this may not mean it was lost.', 'A synthetic persona is a language model and may move around a site differently from real users.'];
export function signalIssues(existing, ctx, sig = null) {
  const runs = ctx?.runs || [], byId = new Map(runs.map(r => [r.id, r])), total = runs.length;
  sig = sig || signalsFromRuns(runs);
  const out = [], pool = existing.filter(i => i.section !== 'page');
  let g = 0;
  for (const p of sig.patterns) {
    if (!SIGNAL_ISSUE_KINDS.has(p.kind) || p.runs.length < 2) continue;
    if ([...pool, ...out].some(i => jaccard(p.runs, i.evidence_runs || []) > 0.5)) continue;
    const n = p.runs.length, of = `${n} of ${total} runs`, label = p.label || p.key.slice(p.kind.length + 1), spoken = p.text.replace(/^\d+ runs/, of);
    const T = {
      backtrack: { title: `${n} runs went back from ${label}`, what: `${of} went back from ${label}, by a back action or by returning to a page they had already left. This is read from the steps, not from what the synthetic personas said.`,
        why: 'People who leave a page and come back may not have found what they expected on it, so its title and opening may not say what it holds.', q: `When you leave ${label} and come back, what were you looking for there?`,
        alt: ['The page that was left may not be needed for the task; going back may be a normal way of looking around.'] },
      requery: { title: `${n} runs ${p.text.includes('reworded their search') ? 'reworded their search' : 'retyped the same field'}`, what: `${spoken}. This is read from the steps (what was typed), not from what the synthetic personas said.`,
        why: 'If real users also have to rephrase, the first wording may not match the words the site uses.', q: 'What words would you type to find this, and what do you do if the first results are not what you wanted?',
        alt: ['The first results may have been fine and the persona may have typed again only to compare.', 'A correction of a typing slip counts the same way here.'] },
      repeat: { title: p.text.replace(/^\d+ runs/, `${n} runs`), what: `${spoken}. This is read from the steps, not from what the synthetic personas said.`,
        why: 'Doing the same thing again may mean the first try seemed to do nothing, or that the control gave no sign it had worked.', q: `After you use "${label}", how do you know it worked?`,
        alt: ['A click that did nothing may be the tool\'s control picking and not the site.', 'The persona may have repeated an action on purpose, for example to page through results.'] },
      detour: { title: `${n} runs needed ${sig.summary.detour_min_extra_steps} or more steps beyond the shortest successful path`, what: `${spoken}. This is read from the step counts, not from what the synthetic personas said.`,
        why: 'The longer paths may point to a turn that is easy to miss, or a step that seems needed and is not.', q: 'Looking at the screens where these paths differ, which way would you go first, and why?',
        alt: ['The shortest path is the fewest steps among a handful of runs, so a longer one may be ordinary spread between runs.'] },
    }[p.kind];
    const cands = p.steps.slice(0, 9).map(({ run, step }) => {
      const r = byId.get(run), s = (r?.steps || []).find((x, i) => (Number.isFinite(x.step) ? x.step : i + 1) === step); if (!s) return null;
      return { id: 'G' + (++g), source: 'walkthrough', kind: 'signal', run, step, size: r.size, sizes: [r.size], url: s.url, text: `Step ${step} on ${s.url}: ${p.text}`, shot: s.shot ? `runs/${run}/${s.shot}` : null, viewport: s.viewport, runs: [run], maybeTool: false, ...stepMark(s, s.viewport) };
    }).filter(Boolean);
    const personas = [...new Set(p.runs.map(id => byId.get(id)?.pid ?? String(id).split('__')[0]))];
    out.push({
      title: T.title, what: T.what, why: T.why, question_for_people: T.q, problem: 'confusion', theme: 'wayfinding', alternative_explanations: [...SIGNAL_DOUBTS, ...T.alt],
      tool_limit_suspected: false, evidence_terms: [], evidence_kind: 'seen', foundBy: ['walkthrough', 'signals'], derived: 'signal', signal: { kind: p.kind, key: p.key },
      evidenceCandidates: cands, shotCandidate: cands.find(c => c.shot && c.marks?.length) || cands.find(c => c.shot) || { id: 'none' }, section: 'task',
      evidence_runs: p.runs, personas, runsWith: n, counts: { runs: n, personas: personas.length, steps: p.steps.length }, sizes: [...new Set(p.runs.map(id => byId.get(id)?.size).filter(Boolean))], cause_keys: {}, cause_key: p.key,
    });
  }
  return out;
}

// Every count compared with a simpler one, made from the run steps without the term rules:
//   a tool issue: runs with any failed step. Any other issue with terms: runs with a step that says all of its longest term (for a doubt, a step where the persona doubted). The end page issue: runs whose recorded end page is that page.
//   They differ when the gap is more than 1 run or more than half of the larger count. A page check has no run counts and an issue without terms was counted from what it cited, so neither is compared.
export function countCheck(issue, ctx) {
  const runs = ctx?.runs || [], reported = issue.counts?.runs ?? 0;
  let independent, what;
  if (issue.section === 'page') return { ok: true, independent: null, note: 'A page check has no run counts, so there is nothing to compare.' };
  if (issue.derived === 'signal' && issue.signal) { independent = independentRuns(issue.signal, runs); what = 'runs where a simpler count finds the same pattern'; }
  else if (issue.derived === 'shortcut') { const key = urlKey(issue.end_page); independent = runs.filter(r => key && urlKey(r.finalUrl) === key).length; what = 'runs whose recorded end page is that page'; }
  else if (issue.section === 'tool') { independent = runs.filter(r => r.steps.some(failedStep)).length; what = 'runs with any failed step'; }
  else {
    const terms = issue.evidence_terms || [];
    if (!terms.length) return { ok: true, independent: null, note: 'No evidence terms, so the cited findings were counted and there is nothing independent to compare.' };
    const longest = [...terms].sort((a, b) => squash(b).length - squash(a).length)[0], t = squash(longest).trim(), by = issue.foundBy || [], doubt = issue.evidence_kind === 'doubt' || (by.includes('copy review') && !by.includes('walkthrough'));
    independent = runs.filter(r => r.steps.some(s => stepText(s).includes(' ' + t) && (!doubt || isDoubt(s)))).length;
    if (/\bscroll/i.test(`${issue.title} ${issue.what}`)) independent = runs.filter(r => r.steps.some(s => /^scroll/.test(String(s.action || '')))).length;
    what = `runs with a step ${doubt ? 'where the persona doubted and that ' : ''}says “${longest}”`;
  }
  const d = Math.abs(reported - independent), ok = !(d > 1 || d > Math.max(reported, independent) / 2);
  return { ok, independent, note: ok ? `${reported} reported, ${independent} ${what}.` : `${reported} reported, but an independent count found ${independent} ${what}.` };
}

const BANDS = ['Persona did not complete the task', 'Repeated across personas, runs or sizes', 'May cause confusion or hesitation', 'Cosmetic'];
export function order(issues, totalRuns, ctx) {
  // the end page issue is made from the outcome, so it is made again, from the outcome as it is now
  for (let k = issues.length - 1; k >= 0; k--) if (issues[k].derived === 'shortcut' || issues[k].derived === 'signal') issues.splice(k, 1);
  let found = ctx;
  for (const i of issues) {
    const ev = i.evidenceCandidates || [];
    i.foundBy = [...new Set(ev.map(c => c.source))];
    // runs and steps are counted from the run data that collect() left on its candidates; hand-made candidates have none and are counted as cited
    const here = ctx || ev.find(c => c.ctx)?.ctx, info = here ? applyEvidence(i, here) : null;
    found = found || here;
    if (!info) {
      i.evidence_runs = [...new Set(ev.flatMap(c => c.runs || []))];
      i.runsWith = i.evidence_runs.length;
      i.sizes = [...new Set(ev.flatMap(c => c.sizes || []))];
      i.personas = [...new Set(i.evidence_runs.map(id => String(id).split('__')[0]))];
      i.counts = { runs: i.runsWith, personas: i.personas.length, steps: ev.filter(c => c.source === 'walkthrough' && c.step != null).length };
      i.cause_key = null;
    }
    delete i.routes;
    i.section = sectionOf(i, info);
    // a wording finding in the task section: how many runs were on its page, next to the runs whose own steps show it
    if (info?.seenByRuns && i.section === 'task') i.counts.seen_by_runs = info.seenByRuns.length;
    if (here) {
      i.count_check = countCheck(i, here);
      const alt = (i.alternative_explanations || []).filter(a => !String(a).startsWith(COUNT_NOTE));
      if (!i.count_check.ok) alt.push(`${COUNT_NOTE} ${i.count_check.independent}.`);
      if (alt.length || i.alternative_explanations) i.alternative_explanations = alt;
    }
  }
  if (found?.outcome) for (const n of shortcutIssues(issues, found)) { n.count_check = countCheck(n, found); if (!n.count_check.ok) n.alternative_explanations.push(`${COUNT_NOTE} ${n.count_check.independent}.`); issues.push(n); }
  if (found?.runs?.length) for (const n of signalIssues(issues, found)) { n.count_check = countCheck(n, found); if (!n.count_check.ok) n.alternative_explanations.push(`${COUNT_NOTE} ${n.count_check.independent}.`); issues.push(n); }
  for (const i of issues) {
    if (i.section !== 'task') { i.rank = null; i.band = null; if (i.section === 'tool') i.demoted = 'Possibly caused by a limit of the tool, so it is not ranked with the task issues.'; continue; }
    if (i.theme === 'wayfinding' && i.problem === 'cosmetic') i.problem = 'confusion';   // where things are, or what an icon promises, is never merely visual
    const sizeCheck = (i.foundBy || []).includes('size check');
    const repeated = i.problem !== 'stops_task' && i.problem !== 'cosmetic' && (i.personas.length >= 2 || (sizeCheck && i.sizes.length >= 2));
    i.rank = i.problem === 'stops_task' ? 0 : repeated ? 1 : i.problem === 'confusion' ? 2 : 3;
    i.band = BANDS[i.rank];
  }
  // Sections come first; the bands only rank the task issues. The other sections are not ranked.
  return issues.sort((a, b) => SECTIONS.indexOf(a.section) - SECTIONS.indexOf(b.section)
    || (a.section === 'task' ? a.rank - b.rank || b.personas.length - a.personas.length || b.runsWith - a.runsWith || b.sizes.length - a.sizes.length : b.runsWith - a.runsWith));
}

// The merge model's output (as data, no model call) turned into ordered issues: the cited candidates attached, terms cleaned, everything recounted from the runs.
export function applyMerge(merged, candidates, ctx = candidates?.ctx) {
  const byId = Object.fromEntries((candidates || []).map(c => [c.id, c]));
  const issues = (merged?.issues || []).map(i => { const ev = (i.evidence || []).map(id => byId[id]).filter(Boolean); return { ...i, evidenceCandidates: ev, shotCandidate: byId[i.screenshot_from] || ev.find(e => e.shot) || ev[0] }; }).filter(i => i.evidenceCandidates.length);
  return order(issues, ctx?.runs?.length || 0, ctx);
}

// The "page checks" entries: the size-check-only issues, regrouped into one entry per check kind (whatever the model merged),
// with the sizes and the screens listed once. Counts come from the size grid. `sizeOrder` lists size names from narrowest to widest.
export function pageChecks(issues, grid = [], sizeOrder = []) {
  const by = new Map();
  for (const i of issues.filter(i => i.section === 'page')) for (const c of i.evidenceCandidates || []) {
    if (c.source !== 'size check') continue;
    if (!by.has(c.kind)) by.set(c.kind, { kind: c.kind, screens: new Set(), sizes: new Set(), issueTitle: i.title });
    const b = by.get(c.kind); b.screens.add(c.screen); (c.sizes || []).forEach(z => b.sizes.add(z));
  }
  const rank = z => { const k = sizeOrder.indexOf(z); return k < 0 ? 999 : k; };
  const out = [...by.values()].map(b => {
    const cells = grid.filter(c => !c.error && b.screens.has(c.screen) && b.sizes.has(c.size) && (c.flags || []).some(f => f.kind === b.kind));
    const flags = cells.flatMap(c => (c.flags || []).filter(f => f.kind === b.kind).map(f => ({ c, f, box: flagBox(f, c.viewport) })));
    const visible = flags.filter(x => x.box).sort((x, y) => x.c.viewport.w - y.c.viewport.w);
    const rep = visible[0]?.c || cells.sort((x, y) => x.viewport.w - y.viewport.w)[0] || null;
    const info = FLAG[b.kind] || {};
    return { kind: b.kind, label: info.label || b.kind, title: info.title || b.issueTitle || b.kind, why: info.why || '', question: info.q || '',
      screens: [...b.screens], sizes: [...b.sizes].sort((x, y) => rank(x) - rank(y) || String(x).localeCompare(y)), cells: cells.length, flags: flags.length, hidden: flags.filter(x => !x.box).length,
      rep: rep && { shot: 'sweep/' + rep.shot, viewport: rep.viewport, size: rep.size, screen: rep.screen, marks: flags.filter(x => x.c === rep && x.box).slice(0, 8).map(x => ({ box: x.box, label: info.label || b.kind })), offscreen: !visible.length } };
  });
  const pos = k => { const n = Object.keys(FLAG).indexOf(k); return n < 0 ? 999 : n; };
  return out.sort((x, y) => pos(x.kind) - pos(y.kind) || x.kind.localeCompare(y.kind));
}

// No model available (or `--no-model`): issues straight from the code flags, in plain words.
export function fromFlagsOnly(candidates) {
  const stuck = candidates.filter(c => c.kind === 'task-not-completed').map(c => ({ title: 'A synthetic persona did not complete the task', what: c.text, why: 'It gave up, ran out of steps or stopped early, which suggests the path may be hard to follow.', question_for_people: 'Where would you look first to start this task, and what would you do next?', problem: 'stops_task', evidenceCandidates: [c], shotCandidate: c }));
  return [...stuck, ...candidates.filter(c => c.source === 'size check').map(c => { const f = FLAG[c.kind] || { problem: 'cosmetic', title: c.kind, why: '', q: 'Does this get in real users\' way?' };
    return { title: f.title, what: `${c.text.split(': ').slice(1).join(': ') || c.text} (screen "${c.screen}", at ${c.sizes.join(', ')}).`, why: f.why, question_for_people: f.q, problem: f.problem, evidenceCandidates: [c], shotCandidate: c }; })];
}
export const FLAGS = FLAG;
export { modelFor };
