// Turns what a test run found into a short, ordered list of issues.
// collect(): candidate findings from the size check, the walkthroughs and the copy review (code only).
// review():  one model call merges duplicates and drops what the screenshots and logs don't support.
// order():   the stated rule: persona did not complete the task, then repeated across personas, runs or sizes, then confusion, then cosmetic.
import fs from 'node:fs';
import path from 'node:path';
import { ask, modelFor } from './providers.mjs';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };

// What each code flag means in plain words, and how seriously to start from.
const FLAG = {
  'dialog-taller-than-window': { problem: 'stops_task', title: 'A dialog is taller than the window, so its buttons may be out of reach', why: 'If the confirm button is below the edge and the dialog does not scroll, a synthetic persona may not be able to finish.', q: 'Can real users on a small laptop reach the dialog\'s main button without scrolling or zooming out?' },
  'control-off-screen-right': { problem: 'confusion', title: 'A control sits partly off the right edge of the window', why: 'Real users may not see it, or may not know the page scrolls sideways.', q: 'Do real users notice and reach the control at this window size?' },
  'horizontal-scroll': { problem: 'confusion', title: 'The page scrolls sideways', why: 'Sideways scrolling is easy to miss and hides content.', q: 'Do real users find the content that sits off to the right?' },
  'inner-horizontal-scroll': { problem: 'confusion', title: 'A table or area scrolls sideways inside the page', why: 'Columns, such as a price or a button, may be hidden until someone scrolls that area.', q: 'Do real users realise they can scroll this area to reach everything in it?' },
  'primary-below-fold': { problem: 'confusion', title: 'The main button starts below the visible window', why: 'On a short window the main action takes a scroll to reach.', q: 'How long does it take real users on a small laptop to find the main button?' },
  'clipped-text': { problem: 'confusion', title: 'Text is cut off with no way to read the rest', why: 'A name or label that is cut short can be misread or look like a different item.', q: 'Can real users tell these items apart when the names are cut off?' },
  'control-without-name': { problem: 'cosmetic', title: 'Some controls have no text name', why: 'Icon-only or unlabeled controls are hard to find and unusable with a screen reader.', q: 'Do real users know what these icon-only controls do?' },
  'small-touch-target': { problem: 'cosmetic', title: 'Many tap targets are small on a phone', why: 'Small, close-together targets are easy to miss with a finger.', q: 'Do real users tap the right target first time on a phone?' },
};
const NOISY = new Set(['small-touch-target', 'control-without-name', 'clipped-text']);

export function collect(runDir) {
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
    const flagged = g.cells.filter(x => x.f.box && x.f.box.y < x.c.viewport.h).sort((a, b) => a.c.viewport.w - b.c.viewport.w);
    const show = flagged[0] || g.cells[0];
    const details = [...new Set(g.cells.filter(x => x.c === g.cells[0].c || NOISY.has(g.kind)).map(x => x.f.detail))].slice(0, 3);
    const count = g.cells.filter(x => x.c.size === g.cells[0].c.size).length;
    out.push({ id: 'S' + (++n), source: 'size check', kind: g.kind, screen: g.screen, url: g.url, sizes, text: `${g.kind}${NOISY.has(g.kind) ? ` (${count} on this screen)` : ''}: ${details.join('; ')}`, shot: 'sweep/' + show.c.shot, size: show.c.size, box: show.f.box, viewport: show.c.viewport, runs: [] });
  }
  // walkthroughs
  const results = readJson(path.join(runDir, 'results.json'), []);
  let w = 0;
  for (const r of results) {
    const id = `${r.pid}__${r.size}__r${r.r}`, d = path.join(runDir, 'runs', id), steps = readJson(path.join(d, 'steps.json'), []);
    const stop = readJson(path.join(d, 'run.json'), {}).tool_stop_step ?? null;   // from this step on, the tool's own rules or the network stopped the run: a tool problem, not an app issue
    const shotOf = s => s?.shot ? `runs/${id}/${s.shot}` : null;
    const route = steps.slice(0, 2).map(x => (x.result || x.action || '').replace(/ \(.*$/, '')).join(' > ');   // how the run began: runs that begin the same way and fail the same way share one cause
    const rj = readJson(path.join(d, 'run.json'), {}); const misses = steps.filter(x => x.miss).length;
    if (['gave_up', 'false_finish', 'budget'].includes(r.outcome) && stop === null) {
      const last = steps[steps.length - 1] || {}, probe = last.probe || {};
      out.push({ id: 'W' + (++w), source: 'walkthrough', kind: 'task-not-completed', run: id, size: r.size, sizes: [r.size], route, maybeTool: misses > 0, text: `The run ${r.outcome === 'gave_up' ? (rj.gave_up_by === 'patience' ? 'stopped after repeated steps with no visible change (its patience limit)' : rj.gave_up_by === 'no-match' ? 'stopped after four descriptions in a row matched no control (possibly a limit of the tool)' : 'gave up') : r.outcome === 'budget' ? 'ran out of steps' : 'ended early believing it was done'} after ${steps.length} steps. Last wanted: ${probe.looking_for || last.intention || 'unknown'}. ${last.note || ''}${misses ? ` [${misses} step(s) in this run found no matching control, which can be a limit of the tool and not of the app]` : ''}`.trim(), shot: shotOf(last), viewport: last.viewport, runs: [id] });
    }
    for (const s of steps) {
      if (stop !== null && s.step >= stop) continue;
      const p = s.probe || {}, res = s.result || '';
      if (s.disabled || s.loading_note) continue;   // a loading screen says nothing about the app   // a greyed-out control is the app saying 'not yet', not a stumble
      if (p.confusion === 'slight' || p.confusion === 'very' || (p.confidence && p.confidence <= 2) || /nothing visible matched|no control on the screen matched|could not|no longer on the page|blocked/i.test(res))
        out.push({ id: 'T' + (++w), source: 'walkthrough', kind: 'stumble', run: id, step: s.step, size: r.size, sizes: [r.size], url: s.url, text: `Step ${s.step} on ${s.url}: looking for "${p.looking_for}"; expected "${p.expects}"; confusion ${p.confusion}, confidence ${p.confidence}/5; result: ${res || s.note || ''}. [This run ${r.outcome === 'finished' || r.outcome === 'success' ? 'went on to finish the task, so the synthetic persona did find what it was after' : r.outcome === 'gave_up' ? 'later gave up' : r.outcome}.]`, shot: shotOf(s), viewport: s.viewport, runs: [id], route, maybeTool: !!s.miss || /could not/.test(res) });
    }
  }
  // copy review
  const copy = readJson(path.join(runDir, 'copy.json'), []);
  copy.forEach((c, i) => out.push({ id: 'C' + (i + 1), source: 'copy review', kind: c.type, screen: c.screen, sizes: [c.size], size: c.size, text: `"${c.text}" (${c.type}): ${c.why}`, question: c.question_for_people, shot: c.shot, runs: [] }));
  // Keep every finding about a run that did not finish and every size-check finding; limit the small stumbles per run, not overall.
  const keep = []; const perRun = new Map();
  for (const c of out) { if (c.kind !== 'stumble') { keep.push(c); continue; } const k = (perRun.get(c.run) || 0) + 1; perRun.set(c.run, k); if (k <= 5) keep.push(c); }
  keep.cut = out.length - keep.length;
  return keep;
}

const REVIEW_SCHEMA = { type: 'object', additionalProperties: false, properties: {
  issues: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
    title: { type: 'string' }, what: { type: 'string' }, why: { type: 'string' }, question_for_people: { type: 'string' },
    problem: { enum: ['stops_task', 'confusion', 'cosmetic'] }, theme: { enum: ['wayfinding', 'wording', 'layout', 'accessibility', 'visual', 'other'] }, alternative_explanations: { type: 'array', items: { type: 'string' } }, tool_limit_suspected: { type: 'boolean' }, evidence: { type: 'array', items: { type: 'string' } }, screenshot_from: { type: 'string' } },
    required: ['title', 'what', 'why', 'question_for_people', 'problem', 'theme', 'alternative_explanations', 'tool_limit_suspected', 'evidence', 'screenshot_from'] } },
  dropped: { type: 'array', items: { type: 'object', additionalProperties: false, properties: { id: { type: 'string' }, reason: { type: 'string' } }, required: ['id', 'reason'] } } },
  required: ['issues', 'dropped'] };

export async function review(runDir, candidates, { provider, model }) {
  if (!candidates.length) return { issues: [], dropped: [] };
  const lines = candidates.map(c => `${c.id} [${c.source}${c.run ? ', run ' + c.run : ''}${c.sizes?.length ? ', ' + c.sizes.join('/') : ''}${c.maybeTool ? ', POSSIBLE TOOL LIMIT' : ''}] ${c.text}${c.shot ? ' (screenshot: ' + c.shot + ')' : ''}`).join('\n');
  const imgs = [...new Set(candidates.filter(c => c.shot).sort((a, b) => (a.source === 'size check') - (b.source === 'size check')).map(c => c.shot))].filter(p => fs.existsSync(path.join(runDir, p))).slice(0, 6);
  const r = await ask({ provider, model, cwd: runDir, schema: REVIEW_SCHEMA, images: imgs,
    system: `You tidy the findings of an automated inspection of a web app into a short issue list for a designer. The findings are hypotheses, not test results. They come from code checks, from synthetic personas (a language model role-playing a described persona) trying a task, and from a wording review. Be accurate and plain; do not invent anything.`,
    prompt: `Candidate findings (id, where it came from, text):\n${lines}\n\nAttached are some of the screenshots they refer to.\n\nDo this:\n- Merge candidates that describe the same underlying problem into one issue (list all their ids in "evidence").\n- Drop a candidate (put it in "dropped" with a short reason) if the screenshots and text do not support it, if it is a duplicate you merged, or if it is noise (for example dozens of small-target flags that do not matter, or a stumble that is only the synthetic persona scrolling). Do not drop a size-check finding about the main button being out of view, a dialog's buttons being out of reach, or content cut off, unless it is plainly harmless: designers rarely check small laptop windows.\n- For each issue write: a short title; "what" (what happens, one sentence, concrete); "why" (why it might matter to real users, one sentence, hedged, no certainty); "question_for_people" (one open question a researcher could ask real users to check it, for example \"Where would you look first to ...?\"); "problem": stops_task if the synthetic persona did not complete the task because of it, confusion if it may slow or mislead, which INCLUDES any finding about where the persona expected something to be, or a label or icon that points somewhere other than where the feature lives (a wayfinding problem), even when the run finished; cosmetic ONLY for purely visual polish (spacing, alignment, colour, typography) that does not change what a persona would understand or where it would look; "theme": wayfinding (where something is, or what an icon or label promises), wording, layout, accessibility, visual, or other; "screenshot_from": the id of the one candidate whose screenshot shows it best.\n- A run marked as having gone on to finish the task DID find what it was after. A hesitation, a scroll or a slight confusion in such a run is a sign of effort or doubt, never of "not found" or "cannot". Titles and descriptions must say what actually happened (for example "needed a scroll to reach the slider"), and an issue whose evidence comes only from runs that finished is at most "confusion", never "stops the task".
- Never write that a control or setting does not exist; write that the synthetic persona did not find it. For each issue list "alternative_explanations": other reasons this could have happened, always including any limit of the tool (it cannot always see hidden or scrollable content, cannot always drag or hover, and may have clicked the wrong control) and the test account's state. Set "tool_limit_suspected" true if evidence is mostly candidates marked POSSIBLE TOOL LIMIT, or if the synthetic persona never reached the place where the thing would be.
- "question_for_people" must be addressed to real users, open, and must not assume the finding (for example \"Where would you look first to ...?\", not \"Could you find the missing thing?\").
- In titles, "what", "why" and alternatives say "the synthetic persona", never "the person", "users" or "people". Stay hedged: write "did not find" or "hesitated", never "cannot" or "failed". Treat each issue as a hypothesis for real users to confirm. Do not give severity scores. Keep each field short.` });
  return r.data;
}

const RANK = { stops_task: 0, repeated: 1, confusion: 2, cosmetic: 3 };
export function order(issues, totalRuns) {
  for (const i of issues) {
    i.runsWith = [...new Set((i.evidenceCandidates || []).flatMap(c => c.runs || []))].length;
    i.sizes = [...new Set((i.evidenceCandidates || []).flatMap(c => c.sizes || []))];
    i.routes = [...new Set((i.evidenceCandidates || []).map(c => c.route).filter(Boolean))];
    i.personas = [...new Set((i.evidenceCandidates || []).flatMap(c => c.runs || []).map(id => String(id).split('__')[0]))];
    i.foundBy = [...new Set((i.evidenceCandidates || []).map(c => c.source))];
    if (i.problem === 'stops_task' && (i.tool_limit_suspected || (i.evidenceCandidates || []).length && (i.evidenceCandidates || []).every(c => c.maybeTool))) { i.problem = 'confusion'; i.demoted = 'Possibly caused by a limit of the tool, so not ranked as stopping the task.'; }
    if (i.theme === 'wayfinding' && i.problem === 'cosmetic') i.problem = 'confusion';   // where things are, or what an icon promises, is never merely visual
    const sizeCheck = (i.foundBy || []).includes('size check');
    const repeated = i.problem !== 'stops_task' && i.problem !== 'cosmetic' && (i.personas.length >= 2 || (sizeCheck && i.sizes.length >= 2));
    i.rank = i.problem === 'stops_task' ? 0 : repeated ? 1 : i.problem === 'confusion' ? 2 : 3;
    i.band = ['Persona did not complete the task', 'Repeated across personas, runs or sizes', 'May cause confusion or hesitation', 'Cosmetic'][i.rank];
  }
  return issues.sort((a, b) => a.rank - b.rank || b.personas.length - a.personas.length || b.runsWith - a.runsWith || b.sizes.length - a.sizes.length);
}

// No model available (or `--no-model`): issues straight from the code flags, in plain words.
export function fromFlagsOnly(candidates) {
  const stuck = candidates.filter(c => c.kind === 'task-not-completed').map(c => ({ title: 'A synthetic persona did not complete the task', what: c.text, why: 'It gave up, ran out of steps or stopped early, which suggests the path may be hard to follow.', question_for_people: 'Where would you look first to start this task, and what would you do next?', problem: 'stops_task', evidenceCandidates: [c], shotCandidate: c }));
  return [...stuck, ...candidates.filter(c => c.source === 'size check').map(c => { const f = FLAG[c.kind] || { problem: 'cosmetic', title: c.kind, why: '', q: 'Does this get in real users\' way?' };
    return { title: f.title, what: `${c.text.split(': ').slice(1).join(': ') || c.text} (screen "${c.screen}", at ${c.sizes.join(', ')}).`, why: f.why, question_for_people: f.q, problem: f.problem, evidenceCandidates: [c], shotCandidate: c }; })];
}
export const FLAGS = FLAG;
export { modelFor };
