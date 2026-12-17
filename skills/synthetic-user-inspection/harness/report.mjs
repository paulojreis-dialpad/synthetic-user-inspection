// sw report RUN_FOLDER [--no-model] [--reuse] [--provider claude|codex]
// --reuse: skip the model steps and rebuild the page from the run's existing issues.json (for fast design iteration).
// Builds report.html: what this can't tell you, where the runs ended and how they got there (paths, steps, time), task issues in priority order,
// findings that are probably the tool, wording review of other pages (folded), page checks (folded, distinct flags), how the personas fared,
// screens by size (each distinct window once), appendix (how it was produced). Pictures are shrunk and embedded once.
// "What the synthetic personas did" (after the paths) is built from the run steps by signals.mjs, which also writes signals.json.
// Pure helpers (persona sameness, paths, flags, window sizes, goal words) are in report-lib.mjs.
// Safety: when most runs ended on a sign-in page the folder was run without a signed-in session. The report then lists no issues and no verdicts, says so at the top,
// makes no model call and does not open itself. In a mixed folder the runs that stopped at a sign-in page are left out of the counts, the end pages and the issues.
// Every email address is masked (safety.mjs) in the page and in the JSON this file writes.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { findCommand, openInBrowser } from './env.mjs';
import { describeLocalAssets } from './localassets.mjs';
import { pickProvider, modelFor, ask } from './providers.mjs';
import { collect, review, order, fromFlagsOnly, pageChecks, stepMark, flagBox, cropRect, FLAGS } from './issues.mjs';
import { copyReview } from './copy-review.mjs';
import { signalsFromRuns, loadRuns } from './signals.mjs';
import { signInState, signInAdvice } from './outcome.mjs';
import { redactText, deepRedact, isCredentialField, IDP_HOST } from './safety.mjs';
import { presets, isPrivateHost, launchChromium } from './lib.mjs';
import { personaInfo, samenessNote, personaGroups, pathLabels, groupPaths, effortStats, shortestPath, fmtMs, distinctFlags, windowGroups, windowNote, goalOverlap, headingLines, joinList, rankWithoutPersonas, sortIssues, runsOf } from './report-lib.mjs';

const args = process.argv.slice(2);
const runDir = path.resolve(args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--provider') || '.');
const reuse = args.includes('--reuse');
// Which runs ended on a sign-in page (see outcome.mjs). A folder that is mostly signed out gets no model call at all.
const signIn = signInState(runDir), notSignedIn = signIn.notSignedIn;
const noModel = args.includes('--no-model') || reuse || notSignedIn;
const pi = args.indexOf('--provider');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readYaml = f => { try { return YAML.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const short = r => { r = String(r); const c = r.split(/[,;(]| - /)[0].trim(); return c.length > 45 ? c.slice(0, 45).replace(/\s+\S*$/, '') + '…' : c; };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const test = readYaml(path.join(runDir, 'inputs/test.yaml'))?.test || {};
const people = (() => { try { return fs.readdirSync(path.join(runDir, 'inputs')).filter(f => /^persona.*\.ya?ml$/.test(f)).sort().map(f => readYaml(path.join(runDir, 'inputs', f))?.persona).filter(Boolean); } catch { return []; } })();
const persona = people[0] || null;
const pinfo = personaInfo(people);
const adapter = readYaml(path.join(runDir, 'inputs/adapter.yaml'))?.adapter || null;
const checks = test.checks || ['sizes', 'copy', 'walkthrough'];
const allResults = readJson(path.join(runDir, 'results.json'), []);
const ridOf = r => `${r.pid}__${r.size}__r${r.r}`;
// Text typed into a password, code or username field is never shown, whatever an older run folder stored: the steps are masked before anything is counted from them.
const CRED = '[credential, not stored]';
const cleanRun = x => ({ ...x, steps: (x.steps || []).map(s => s?.typed != null && s.typed !== CRED && isCredentialField({ ...s.target }) ? { ...s, typed: CRED, ...(s.text != null ? { text: CRED } : {}) } : s) });
// `results` are the runs that count: not the ones that stopped at a sign-in page (or were blocked). allResults is every run, for the runs table and the tool problems.
const results = notSignedIn ? [] : allResults.filter(r => !signIn.ids.has(ridOf(r)));
const grid = readJson(path.join(runDir, 'sweep/size-grid.json'), []);
const problems = [];   // about the tool, not the app

let provider = null;
if (!noModel && (checks.includes('copy') || results.length)) { try { provider = pickProvider(pi > -1 ? args[pi + 1] : test.provider); } catch (e) { problems.push(`No model command was available (${e.message}), so wording review and issue merging were skipped.`); } }

// 1. wording review (model, no persona)
if (provider && checks.includes('copy') && grid.length && !fs.existsSync(path.join(runDir, 'copy.json'))) {
  try { await copyReview(runDir, { provider, model: modelFor(provider, test.model, 'review'), unknown: [...new Set(people.flatMap(p => p.knowledge?.unknown || []))] }); }
  catch (e) { problems.push('The wording review failed: ' + e.message); }
  try { const f = path.join(runDir, 'copy.json'); if (fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify(deepRedact(readJson(f, null)), null, 1)); } catch {}
}

// 2. candidates, then merge and prune
const candidates = notSignedIn ? Object.assign([], { ctx: { runs: [], startUrl: null, outcome: null } }) : collect(runDir, { skip: signIn.ids });
candidates.ctx.runs = candidates.ctx.runs.map(cleanRun);
if (candidates.cut) problems.push(`${candidates.cut} minor stumbles were left out before merging (at most 5 per run are kept).`);
const byId = Object.fromEntries(candidates.map(c => [c.id, c]));
let issues = [], dropped = [], usedModel = false;
const saved = reuse && !notSignedIn ? readJson(path.join(runDir, 'issues.json'), null) : null;
if (reuse && !notSignedIn && !saved?.issues) { console.error('--reuse needs an issues.json in the run folder (run sw report once without it).'); process.exit(1); }
if (saved) {
  dropped = saved.dropped || []; usedModel = true;
  issues = saved.issues.map(i => { const ev = (i.evidence || []).map(id => byId[id]).filter(Boolean); return { ...i, evidenceCandidates: ev, shotCandidate: i.noShot ? { id: 'none' } : (byId[i.screenshot_from] || ev.find(e => e.shot) || ev[0]) }; }).filter(i => i.evidenceCandidates.length);
} else if (provider && candidates.length) {
  try {
    const r = await review(runDir, candidates, { provider, model: modelFor(provider, test.model, 'review') });
    usedModel = true; dropped = r.dropped || [];
    issues = (r.issues || []).map(i => { const ev = (i.evidence || []).map(id => byId[id]).filter(Boolean); return { ...i, evidenceCandidates: ev, shotCandidate: byId[i.screenshot_from] || ev.find(e => e.shot) || ev[0] }; }).filter(i => i.evidenceCandidates.length);
  } catch (e) { problems.push('Merging the findings with a model failed (' + e.message + '); showing the raw code findings instead.'); }
}
if (!usedModel) issues = notSignedIn ? [] : fromFlagsOnly(candidates);
const totalRuns = results.length;
if (!notSignedIn) {
  // sorts into sections; only the task issues get a priority band
  const sectionBefore = new Map(issues.map(i => [i, i.section]));
  order(issues, totalRuns, candidates.ctx);
  // a section that this version of order() does not know (the wording review of other pages) is kept as it was saved
  for (const i of issues) if (sectionBefore.get(i) === 'wording_other' && i.section === 'task') { i.section = 'wording_other'; i.rank = null; i.band = null; }
  // "repeated across personas" means nothing when the personas are the same one: rank by runs and sizes instead
  if (!pinfo.distinct) rankWithoutPersonas(issues); else sortIssues(issues);
}
const nPeople = new Set(results.map(r => r.pid)).size;
// 2b. Does the chosen screenshot actually show the issue? Look at the issue's screenshots together and keep the one that does; show none if none does.
const SHOT_SCHEMA = { type: 'object', additionalProperties: false, properties: { best: { type: 'integer' }, reason: { type: 'string' } }, required: ['best', 'reason'] };
if (provider && usedModel && !saved) {
  for (const i of issues) {
    // screenshots where the thing is marked come first: the report points at that control, so the screenshot has to show it
    const cands = [i.shotCandidate, ...(i.evidenceCandidates || [])].filter(c => c?.shot && fs.existsSync(path.join(runDir, c.shot))).sort((a, b) => !!b.marks?.length - !!a.marks?.length);
    const uniq = [...new Map(cands.map(c => [c.shot, c])).values()].slice(0, 5);
    if (!uniq.length) continue;
    try {
      const r = await ask({ provider, model: modelFor(provider, test.model, 'review'), cwd: runDir, schema: SHOT_SCHEMA, images: uniq.map(c => c.shot),
        system: 'You check that a screenshot shown in a design report really illustrates the finding it sits under.',
        prompt: `Finding: "${i.title}". ${i.what}\n\nThe ${uniq.length} attached screenshots are numbered 1 to ${uniq.length} in the order given. Which ONE shows this finding best, so that a designer looking only at it would see what the text describes? Answer 0 if none of them shows it (for example a loading splash, a blank or unrelated screen, or a screen where the thing described is not visible). Do not choose a screenshot just because it is the nearest.` });
      const b = Number(r.data.best);
      if (b >= 1 && b <= uniq.length) { i.shotCandidate = uniq[b - 1]; i.screenshot_from = i.shotCandidate.id; }
      else { i.shotCandidate = { id: 'none' }; i.noShot = r.data.reason; }
    } catch (e) { problems.push(`Checking the screenshot for "${i.title}" failed (${e.message}); the first one is shown unchecked.`); }
  }
}
// which model merged the findings and reviewed the wording (kept so a rebuild with --reuse can still say it)
const meta = saved?.meta || { provider: provider || null, review_model: provider ? modelFor(provider, test.model, 'review') : null, copy_review_model: provider && checks.includes('copy') ? modelFor(provider, test.model, 'review') : null };
if (!saved && !notSignedIn) fs.writeFileSync(path.join(runDir, 'issues.json'), JSON.stringify(deepRedact({ issues: issues.map(({ evidenceCandidates, shotCandidate, ...i }) => ({ ...i, evidence: evidenceCandidates.map(c => c.id) })), dropped, meta }), null, 1));

// 3. render
const rid = r => `${r.pid}__${r.size}__r${r.r}`;
const memo = new Map();
const cached = (k, f) => { if (!memo.has(k)) memo.set(k, f()); return memo.get(k); };
const runJson = id => cached('run:' + id, () => readJson(path.join(runDir, 'runs', id, 'run.json'), {}));
const stepsOf = id => cached('steps:' + id, () => readJson(path.join(runDir, 'runs', id, 'steps.json'), []));
const sizeLabel = z => presets.presets[z]?.label || z;
const roleOf = pid => short(people.find(p => p.id === pid)?.role || pid);
// a persona's id next to its role, as text and as html
const whoText = pid => { const r = people.find(p => p.id === pid)?.role; return r ? `${pid} (${short(r)})` : String(pid); };
const whoHtml = (pid, stacked = false) => { const r = people.find(p => p.id === pid)?.role; return `<b>${esc(pid)}</b>${r ? `${stacked ? '<br>' : ' '}<span class="dim">${esc(short(r))}</span>` : ''}`; };
// a run in words; the role is added only where personas differ (identical ones are named once, at the top)
const runName = id => { const [pid, size, rn] = String(id).split('__'); return `${pinfo.distinct ? whoText(pid) : pid}, ${sizeLabel(size)}, run ${String(rn || '').replace(/^r/, '')}`; };
const trunc = (t, n) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
const pct = n => Math.round(n * 100) / 100;
const order_ = Object.keys(presets.presets);

// ---- pictures: each file is embedded once, shrunk (see shrink() below), and shown through CSS variables ----
const BIG_W = 1400, THUMB_W = 900, JPEG_QUALITY = 0.72, POOL = 4;
const images = new Map();   // file -> { v: css variable, maxW: widest use, w, h: size of the original in pixels }
const pngSize = rel => cached('png:' + rel, () => { try { const fd = fs.openSync(path.join(runDir, rel), 'r'); const b = Buffer.alloc(24); fs.readSync(fd, b, 0, 24, 0); fs.closeSync(fd); return b.toString('latin1', 1, 4) === 'PNG' ? { w: b.readUInt32BE(16), h: b.readUInt32BE(20) } : null; } catch { return null; } });
const useImage = (rel, maxW) => { if (!rel) return null; const d = pngSize(rel); if (!d) return null; let e = images.get(rel); if (!e) images.set(rel, e = { v: '--i' + images.size, maxW: 0, ...d }); e.maxW = Math.max(e.maxW, maxW); return e; };
const cellViewport = rel => grid.find(g => 'sweep/' + g.shot === rel)?.viewport;

// The marks of one picture, drawn over a part of it (`rect`, in CSS px of the window). A mark is { box, label }; its box is in CSS px.
// Only the first mark carries a label tag, unless there are several different ones: then each gets a number (and a legend lists them).
function hls(marks, rect, { tags = true, numbered = false, cls = '' } = {}) {
  return marks.map((m, k) => {
    const b = m.box, x0 = Math.max(b.x, rect.x), y0 = Math.max(b.y, rect.y), x1 = Math.min(b.x + b.w, rect.x + rect.w), y1 = Math.min(b.y + b.h, rect.y + rect.h);
    if (x1 <= x0 || y1 <= y0) return '';
    const l = (x0 - rect.x) / rect.w * 100, t = (y0 - rect.y) / rect.h * 100, w = (x1 - x0) / rect.w * 100, h = (y1 - y0) / rect.h * 100;
    const below = t < 14 && t + h < 80, right = l + w / 2 > 55;
    const roomL = 100 - l, roomR = l + w, anchorRight = roomR > roomL, avail = Math.max(18, Math.floor(anchorRight ? roomR : roomL));
    const tag = tags && (numbered || k === 0) ? `<span class="hl-tag ${below ? 'b' : 'a'} ${anchorRight ? 'r' : 'l'}${numbered ? ' n' : ''}"${numbered ? '' : ` style="--avail:${avail}"`}>${numbered ? k + 1 : esc(m.label)}</span>` : '';
    return `<span class="hl${k && !numbered ? ' sec' : ''}${cls ? ' ' + cls : ''}" data-box="${b.x},${b.y},${b.w},${b.h}"${cls && m.label ? ` title="${esc(m.label)}"` : ''} style="left:${pct(l)}%;top:${pct(t)}%;width:${pct(w)}%;height:${pct(h)}%">${tag}</span>`;
  }).join('');
}

let viewN = 0;
// A picture of a screenshot (the whole screen, or a crop around the first mark) with its marks drawn on it, plus the full-screen version for the lightbox.
//   rel, vp: the file and the window size (CSS px) it was taken at. marks: [{ box, label }]. title: what a screen reader and the lightbox say.
//   rect: a fixed part to show. whole: show the whole screen. src: 'big' (evidence, up to 1400 px) or 'thumb' (up to 900 px). textLink: a "See the whole screen" link is shown too.
//   hlCls: style of the marks ('flag' for the size-check overview). legend: extra html in the lightbox.
function view({ rel, vp, marks = [], title, rect = null, whole = false, src = 'thumb', tags = true, bigTags = true, cls = '', hlCls = '', textLink = false, legend = '' }) {
  const e = useImage(rel, src === 'big' ? BIG_W : THUMB_W); if (!e) return null;
  const fw = vp?.w || e.w, frame = { w: fw, h: e.h * fw / e.w };
  const ms = marks.filter(m => m?.box).slice(0, 12);
  const same = ms.length > 1 && ms.every(m => m.label === ms[0].label), numbered = ms.length > 1 && !same && !hlCls;
  const shown = ms.map((m, k) => k === 0 && same && !hlCls ? { ...m, label: `${m.label} (+${ms.length - 1} more)` } : m);
  const crop = whole ? null : rect || (ms[0] ? cropRect(ms[0].box, frame) : null);
  const area = crop || { x: 0, y: 0, w: frame.w, h: frame.h }, whole_ = { x: 0, y: 0, w: frame.w, h: frame.h };
  const bg = crop ? `background-size:${pct(frame.w / crop.w * 100)}% auto;background-position:${frame.w > crop.w ? pct(crop.x / (frame.w - crop.w) * 100) : 0}% ${frame.h > crop.h ? pct(crop.y / (frame.h - crop.h) * 100) : 0}%` : 'background-size:100% 100%';
  const id = ++viewN, v = e.v, wv = v.replace('--i', '--w'), fr = `${pct(frame.w)},${pct(frame.h)}`;
  const inArea = m => m.box.x < area.x + area.w && m.box.x + m.box.w > area.x && m.box.y < area.y + area.h && m.box.y + m.box.h > area.y;
  const leg = numbered ? `<ol class="legend">${ms.map((m, k) => `<li><span class="hl-tag n">${k + 1}</span> ${esc(m.label)}${inArea(m) ? '' : ' <span class="dim">(outside this crop; see the whole screen)</span>'}</li>`).join('')}</ol>` : '';
  const thumb = `<a class="open" id="v${id}" href="#lb-${id}" aria-label="Enlarge: ${esc(title)}"${textLink ? ' tabindex="-1"' : ''} style="--ar:${(area.w / area.h).toFixed(4)}"><div class="shot ${cls}" role="img" aria-label="${esc(title)}" data-frame="${fr}"${crop ? ` data-crop="${crop.x},${crop.y},${crop.w},${crop.h}"` : ''} style="background-image:var(${v});${bg}">${hls(shown, area, { tags, numbered, cls: hlCls })}</div></a>`;
  const big = `<div class="lb" id="lb-${id}" role="dialog" aria-modal="true" aria-label="${esc(title)}"><a class="lb-bg" href="#v${id}" tabindex="-1" aria-hidden="true"></a><div class="lb-in"><a class="close" href="#v${id}">Close</a><p class="cap">${esc(title)}</p><div class="shot big" role="img" aria-label="${esc(title)}" data-frame="${fr}" style="--ar:${(frame.w / frame.h).toFixed(4)};--mw:var(${wv});background-image:var(${v});background-size:100% 100%">${hls(shown, whole_, { tags: bigTags, numbered, cls: hlCls })}</div>${leg}${legend}</div></div>`;
  return { id, thumb, big, legend: leg, crop, link: `<a class="open-text" href="#lb-${id}">See the whole screen</a>`, marks: ms.length };
}

// ---- evidence: what each issue is about, shown on the screenshot ----
const provenance = c => c.source === 'walkthrough' ? `Step ${c.step ?? '?'} of a run by ${esc(whoText(String(c.run || '').split('__')[0]))}, ${esc(sizeLabel(c.size))} <span class="dim">(the screen before the action)</span>` : `Screen “${esc(c.screen)}” at ${esc(sizeLabel(c.size))}${c.viewport ? ` <span class="dim">(${c.viewport.w}x${c.viewport.h})</span>` : ''}`;
const sameBox = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
function pickEvidence(i) {
  if (i.noShot) return null;
  const cands = [i.shotCandidate, ...(i.evidenceCandidates || [])].filter(c => c?.shot && fs.existsSync(path.join(runDir, c.shot)));
  const pick = cands.find(c => c.marks?.length && c === i.shotCandidate) || cands.find(c => c.marks?.length) || cands[0];
  if (!pick) return null;
  const marks = []; for (const m of [...(pick.marks || []), ...cands.filter(c => c.shot === pick.shot).flatMap(c => c.marks || [])]) if (!marks.some(x => sameBox(x.box, m.box))) marks.push(m);
  return { pick, marks: marks.slice(0, 8), offscreen: !marks.length && cands.some(c => c.shot === pick.shot && c.offscreen) };
}
function evidenceHtml(i, label, { cls = '' } = {}) {
  const ev = pickEvidence(i); if (!ev) return '';
  const { pick, marks } = ev, vp = pick.viewport || cellViewport(pick.shot);
  const v = view({ rel: pick.shot, vp, marks, title: `${label}: ${i.title}${marks[0] ? `. Highlighted: ${marks[0].label}` : ''}`, src: 'big', textLink: true, cls });
  if (!v) return '';
  const quote = pick.source === 'copy review' && !marks.length ? String(pick.text || '').match(/^"(.*?)" \(/)?.[1] : '';
  const note = marks.length ? '' : ev.offscreen ? '<p class="nopt">Not visible in this screenshot: what was flagged sits outside the window.</p>' : `<p class="nopt">No single control to point at.${quote ? ` Quoted text: “${esc(trunc(quote, 90))}”.` : ''}</p>`;
  return `<figure class="ev">${v.thumb}<figcaption>${provenance(pick)}${v.legend}${note}<span class="more">${v.link}</span></figcaption></figure>${v.big}`;
}

// What a step did, in a few words.
function describeResult(s) {
  const res = String(s.result || ''), past = { click: 'clicked', type: 'typed', select: 'chose', hover: 'hovered', drag: 'dragged' }[s.action];
  if (s.action === 'done') return 'said it was done';
  if (s.action === 'give_up') return 'gave up';
  if (/timeout|timed out/i.test(res)) return 'timed out';
  if (/^could not/i.test(res)) return 'did not work';
  if (/no control on the screen matched|nothing visible matched/i.test(res)) return 'no matching control';
  if (/greyed out/i.test(res)) return 'control was greyed out';
  if (past && /^(click|type|select|hover|drag) on /.test(res)) return `${past}${s.changed === true ? ', page changed' : s.changed === false ? ', page did not change' : ''}`;
  return trunc(res || s.note || 'no result recorded', 70);
}
// Up to 3 consecutive steps of one run, the ones that hold most of the issue's evidence, each with its screenshot cropped around what was acted on.
function stripHtml(i, label) {
  const ev = (i.evidenceCandidates || []).filter(c => c.source === 'walkthrough' && c.run && c.step != null);
  if (!ev.length) return '';
  const byRun = new Map(); for (const c of ev) byRun.set(c.run, [...(byRun.get(c.run) || []), c.step]);
  const [runId, evSteps] = [...byRun.entries()].sort((a, b) => b[1].length - a[1].length)[0];
  const steps = stepsOf(runId).filter(s => s.shot && pngSize(`runs/${runId}/${s.shot}`));
  if (steps.length < 2) return '';
  let start = 0, best = -1;
  for (let k = 0; k <= Math.max(0, steps.length - 3); k++) { const n = steps.slice(k, k + 3).filter(s => evSteps.includes(s.step)).length; if (n > best) { best = n; start = k; } }
  const win = steps.slice(start, start + 3), [pid, size, rn] = runId.split('__');
  const items = win.map(s => {
    const rel = `runs/${runId}/${s.shot}`, vp = s.viewport || runJson(runId).window, m = stepMark(s, vp);
    const cap = `Step ${s.step}: ${trunc(s.intention || s.action, 90)} → ${describeResult(s)}`;
    const v = view({ rel, vp, marks: m.marks, title: `${label}, ${cap}`, src: 'thumb', tags: false, cls: 'step' });
    if (!v) return '';
    return `<li class="${evSteps.includes(s.step) ? 'hit' : ''}">${v.thumb}<p class="scap">${esc(cap)}${m.marks.length ? '' : m.offscreen ? ' <span class="dim">(the control was outside the window)</span>' : ''}</p>${v.big}</li>`;
  }).join('');
  return items ? `<div class="strip"><p class="strip-h"><b>One run, step by step.</b> ${esc(whoText(pid))}, ${esc(sizeLabel(size))}, run ${esc(String(rn).replace(/^r/, ''))}: steps ${win[0].step} to ${win[win.length - 1].step}. Each picture is the screen before that step, around what the synthetic persona acted on.</p><ol>${items}</ol></div>` : '';
}

// Where an issue's evidence ran: the verified run ids (evidence_runs) when the code gave them, else the runs behind the evidence.
const runIdsOf = i => [...new Set(i.evidence_runs || (i.evidenceCandidates || []).flatMap(c => c.runs || []))];
const causeNote = i => {
  const n = runsOf(i), keys = (i.evidenceCandidates || []).filter(c => (c.runs || []).length).map(c => c.cause_key ?? c.causeKey).filter(k => k != null);
  if (!i.cause_key || n < 2 || keys.some(k => k !== i.cause_key)) return '';
  return `the same cause in each of these runs (${esc(i.cause_key)}), so it counts once as a cause, not ${n} times`;
};
const runsList = ids => ids.length ? `<details class="alt runs"><summary>Which runs (${ids.length})</summary><ul>${ids.map(id => `<li><a href="#run-${esc(id)}">${esc(runName(id))}</a></li>`).join('')}</ul></details>` : '';
const countsLine = i => {
  const ids = runIdsOf(i), n = runsOf(i) || ids.length, nSteps = i.counts?.steps, pids = i.personas || [], nPers = i.counts?.personas ?? pids.length;
  return [n && totalRuns ? `${n} of ${totalRuns} runs` : '', Number.isFinite(nSteps) && nSteps > 0 ? `${nSteps} step${nSteps === 1 ? '' : 's'}` : '',
    pinfo.distinct && nPeople > 1 && nPers ? `${nPers} of ${nPeople} synthetic personas: ${pids.map(x => whoHtml(x)).join(', ')}` : '',
    (i.sizes || []).length ? i.sizes.map(z => esc(sizeLabel(z))).join(', ') : '', causeNote(i)].filter(Boolean).join(' &middot; ');
};
const KIND = { task: ['Issue', ''], tool: ['Possible tool problem', 'T'], wording: ['Wording finding', 'W'] };
const issueCard = (i, n, kind) => {
  const label = `${KIND[kind][0]} ${n + 1}`, anchor = `${kind === 'task' ? 'issue' : kind}-${n}`;
  const ev = evidenceHtml(i, label), strip = stripHtml(i, label);
  const tag = kind === 'task' ? `<span class="tag t${i.rank}">${esc(i.band)}</span>` : kind === 'tool' ? '<span class="tag">Probably the tool, not the site</span>' : '<span class="tag">Wording review, not tied to the task</span>';
  return `<article class="issue ${kind === 'task' ? 'r' + i.rank : 'tool'}" id="${anchor}"><div class="num" aria-hidden="true">${KIND[kind][1]}${n + 1}</div><div class="body${ev ? '' : ' noev'}"><div class="txt">
  <p class="meta">${tag} ${i.foundBy.map(f => `<span class="tag">${esc(f)}</span>`).join(' ')}${kind === 'task' && i.theme && i.theme !== 'other' ? ` <span class="tag">${esc(i.theme)}</span>` : ''}</p>
  <h3>${esc(i.title)}</h3>
  <p class="counts dim">${countsLine(i)}</p>${runsList(runIdsOf(i))}
  <p class="what">${esc(i.what)}</p>
  ${i.noShot ? `<p class="dim">No saved screenshot clearly shows this (${esc(i.noShot)}).</p>` : ''}
  <div class="notes"><p><b>Why it might matter.</b> ${esc(i.why)}</p>
  ${(i.alternative_explanations || []).length ? `<details class="alt"${kind === 'tool' ? ' open' : ''}><summary>Other explanations (${i.alternative_explanations.length})</summary><ul>${i.alternative_explanations.map(a => `<li>${esc(a)}</li>`).join('')}</ul></details>` : ''}${i.demoted ? `<p class="dim">${esc(i.demoted)}</p>` : ''}</div>
  <p class="check"><b>Check with real users.</b> ${esc(i.question_for_people)}</p></div>${ev}${strip}</div></article>`;
};

// ---- the sections ----
const taskIssues = issues.filter(i => i.section === 'task'), toolIssues = issues.filter(i => i.section === 'tool'), wordingIssues = issues.filter(i => i.section === 'wording_other');
// Window sizes: names that captured the same window are one window, and a window that is not the preset is a limit of the tool.
const wgroups = windowGroups(grid, presets.presets, order_);
const windowNotes = wgroups.map(g => windowNote(g, presets.presets, sizeLabel)).filter(Boolean);
// A list of sizes with the ones that share a window named together, each window once.
const sizesText = sizes => { const seen = new Set(), out = [];
  for (const z of sizes) { const g = wgroups.find(w => w.sizes.includes(z)); if (!g) { out.push(esc(sizeLabel(z))); continue; } if (seen.has(g)) continue; seen.add(g);
    const here = g.sizes.filter(x => sizes.includes(x)); out.push(here.length > 1 ? `${esc(joinList(here.map(sizeLabel)))} <span class="dim">(the same ${g.w}x${g.h} window)</span>` : esc(sizeLabel(here[0]))); }
  return out.join('; '); };
const pageEntries = pageChecks(issues, grid, order_);
const flagsAll = distinctFlags(grid);
const taskHtml = taskIssues.map((i, n) => issueCard(i, n, 'task')).join('');
const toolHtml = toolIssues.map((i, n) => issueCard(i, n, 'tool')).join('');
const wordingHtml = wordingIssues.map((i, n) => issueCard(i, n, 'wording')).join('');
const shownKinds = new Set(pageEntries.map(k => k.kind));
const pageDistinct = [...shownKinds].reduce((a, k) => a + (flagsAll.byKind[k] || []).length, 0), pageScreens = new Set([...shownKinds].flatMap(k => (flagsAll.byKind[k] || []).flatMap(e => e.screens))).size;
const checksHtml = pageEntries.map((k, n) => {
  const v = k.rep && view({ rel: k.rep.shot, vp: k.rep.viewport, marks: k.rep.marks, title: `Page check ${n + 1}: ${k.title}${k.rep.marks[0] ? `. Highlighted: ${k.rep.marks[0].label}` : ''}`, src: 'big', textLink: true });
  const note = !v ? '' : k.rep.marks.length ? '' : '<p class="nopt">Not visible in this screenshot: the flagged controls sit outside the window.</p>';
  const ev = v ? `<figure class="ev">${v.thumb}<figcaption>Screen “${esc(k.rep.screen)}” at ${esc(sizeLabel(k.rep.size))}${note}<span class="more">${v.link}</span></figcaption></figure>${v.big}` : '';
  const ents = flagsAll.byKind[k.kind] || [], screensN = new Set(ents.flatMap(e => e.screens)).size, hid = ents.filter(e => e.hidden === e.cells).length;
  const li = e => `<li>${esc(e.label)} <span class="dim">(${e.screens.length} screen${e.screens.length === 1 ? '' : 's'})</span></li>`;
  const flagList = ents.length ? `<ul class="flags">${ents.slice(0, 6).map(li).join('')}</ul>${ents.length > 6 ? `<details class="alt"><summary>${ents.length - 6} more distinct flags</summary><ul>${ents.slice(6).map(li).join('')}</ul></details>` : ''}` : '';
  return `<article class="issue pc" id="check-${n}"><div class="num" aria-hidden="true">P${n + 1}</div><div class="body${ev ? '' : ' noev'}"><div class="txt"><p class="meta"><span class="tag">${esc(k.label)}</span> <span class="tag">size check</span></p><h3>${esc(k.title)}</h3>
  <p class="counts dim">${ents.length} distinct flag${ents.length === 1 ? '' : 's'} on ${screensN} screen${screensN === 1 ? '' : 's'}, at: ${sizesText(k.sizes)}${hid ? (hid === ents.length ? '. All of them sit outside the window, so none can be drawn' : `. ${hid} of them sit outside the window and are not drawn`) : ''}.</p>${flagList}
  ${k.why ? `<p class="notes"><b>Why it might matter.</b> ${esc(k.why)}</p>` : ''}${k.question ? `<p class="check"><b>Check with real users.</b> ${esc(k.question)}</p>` : ''}</div>${ev}</div></article>`;
}).join('');

// Where the runs ended: from outcome.json (a model judged each distinct end page) or, without it, from what each run recorded.
const outcomeFile = (o => !o || notSignedIn ? null : !signIn.ids.size || !Array.isArray(o.groups) ? o : { ...o, groups: o.groups.map(g => { const runs = (g.runs || []).filter(x => !signIn.ids.has(x)); return { ...g, runs, count: runs.length }; }).filter(g => g.runs.length) })(readJson(path.join(runDir, 'outcome.json'), null));
const judged = !!outcomeFile?.groups?.length;
const goal = outcomeFile?.goal || readYaml(path.join(runDir, 'inputs/task.yaml'))?.task?.goal || '';
const noEnd = ['error', 'blocked_by_check'];
const completed = results.filter(r => !noEnd.includes(r.outcome));
const titleFromUrl = u => { try { const x = new URL(u); const last = decodeURIComponent(x.pathname.split('/').filter(Boolean).pop() || x.hostname); return last.replace(/^\d+-/, '').replace(/[-_+]+/g, ' ').replace(/^./, c => c.toUpperCase()); } catch { return String(u || ''); } };
const pathOf = u => { try { const x = new URL(u); return trunc(decodeURIComponent(x.pathname + x.search), 80); } catch { return trunc(u, 80); } };
const keyOf = u => { try { const x = new URL(u); return x.origin + x.pathname; } catch { return String(u); } };
const finalShotOf = id => { const j = runJson(id), rel = `runs/${id}/${j.final_shot || 'steps/final.png'}`; return pngSize(rel) ? rel : null; };
// What the persona said when it declared itself done: outcome.json's persona_said (group, then run level), else the last step of the run.
const saidFromSteps = id => { const st = stepsOf(id), last = [...st].reverse().find(x => x.action === 'done' || x.action === 'give_up'); const t = last && (last.intention || last.note); return t ? { run: id, text: String(t) } : null; };
const saidOf = (g, ids) => {
  if (Array.isArray(g?.persona_said) && g.persona_said.length) return g.persona_said.filter(x => x?.text);
  const byRun = ids.map(id => { const t = outcomeFile?.by_run?.[id]?.persona_said; return t ? { run: id, text: Array.isArray(t) ? t.join(' ') : String(t) } : null; }).filter(Boolean);
  return byRun.length ? byRun : ids.map(saidFromSteps).filter(Boolean);
};
const groups = (judged ? outcomeFile.groups.map(g => ({ url: g.final_url, title: g.final_title, runs: g.runs || [], count: g.count ?? (g.runs || []).length, met: g.met || 'unknown', why: g.why, shot: g.shot, quote: g.quote || '', agrees: g.agrees || null, said: saidOf(g, g.runs || []) })) : (() => {
  const by = new Map();
  for (const r of completed) { const u = r.final_url || runJson(rid(r)).final_url; if (!u) continue; const k = keyOf(u); if (!by.has(k)) by.set(k, { url: u, title: null, runs: [] }); by.get(k).runs.push(rid(r)); }
  return [...by.values()].map(g => ({ ...g, title: g.runs.map(id => runJson(id).final_title).find(Boolean) || null, count: g.runs.length, met: 'not judged', shot: g.runs.map(finalShotOf).find(Boolean) || null, quote: '', agrees: null, said: saidOf(null, g.runs) }));
})()).sort((a, b) => b.count - a.count);
// Do the persona and the judge agree? outcome.json says; for an older file, a persona that claimed done against a "no" is a disagreement.
const runDone = id => { const r = results.find(x => rid(x) === id); return r ? ['finished', 'success'].includes(r.outcome) : false; };
for (const g of groups) if (!g.agrees && g.met !== 'not judged') {
  const done = g.runs.filter(runDone).length;
  g.agrees = !done ? 'unknown' : g.met === 'yes' && done === g.runs.length ? 'yes' : g.met === 'no' ? 'no' : 'unknown'; g.agreesComputed = true;
}
const MET = { yes: 'Yes', partly: 'Partly', no: 'No', unknown: 'Unknown', 'not judged': 'Not judged' };
const doneLab = { finished: 'claimed done', success: 'claimed done', gave_up: 'gave up', budget: 'ran out of steps', false_finish: 'stopped early' };
const gTitle = g => g.title || titleFromUrl(g.url);
const outcomeSentence = (() => {
  const n = groups.reduce((a, g) => a + g.count, 0), top = groups.slice(0, 3), rest = groups.slice(3);
  const parts = top.map((g, k) => `${g.count} ${k ? 'on' : 'ended on'} “${esc(trunc(gTitle(g), 70))}”`);
  if (rest.length) parts.push(`${rest.reduce((a, g) => a + g.count, 0)} on ${rest.length} other page${rest.length > 1 ? 's' : ''}`);
  const lost = results.length - completed.length;
  return `${completed.length} run${completed.length === 1 ? '' : 's'} completed${groups.length ? `; ${parts.join(', ')}` : ''}.${lost ? ` ${lost} more run${lost === 1 ? '' : 's'} ended with a tool error or a human check and ${lost === 1 ? 'has' : 'have'} no end page.` : ''}${n && n < completed.length ? ` ${completed.length - n} completed without a recorded end page.` : ''}`;
})();
// The persona's own words next to the judge's. Equal statements are listed once with the runs that made them.
const saidHtml = (said, { max = 2 } = {}) => {
  if (!said.length) return '';
  const by = new Map(); for (const x of said) { const t = trunc(x.text, 240); if (!by.has(t)) by.set(t, []); by.get(t).push(x.run); }
  const item = ([t, ids]) => `<li>“${esc(t)}” <span class="dim">${ids.length === 1 ? esc(runName(ids[0])) : `${ids.length} runs, for example ${esc(runName(ids[0]))}`}</span></li>`;
  const all = [...by.entries()];
  return `<div class="said"><p class="lab">What the persona said when it stopped</p><ul>${all.slice(0, max).map(item).join('')}</ul>${all.length > max ? `<details class="alt"><summary>${all.length - max} more statement${all.length - max === 1 ? '' : 's'}</summary><ul>${all.slice(max).map(item).join('')}</ul></details>` : ''}</div>`;
};
const verdictHtml = g => {
  if (g.met === 'not judged') return `<span class="verdict v-none">Not judged</span>${saidHtml(g.said)}`;
  const judgeSays = `${g.why ? `<p class="why">${esc(g.why)}</p>` : ''}${g.quote ? `<p class="why quote">On the page: “${esc(trunc(g.quote, 300))}”</p>` : ''}`;
  if (g.agrees === 'no') return `<div class="disagree"><p><span class="verdict v-disagree">The persona and the judge disagree</span></p>${saidHtml(g.said)}<div class="lab">The judge (a model, not verified) said ${esc((MET[g.met] || 'unknown').toLowerCase())}</div>${judgeSays}${g.agreesComputed ? '<p class="dim">Worked out here from “claimed done” against the verdict; outcome.json has no comparison for this folder.</p>' : ''}</div>`;
  return `<span class="verdict v-${esc(g.met)}">${esc(MET[g.met] || 'Unknown')}</span> <span class="dim">judged by a model, not verified</span>${g.agrees === 'unknown' && !g.agreesComputed ? ' <span class="dim">(the persona’s statement could not be compared with it)</span>' : ''}${judgeSays}${saidHtml(g.said)}`;
};
const outcomeRows = groups.map(g => {
  const ids = g.runs.length ? g.runs : [], rs = ids.map(id => results.find(r => rid(r) === id)).filter(Boolean), by = {}; for (const r of rs) by[doneLab[r.outcome] || r.outcome] = (by[doneLab[r.outcome] || r.outcome] || 0) + 1;
  const shotRel = g.shot && pngSize(g.shot) ? g.shot : null, runOf = shotRel ? shotRel.split('/')[1] : null, rw = runOf ? runJson(runOf).window : null;
  const frameW = rw?.w || (shotRel ? pngSize(shotRel).w / (runJson(runOf).dpr || 2) : 0);
  const v = shotRel && view({ rel: shotRel, vp: rw || { w: frameW, h: pngSize(shotRel).h / pngSize(shotRel).w * frameW }, title: `Final screen of a run that ended on “${gTitle(g)}”`, rect: { x: 0, y: 0, w: frameW, h: Math.min(pngSize(shotRel).h / pngSize(shotRel).w * frameW, Math.max(200, frameW * 0.62)) }, src: 'thumb', textLink: true, cls: 'final' });
  return `<tr${g.agrees === 'no' ? ' class="differ"' : ''}><td data-label="End page"><b>${esc(gTitle(g))}</b><br><span class="dim path">${esc(pathOf(g.url))}</span>${g.runs.length && g.runs.length <= 12 ? `<details class="alt"><summary>Which runs</summary><ul>${g.runs.map(x => `<li><a href="#run-${esc(x)}">${esc(runName(x))}</a></li>`).join('')}</ul></details>` : ''}</td>
    <td data-label="Runs"><b>${g.count}</b>${Object.keys(by).length ? `<br><span class="dim">${Object.entries(by).map(([k, n]) => `${n} ${esc(k)}`).join(', ')}</span>` : ''}</td>
    <td data-label="Goal met?">${verdictHtml(g)}</td>
    <td data-label="Final screen">${v ? `${v.thumb}<span class="more">${v.link}</span>${v.big}` : '<span class="dim">No final screenshot was saved for this run folder.</span>'}</td></tr>`;
});

// ---- how the runs got there: paths, steps and time, from steps.json and run.json ----
const metOfRun = new Map(); for (const g of groups) for (const id of g.runs) metOfRun.set(id, g);
const runInfo = completed.map(r => { const id = rid(r), st = stepsOf(id), rj = runJson(id);
  const msSum = st.length && st.every(x => Number.isFinite(x.ms)) ? st.reduce((a, x) => a + x.ms, 0) : null;
  return { id, pid: r.pid, size: r.size, r: r.r, steps: st.length || r.steps || null, labels: pathLabels(st, rj.final_url || r.final_url), ms: Number.isFinite(rj.duration_ms) ? rj.duration_ms : msSum, outcome: r.outcome }; }).filter(x => x.steps && x.labels.length);
const pathsHtml = (() => {
  if (!runInfo.length) return '';
  const gp = groupPaths(runInfo), seq = labels => `<span class="seq">${labels.map(esc).join(' &gt; ')}</span>`, plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const li = g => `<li><b>${plural(g.count, 'run')}:</b> ${seq(g.labels)} <span class="dim">(${plural(g.labels.length - 1, 'step')})</span></li>`;
  const ok = runInfo.filter(x => { const g = metOfRun.get(x.id); return judged ? g?.met === 'yes' && g.agrees !== 'no' : ['finished', 'success'].includes(x.outcome); }), sp = shortestPath(ok);
  const quicker = Math.min(...runInfo.filter(x => metOfRun.get(x.id)?.agrees === 'no').map(x => x.steps));
  const shortest = (sp ? `The shortest path seen: <b>${plural(sp.steps, 'step')}</b> (${seq(sp.labels)}), by ${plural(sp.runs.length, 'run')} that ${judged ? 'a model judged to meet the goal' : 'claimed done (not judged)'}.` : judged ? 'No run was judged to meet the goal, so there is no shortest successful path to show.' : 'No run claimed done, so there is no shortest path to show.') + (Number.isFinite(quicker) && (!sp || quicker < sp.steps) ? ` Runs where the persona and the judge disagree stopped after as few as ${plural(quicker, 'step')}; they are not counted here.` : '');
  const triple = (sp, f = x => x) => !sp ? '' : `<span class="nw">${sp.min === sp.max ? f(sp.min) : `${f(sp.min)} / ${f(sp.median)} / ${f(sp.max)}`}</span>`;
  const cell = rs => { const e = effortStats(rs); return e.n ? `${plural(e.n, 'run')}<br>steps ${triple(e.steps)}${e.ms ? `<br>time ${triple(e.ms, fmtMs)}` : ''}` : '<span class="dim">no run</span>'; };
  const pids = [...new Set(runInfo.map(x => x.pid))], sz = [...new Set(runInfo.map(x => x.size))].sort((a, b) => order_.indexOf(a) - order_.indexOf(b));
  const hasMs = runInfo.some(x => x.ms != null);
  const effort = `<div class="scroll"><table class="effort"><thead><tr><th scope="col">Persona</th>${sz.map(z => `<th scope="col">${esc(sizeLabel(z))}</th>`).join('')}<th scope="col">All sizes</th></tr></thead><tbody>${pids.map(pid => `<tr><th scope="row">${whoHtml(pid, true)}</th>${sz.map(z => `<td data-label="${esc(sizeLabel(z))}">${cell(runInfo.filter(x => x.pid === pid && x.size === z))}</td>`).join('')}<td data-label="All sizes">${cell(runInfo.filter(x => x.pid === pid))}</td></tr>`).join('')}${pids.length > 1 ? `<tr><th scope="row">All personas</th>${sz.map(z => `<td data-label="${esc(sizeLabel(z))}">${cell(runInfo.filter(x => x.size === z))}</td>`).join('')}<td data-label="All sizes">${cell(runInfo)}</td></tr>` : ''}</tbody></table></div>`;
  const rows = runInfo.map(x => `<tr id="run-${esc(x.id)}"><td data-label="Run">${whoHtml(x.pid)}<br><span class="dim">${esc(sizeLabel(x.size))}, run ${x.r}</span></td><td data-label="Steps">${x.steps}</td><td data-label="Time">${x.ms != null ? esc(fmtMs(x.ms)) : '<span class="dim">not recorded</span>'}</td><td data-label="Path">${seq(x.labels)}</td></tr>`).join('');
  return `<div class="paths" id="paths"><h3>How the runs got there</h3>
<p class="lead">${plural(gp.distinct, 'distinct path')} across ${plural(gp.runs, 'run')}. A path is the steps of a run in order, merged where runs are identical. The last step is the persona saying it is done; a click that did not work counts as a step. Counts, not rates.</p>
<ol class="pathlist">${gp.paths.slice(0, 5).map(li).join('')}</ol>${gp.paths.length > 5 ? `<details class="alt"><summary>The other ${gp.paths.length - 5} path${gp.paths.length - 5 === 1 ? '' : 's'}</summary><ol start="6" class="pathlist">${gp.paths.slice(5).map(li).join('')}</ol></details>` : ''}
<p class="shortest">${shortest}</p>
<p class="lead dim">Steps per run as minimum / median / maximum${hasMs ? ', and time per run in the same order' : ' (this folder has no time per run)'}. Runs that ended in a tool error are left out.</p>${effort}
<details id="run-list"><summary>Each run (${runInfo.length})</summary><div class="scroll"><table class="runs"><thead><tr><th scope="col">Run</th><th scope="col">Steps</th><th scope="col">Time</th><th scope="col">Path</th></tr></thead><tbody>${rows}</tbody></table></div></details></div>`;
})();
const outcomeHtml = results.length ? `<section class="part" id="outcome"><h2>Where the runs ended</h2>
<p class="lead"><b>${outcomeSentence}</b></p>
<p class="lead dim"><b>Personas:</b> ${personaGroups(people).map(g => `${g.ids.map(x => `<b>${esc(x)}</b>`).join(', ')} <span class="dim">${esc(short(g.persona.role || ''))}</span>`).join('; ') || 'none described'}</p>
<p class="lead dim">${goal ? `Goal: ${esc(String(goal).replace(/[.\s]+$/, ''))}. ` : ''}${judged ? 'Whether an end page meets the goal was judged by a model from the page text and screenshot, once for each different end page. It was not verified by anyone.' : 'This folder has no outcome.json, so nothing here says whether these pages meet the goal. Run <code>sw outcome</code> on this folder to have a model judge each end page.'} “Claimed done” only means the synthetic persona said it was finished. Counts are runs, not rates.</p>
${groups.length ? `<div class="scroll"><table class="outcome"><thead><tr><th scope="col">End page</th><th scope="col">Runs</th><th scope="col">Goal met? <span class="dim">${judged ? '(judged by a model, not verified)' : '(not judged)'}</span></th><th scope="col">Final screen</th></tr></thead><tbody>${outcomeRows.join('')}</tbody></table></div>` : '<p class="dim">No run recorded an end page.</p>'}${pathsHtml}</section>` : '';

// ---- what the synthetic personas did: signals from the run steps (signals.mjs), not from what the personas said about themselves ----
const signals = results.length ? (() => { const sig = signalsFromRuns(loadRuns(runDir).filter(x => !signIn.ids.has(x.id)).map(cleanRun)); try { fs.writeFileSync(path.join(runDir, 'signals.json'), JSON.stringify(deepRedact(sig), null, 1)); } catch {} return sig; })() : null;
const signalsHtml = (() => {
  if (!signals?.runs?.length) return '';
  const S = signals.summary, N = S.runs, w = (n, a) => `${n} ${a}${n === 1 ? '' : 's'}`;
  const KINDS = [['backtrack', 'Went back, or returned to a page they had left'], ['repeat', 'Acted on the same control again within 3 steps'], ['requery', 'Typed different words into a field they had already typed in'],
    ['scrollBack', 'Scrolled back up after scrolling down'], ['deadEnd', 'Acted and the page did not change'], ['revisit', 'Were on the same page in two separate visits'],
    ['detour', `Took ${S.detour_min_extra_steps} or more steps beyond the shortest successful path, not counting failed actions`]];
  const rows = KINDS.map(([k, lab]) => `<tr><td data-label="What the runs did">${esc(lab)}</td><td data-label="Runs"><b>${S.runs_with[k]}</b> <span class="dim">of ${N}</span></td></tr>`).join('');
  const nSteps = S.shortest_successful_steps != null ? `Shortest successful path: <b>${w(S.shortest_successful_steps, 'step')}</b>, by a run that claimed done (not judged). ` : 'No run claimed done, so there is no shortest successful path. ';
  const effort = `${nSteps}Median steps over these ${w(N, 'run')}: <b>${S.median_steps}</b>.`;
  const failedN = S.runs_with.failed;
  const toolLine = `<b>Tool failures:</b> ${failedN} ${failedN === 1 ? 'run had' : 'runs had'} a failed action (they are not counted as behaviour).${S.repeat_after_failure_only ? ` ${w(S.repeat_after_failure_only, 'run')} then tried the same control again straight away; that is left out of the counts above.` : ''}`;
  const linkRun = id => runInfo.some(x => x.id === id) ? `<a href="#run-${esc(id)}">${esc(runName(id))}</a>` : esc(runName(id));
  const shown = signals.patterns.slice(0, 8);
  const items = shown.map((p, k) => {
    const mine = id => p.steps.filter(x => x.run === id).map(x => x.step), firstRun = p.steps[0]?.run;
    const strip = firstRun ? stripHtml({ evidenceCandidates: mine(firstRun).map(step => ({ source: 'walkthrough', run: firstRun, step })) }, `Pattern ${k + 1}`) : '';
    return `<li class="pattern" id="pattern-${k}"><p class="ptext"><b>${esc(p.text)}</b></p><p class="pruns dim">Runs (${p.runs.length}): ${p.runs.map(id => `${linkRun(id)} <span class="dim">(${mine(id).length === 1 ? 'step' : 'steps'} ${mine(id).join(', ')})</span>`).join('; ')}</p>${strip}</li>`;
  }).join('');
  const patterns = shown.length ? `<ol class="patterns">${items}</ol>${signals.patterns.length > shown.length ? `<p class="dim">${w(signals.patterns.length - shown.length, 'more pattern')} with fewer runs ${signals.patterns.length - shown.length === 1 ? 'is' : 'are'} in signals.json.</p>` : ''}` : '<p>No signal was shared by 2 or more runs in the same context.</p>';
  const diff = signals.check?.mismatches?.length ? `<p class="dim">A second, simpler count differed from the one above for ${w(signals.check.mismatches.length, 'value')}; they are listed under check in signals.json.</p>` : '';
  return `<section class="part" id="signals"><h2>What the synthetic personas did</h2>
<p class="lead"><b>These come from what the runs did, not from what the personas said about themselves. Tool failures are listed separately. Counts are runs, not rates.</b></p>
<div class="scroll"><table class="sigtable"><thead><tr><th scope="col">What the runs did</th><th scope="col">Runs that did it</th></tr></thead><tbody>${rows}</tbody></table></div>
<p class="lead">${effort}</p><p class="lead toolfail">${toolLine}</p>${diff}
<h3 class="subh">Shared by 2 or more runs</h3>${patterns}</section>`;
})();

// ---- screens by size ----
// Sizes that captured the same window are shown once, with every size name that shares it.
const kindLabel = k => FLAGS[k]?.label || k;
const screens = [...new Set(grid.map(c => c.screen))];
const sheet = screens.map((sc, si) => {
  const all = grid.filter(c => c.screen === sc && !c.error).sort((a, b) => order_.indexOf(a.size) - order_.indexOf(b.size));
  const errs = grid.filter(c => c.screen === sc && c.error);
  const wins = new Map(); for (const c of all) { const k = `${c.viewport.w}x${c.viewport.h}@${c.zoom || 1}`; if (!wins.has(k)) wins.set(k, []); wins.get(k).push(c); }
  return `<section class="screen"><h3>${esc(sc)}</h3><div class="row">${[...wins.values()].map(cs => {
    const c = cs[0], names = cs.map(x => sizeLabel(x.size));
    const lab = `${sc} at ${names.join(', ')}`, flags = c.flags || [], nflags = new Set(flags.map(f => f.kind)).size;
    const marks = flags.map(f => ({ box: flagBox(f, c.viewport), label: kindLabel(f.kind) })).filter(m => m.box).slice(0, 12);
    const outside = flags.filter(f => f.offscreen || (f.box && !flagBox(f, c.viewport))).length;
    const kinds = {}; for (const m of marks) kinds[m.label] = (kinds[m.label] || 0) + 1;
    const legend = `<p class="cap2">${marks.length ? `Red boxes mark what the checks flagged here: ${Object.entries(kinds).map(([k, n]) => `${esc(k)} (${n})`).join(', ')}.` : 'Nothing flagged here is inside the window.'}${outside ? ` ${outside} more flag${outside > 1 ? 's' : ''} sit${outside > 1 ? '' : 's'} outside the window and cannot be drawn.` : ''}</p>`;
    const v = view({ rel: 'sweep/' + c.shot, vp: c.viewport, marks, title: `Screenshot: ${lab}`, whole: true, src: 'thumb', tags: false, bigTags: false, cls: 'thumb', hlCls: 'flag', legend });
    return `<figure id="f-${si}-${c.size}">${v ? v.thumb : '<span class="dim">No screenshot saved.</span>'}<figcaption>${esc(names.join(', '))} <span class="dim">${c.viewport.w}x${c.viewport.h}${c.zoom && c.zoom !== 1 ? ', zoom ' + c.zoom : ''}${cs.length > 1 ? ', one window' : ''}</span><br>${nflags ? `<span class="warn">${nflags} kind${nflags > 1 ? 's' : ''} of flag</span>` : '<span class="ok">no flags</span>'}${outside ? `<br><span class="dim">${outside} outside the window, not drawn</span>` : ''}</figcaption></figure>${v ? v.big : ''}`;
  }).join('')}</div>${errs.length ? `<p class="dim">Could not load at: ${errs.map(e => esc(e.size)).join(', ')}.</p>` : ''}</section>`;
}).join('');

// ---- how the personas fared ----
const endedOn = r => signIn.signInIds.has(ridOf(r)) ? `a sign-in page${signIn.runHost.get(ridOf(r)) ? ` (${esc(signIn.runHost.get(ridOf(r)))})` : ''}` : signIn.ids.has(ridOf(r)) ? 'blocked' : '';
const runsTable = allResults.length ? `<div class="scroll"><table><thead><tr><th>Persona</th><th>Size</th><th>Run</th><th>Outcome</th><th>Steps</th>${signIn.ids.size ? '<th>Stopped at</th>' : ''}</tr></thead><tbody>${allResults.map(r => `<tr><td>${whoHtml(r.pid)}</td><td>${esc(r.size)}</td><td>${r.r}</td><td>${esc(r.outcome)}</td><td>${r.steps ?? ''}</td>${signIn.ids.size ? `<td>${endedOn(r) || '<span class="dim">no</span>'}</td>` : ''}</tr>`).join('')}</tbody></table></div>` : '<p class="dim">No walkthrough runs in this report.</p>';
for (const r of allResults) { if (r.outcome === 'error' && runJson(rid(r)).tool_stop_step == null) problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) ended with a tool error: ${r.error || 'see its run folder'}.`); if (r.outcome === 'blocked_by_check') problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) was stopped by a human check and was not completed.`); }
for (const r of allResults) { const rj = runJson(rid(r)); if (rj.blocked_navigations?.length) {
  // a sign-in redirect that the tool refused to follow is the banner's business, and the advice below (add the host) would be wrong for it
  const hosts = signIn.signInIds.has(rid(r)) ? rj.blocked_navigations.filter(h => !IDP_HOST.test(String(h))) : rj.blocked_navigations;
  if (!hosts.length) continue;
  const local = hosts.filter(h => isPrivateHost(h) || !/^[\w.-]+$/.test(h));
  problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) tried to open ${hosts.join(', ')} and the tool blocked it, so what happened next says nothing about the app. ` + (local.length ? `${local.join(', ')} is on the local network or is not a web page; the tool blocks that unless the adapter lists the host by name in allowedHosts.` : `The adapter's allowedHosts did not include it; add it, or use ["*"] to follow links to any web site.`)); } }
for (const r of allResults) { if (runJson(rid(r)).net_error) problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) ended on a browser error page (a network failure), so it says nothing about the app.`); }
for (const c of grid.filter(c => c.error)) problems.push(`Screen "${c.screen}" could not be loaded at ${c.size}: ${c.error}.`);
for (const sz of [...new Set(allResults.map(r => r.size))]) { const want = presets.presets[sz]; const rj = allResults.filter(r => r.size === sz).map(r => runJson(rid(r))).find(x => x.window); if (want && rj && (Math.abs(rj.window.w - want.width) > want.width * 0.05 || Math.abs(rj.window.h - want.height) > want.height * 0.15)) problems.push(`Size "${sz}" was meant to be ${want.width}x${want.height} but the browser window was ${rj.window.w}x${rj.window.h}, so its results describe that window instead.`); }
for (const n of windowNotes) problems.push(`Size check: ${n}`);
const cost = allResults.reduce((a, r) => a + (r.cost_usd || 0), 0);
// Banners and pop-ups the tool cleared before looking, so the screens above are shown without them.
const clears = new Map();
const addClear = d => { const k = `${d.kind}: ${d.label}`; clears.set(k, (clears.get(k) || 0) + 1); };
for (const c of grid) (c.dismissed || []).forEach(addClear);
for (const r of allResults) for (const st of stepsOf(rid(r))) (st.dismissed || []).forEach(addClear);
const clearsHtml = clears.size ? '<ul>' + [...clears.entries()].map(([k, n]) => `<li>${esc(k)}, clicked ${n} time${n > 1 ? 's' : ''}</li>`).join('') + '</ul><p class="dim">Cookie banners get "reject" or "necessary only" where offered, otherwise "accept". These were cleared automatically so they would not block the checks; a banner that covers the page is a design question in its own right.</p>' : '<p class="dim">None.</p>';
const onePerson = ({ ids, persona }) => `<p>${ids.map(x => `<b>${esc(x)}</b>`).join(', ')}${ids.length > 1 ? ' <span class="dim">(the same description; only the id differs)</span>' : ''}<br>${esc(persona.role)}<br>${esc(persona.context?.familiarity || '')}. ${esc(persona.context?.situation || '')}</p><p>Does not know: ${esc((persona.knowledge?.unknown || []).join(', ') || 'nothing listed')}. Knows: ${esc((persona.knowledge?.known || []).join(', ') || 'nothing listed')}. Confused by: ${esc(Object.keys(persona.knowledge?.confused || {}).join(', ') || 'nothing listed')}.</p>`;
const personaHtml = people.length ? (pinfo.sameRole ? `<p><b>${esc(samenessNote(pinfo, totalRuns))}</b></p>` : '') + personaGroups(people).map(onePerson).join('<hr>') + '<p class="dim">Everything about these synthetic personas is the test author\'s assumption, not data about real users.</p>' : '<p class="dim">No persona (size and wording checks only).</p>';
const peopleTable = (() => { const ps = [...new Set(results.map(r => r.pid))], sz = [...new Set(results.map(r => r.size))].sort((a, b) => order_.indexOf(a) - order_.indexOf(b)); const lab = { finished: 'claimed done', gave_up: 'gave up', budget: 'ran out of steps', false_finish: 'stopped early', error: 'tool error', blocked_by_check: 'human check' };
  const stepsOf_ = rs => { const v = rs.map(r => r.steps).filter(n => n != null); return v.length ? `${v.length === 1 ? 'step' : 'steps'} ${v.join(', ')}` : ''; };
  const cell = rs => { if (!rs.length) return '<span class="dim">no run</span>';
    const by = {}; for (const r of rs) by[r.outcome] = (by[r.outcome] || 0) + 1; const mixed = Object.keys(by).length > 1, st = stepsOf_(rs);
    return Object.entries(by).map(([o, n]) => `${rs.length > 1 ? n + ' ' : ''}${esc(lab[o] || o)}`).join(', ') + (rs.length > 1 ? ` <span class="dim">(${rs.length} repeats)</span>` : '') + (st ? `<br><span class="dim">${st}</span>` : '') + (mixed ? ' <span class="tag">repeats disagreed</span>' : ''); };
  return `<table class="people"><thead><tr><th scope="col">Persona</th>${sz.map(z => `<th scope="col">${esc(sizeLabel(z))}</th>`).join('')}</tr></thead><tbody>${ps.map(pid => `<tr><th scope="row">${whoHtml(pid, true)}</th>${sz.map(z => `<td data-label="${esc(sizeLabel(z))}">${cell(results.filter(r => r.pid === pid && r.size === z))}</td>`).join('')}</tr>`).join('')}</tbody></table>`; })();

// ---- how this was produced: models, window, profile, repeats, goal wording ----
const uniq = a => [...new Set(a.filter(x => x != null && x !== ''))];
const runJs = allResults.map(r => runJson(rid(r)));
{
  const laRuns = runJs.filter(j => j.local_assets?.blocking), laCells = grid.filter(c => c.localAssets?.blocking), on = !!adapter?.browser?.localDevAssets;
  if (laRuns.length) problems.push(`${describeLocalAssets(laRuns[0].local_assets, { localDevAssets: on })} (Seen in ${laRuns.length} of ${runJs.length} walkthroughs.)`);
  if (laCells.length) problems.push(`${describeLocalAssets(laCells[0].localAssets, { localDevAssets: on })} (Seen on ${laCells.length} screen and size combinations of the size check.)`);
}
const localDevNote = (adapter?.browser?.localDevAssets || test.local_dev_assets || runJs.some(j => j.local_dev_assets)) ? ` <b>This run allowed local-network access in the tool's own browser:</b> the page under test could request files from this machine, as a desktop Chrome does after a one-time permission. It describes a local development build, not production.` : '';
const listOr = (a, none) => a.length ? a.map(esc).join(', ') : none;
const profileName = adapter?.browser?.profile ? path.basename(String(adapter.browser.profile).replace(/[\\/]+$/, '')) : '';
const usedProfile = !!adapter?.browser?.profile || runJs.some(j => /saved profile/i.test(j.browser_engine || ''));
const answerGroups = judged && groups.some(g => g.met === 'yes') ? groups.filter(g => g.met === 'yes') : groups;
const goalHeads = answerGroups.flatMap(g => [gTitle(g), titleFromUrl(g.url), ...headingLines(runJson(g.runs[0] || '').final_page_text)]);
const overlap = goal ? goalOverlap(goal, goalHeads) : [];
const goalLine = notSignedIn ? 'Not compared: the runs stopped at a sign-in page and never reached the app.' : !goal ? 'No goal text was found in this folder.' : !answerGroups.length ? 'No end page was recorded, so the goal wording could not be compared with one.' : overlap.length
  ? `The goal shares these words with the ${judged && groups.some(g => g.met === 'yes') ? 'answer page' : 'end page'}${answerGroups.length > 1 ? 's' : ''}: ${esc(overlap.join(', '))}. A goal that echoes the page's own titles and headings makes the page easier to find, so a smooth run says less. <span class="dim">(Plain word overlap, no model; headings are read from the saved page text, so a menu item can slip in.)</span>`
  : 'The goal shares no words with the titles or headings of the end pages (plain word overlap, no model).';
const rep_ = test.runs || Math.max(0, ...allResults.map(r => r.r || 0));
const checkedCounts = issues.filter(i => i.count_check && i.count_check.independent != null), differCounts = checkedCounts.filter(i => !i.count_check.ok);
const crossCheckLine = `Counts cross-checked against the run steps: ${checkedCounts.length} issue${checkedCounts.length === 1 ? '' : 's'} checked, ${differCounts.length} differ${differCounts.length ? ` (${differCounts.map(i => `“${esc(trunc(i.title, 60))}”: ${i.counts?.runs ?? 0} reported, ${i.count_check.independent} found`).join('; ')})` : ''}.`;
const howHtml = `<ul class="how">
<li><b>Synthetic persona</b> (decides what to do): model ${listOr(uniq(runJs.map(j => j.model)), 'not recorded')}${uniq(runJs.map(j => j.provider)).length ? ` via ${listOr(uniq(runJs.map(j => j.provider)), '')}` : ''}.</li>
<li><b>Control picking</b> (turns “click the blue link” into a click on a control): model ${listOr(uniq(runJs.map(j => j.exec_model)), 'not recorded')}. A smaller model than the persona's, so a failed click may be its mistake and not the site's.</li>
<li><b>End-page judge</b>: ${judged ? (outcomeFile.judge?.model ? `model ${esc(outcomeFile.judge.model)}${outcomeFile.judge.provider ? ` via ${esc(outcomeFile.judge.provider)}` : ''}; it read the page text and one screenshot per end page` : 'a model; which one is not recorded in outcome.json') : notSignedIn ? 'none ran (the session was not signed in)' : 'none ran (no outcome.json)'}.</li>
<li><b>Merging findings and wording review</b>: ${notSignedIn ? 'none ran (the session was not signed in)' : meta.review_model || meta.copy_review_model ? `model ${listOr(uniq([meta.review_model, meta.copy_review_model]), '')}${meta.provider ? ` via ${esc(meta.provider)}` : ''}` : usedModel ? 'a model; which one is not recorded in this folder' : 'no model (findings come straight from the code checks)'}.</li>
<li><b>Browser</b>: ${(() => { const h = uniq(runJs.map(j => j.headless)); return h.length === 0 ? 'not recorded' : h.length > 1 ? 'some runs in a visible window, some headless' : h[0] ? 'headless (no visible window)' : 'a visible window'; })()}${runJs.find(j => j.browser_engine)?.browser_engine ? `; engine ${esc(runJs.find(j => j.browser_engine).browser_engine)}` : ''}.</li>
<li><b>Saved browser profile</b>: ${usedProfile ? `yes${profileName ? ` (${esc(profileName)})` : ''}. The site may have treated the persona as a returning visitor, with whatever sign-in, cookies or settings that profile holds.` : 'no; each run started from a fresh browser.'}</li>
<li><b>Repeats</b>: ${rep_ ? `${rep_} per persona and size` : 'not recorded'}; ${allResults.length} run${allResults.length === 1 ? '' : 's'} in all.${pinfo.sameRole ? ` ${esc(samenessNote(pinfo, allResults.length))}` : ''}${signIn.ids.size ? ` ${signIn.ids.size} of them stopped at a sign-in page or were blocked and are left out of the counts.` : ''}</li>
<li><b>Goal wording</b>: ${goalLine}</li>
<li>${crossCheckLine}</li></ul>`;

// Lint: a screenshot that is almost blank (a loading splash, an empty page) is flagged, whatever picked it.
const thin = rel => { try { const b = fs.readFileSync(path.join(runDir, rel)); const w = b.readUInt32BE(16), h = b.readUInt32BE(20); return b.length / (w * h) < 0.012; } catch { return false; } };
const suspectCells = notSignedIn ? [] : grid.filter(c => !c.error && (thin('sweep/' + c.shot) || ((c.controlNames || []).length < 3 && (c.text || '').length < 200)));
for (const c of suspectCells) problems.push(`The screenshot of "${c.screen}" at ${c.size} looks almost blank (a loading screen?); do not trust the flags or findings drawn from it.`);
for (const rel of images.keys()) if (!rel.startsWith('sweep/') && thin(rel)) problems.push(`A screenshot shown in this report (${rel}) looks almost blank (a loading screen?).`);
const lintBanner = grid.length && suspectCells.length / grid.filter(c => !c.error).length > 0.5 ? '<div class="banner alert"><b>Check the screenshots before using this report.</b> More than half of the size-check screens look blank or like a loading screen.</div>' : '';
if (lintBanner) console.error('WARNING: more than half of the size-check screenshots look blank (loading screen?).');

// ---- shrink the pictures ----
// Each screenshot is redrawn in a headless browser at the width it needs (1400 px where it is evidence, 900 px for overview thumbnails) and embedded as
// JPEG, or as PNG where that is smaller (flat pages) or the file is tiny. A full-size PNG is about 900 KB; a shrunk one is about 100 KB.
const RESIZE = async ({ b64, maxW, q, srcBytes }) => {
  const img = new Image(); img.src = 'data:image/png;base64,' + b64; await img.decode();
  const tw = Math.min(img.naturalWidth, maxW), th = Math.max(1, Math.round(img.naturalHeight * tw / img.naturalWidth));
  let src = img, sw = img.naturalWidth, sh = img.naturalHeight;
  while (sw / 2 >= tw) { const c = document.createElement('canvas'); c.width = Math.ceil(sw / 2); c.height = Math.ceil(sh / 2); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height); src = c; sw = c.width; sh = c.height; }
  const c = document.createElement('canvas'); c.width = tw; c.height = th; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, tw, th); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, tw, th);
  const jpg = c.toDataURL('image/jpeg', q), png = c.toDataURL('image/png');
  return { url: srcBytes < 8000 || png.length <= jpg.length ? png : jpg, w: tw };
};
const shrunk = new Map();
if (images.size) {
  let browser = null;
  try {
    browser = await launchChromium();
    const todo = [...images.entries()], pages = await Promise.all(Array.from({ length: Math.min(POOL, todo.length) }, () => browser.newPage()));
    let next = 0;
    await Promise.all(pages.map(async pg => { while (next < todo.length) { const [rel, e] = todo[next++]; const buf = fs.readFileSync(path.join(runDir, rel));
      try { shrunk.set(rel, await pg.evaluate(RESIZE, { b64: buf.toString('base64'), maxW: e.maxW, q: JPEG_QUALITY, srcBytes: buf.length })); }
      catch (err) { problems.push(`The picture ${rel} could not be shrunk (${String(err.message).split('\n')[0]}), so it is embedded at full size.`); } } }));
  } catch (e) { problems.push(`The pictures could not be shrunk (${String(e.message).split('\n')[0]}), so they are embedded at full size and the file is large.`); }
  finally { try { await browser?.close(); } catch {} }
}
const css = [...images.entries()].map(([rel, e]) => { const s = shrunk.get(rel) || { url: `data:image/png;base64,${fs.readFileSync(path.join(runDir, rel)).toString('base64')}`, w: e.w }; return `${e.v}:url(${s.url});${e.v.replace('--i', '--w')}:${s.w}px`; }).join(';');

// ---- assemble ----
const title = esc(adapter?.start?.base || test.base || path.basename(runDir));
const bandCounts = []; for (const i of taskIssues) { const last = bandCounts[bandCounts.length - 1]; if (last && last.band === i.band) last.n++; else bandCounts.push({ band: i.band, n: 1 }); }
const summary = taskIssues.length ? `${taskIssues.length} issue${taskIssues.length > 1 ? 's' : ''}: ${bandCounts.map(b => `${b.n} ${esc(b.band.toLowerCase())}`).join(', ')}.` : '';
const nav = notSignedIn ? [['not-signed-in', 'Not signed in'], ['appendix', 'Appendix']] : [outcomeHtml && ['outcome', 'Where the runs ended'], pathsHtml && ['paths', 'How the runs got there'], signalsHtml && ['signals', 'What the synthetic personas did'], ['issues', 'Task issues'], toolHtml && ['tool', 'Probably the tool'], wordingHtml && ['wording', 'Wording review of other pages'], checksHtml && ['pagechecks', 'Page checks'], results.length && ['people', 'How the synthetic personas fared'], ['screens', 'Screens by size'], ['appendix', 'Appendix']].filter(Boolean);
// ---- a folder that was run without a signed-in session: say so first, list nothing about the app ----
const plural_ = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const stoppedAt = signIn.hosts.length ? ` Where they stopped: ${signIn.hosts.map(([h, n]) => `${h} (${plural_(n, 'run')})`).join(', ')}.` : '';
const notSignedBanner = notSignedIn ? `<div class="banner alert" id="not-signed-in"><p><b>The session was not signed in.</b> The synthetic personas stopped at a sign-in page, so nothing below is about the app you meant to test.</p>
<p>${signIn.stopped} of ${signIn.considered} runs stopped at a sign-in page.${esc(stoppedAt)}${allResults.length > signIn.considered ? ` ${plural_(allResults.length - signIn.considered, 'other run')} ended in a tool error or a human check.` : ''}${signIn.startHost ? ` The app is at ${esc(signIn.startHost)}.` : ''}</p>${signIn.detail ? `<p class="dim">${esc(signIn.detail)}</p>` : ''}
<p><b>${esc(signInAdvice)}</b></p></div>` : '';
const someSignedOut = signIn.mixed ? `<div class="banner" id="some-signed-out"><b>${signIn.stopped} of ${signIn.considered} runs stopped at a sign-in page; those runs say nothing about the app.</b> They are left out of the counts, the end pages and the issues below, and are still listed in the runs table in the appendix.${esc(stoppedAt)} ${esc(signInAdvice)}</div>` : '';
const withheld = (id, h, why) => `<section class="part" id="${id}"><h2>${h}</h2><p class="lead dim">Not shown: ${why}</p></section>`;
const WITHHELD = [
  ['outcome', 'Where the runs ended', 'where the runs ended says nothing about the app. No page was judged against the goal and no model was called.'],
  ['signals', 'What the synthetic personas did', 'what the synthetic personas did on a sign-in page says nothing about the app.'],
  ['issues', 'Task issues', 'a sign-in page cannot show a task issue. No issues are listed, and no model was asked to merge or rank any.'],
  ['tool', 'Probably the tool, not the site', 'no run reached the app, so there is nothing to tell apart from a problem with the tool.'],
  ['wording', 'Wording review of other pages', 'the wording review would read sign-in pages, not the app, so it was not run.'],
  ['pagechecks', 'Page checks, not about the task', 'the size check could only have looked at sign-in pages, so no flag is listed.'],
  ['people', 'How the synthetic personas fared', 'the outcome of a run that stopped at a sign-in page says nothing about the app. Every run is in the runs table in the appendix.'],
  ['screens', 'Screens by size', 'the screenshots would show sign-in pages, not the app.']];

const section = (id, h, lead, body) => `<section class="part" id="${id}"><h2>${h}</h2><p class="lead dim">${lead}</p>${body}</section>`;
// a section that starts folded: the heading and a one-line summary show, the entries open on request
const folded = (id, h, lead, summ, body) => `<section class="part" id="${id}"><h2>${h}</h2><p class="lead dim">${lead}</p><details class="fold"><summary>${summ}</summary>${body}</details></section>`;
const identicalNote = pinfo.sameRole ? `<div class="banner" id="same-persona"><b>${esc(samenessNote(pinfo, totalRuns))}</b> Counts below are runs, not personas, and nothing is ranked by how many personas hit it.</div>` : '';
const bandWords = pinfo.distinct ? 'repeated across personas, runs or sizes' : 'repeated across runs or sizes';
const SIZE = '@@FILE_SIZE@@';
const fileNote = () => { const n = images.size; return `<details><summary>This file (${SIZE})</summary><p>${n} screenshot${n === 1 ? '' : 's'} embedded, each once, redrawn at most ${BIG_W} px wide (${THUMB_W} px for overview thumbnails) as JPEG, or PNG where that is smaller. Only screenshots that a section above uses are included. The original full-size screenshots stay in the run folder.</p></details>`; };
const body = `<main>
<header class="top"><p class="eyebrow">Hypotheses for a designer</p><h1>Synthetic user inspection</h1><div class="sub">${title} &middot; ${esc(new Date().toISOString().slice(0, 10))} &middot; checks: ${esc(checks.join(', '))}</div>
${notSignedBanner}<div class="banner"><b>Hypotheses for a designer to review. Not test results.</b> Made by synthetic personas (a language model role-playing the personas described) and automatic checks. No real users were involved.</div>
${someSignedOut}${identicalNote}${lintBanner}<div class="cant"><b>What this can't tell you.</b> Whether real users are confused, how they feel, or what their real context is, and nothing about anyone unlike the persona described. A run that goes smoothly says little, because the model already knows a lot about products and words. A stumble is a hypothesis to check with real users, not a finding.${localDevNote}</div>
<nav class="jump" aria-label="Sections">${nav.map(([id, t]) => `<a href="#${id}">${esc(t)}</a>`).join('')}</nav></header>
${notSignedIn ? WITHHELD.map(w => withheld(...w)).join('\n') : `${outcomeHtml}
${signalsHtml}
<section class="part" id="issues"><h2>Task issues, most important first</h2><p class="lead dim">What the synthetic personas' walkthroughs and the wording review flagged about the task. Order: ${['persona did not complete the task', bandWords, 'may cause confusion or hesitation', 'cosmetic'].join(', then ')}. No scores and no pass or fail; where something is counted, it is a count of runs, not a rate.${summary ? ' ' + summary : ''}</p>
<div class="issues">${taskHtml || '<p>No task issues were flagged by these checks. That does not mean there are none.</p>'}</div></section>
${toolHtml ? section('tool', 'Probably the tool, not the site', `These come from clicks that timed out or controls the tool could not match, so they say more about the tool than about the site. They are not ranked and are kept apart so they do not pass for task issues. Look at the screenshot before believing one.`, `<div class="issues">${toolHtml}</div>`) : ''}
${wordingHtml ? folded('wording', 'Wording review of other pages', `A model read the wording of the pages the checks captured, with no persona and no task. These findings are not tied to what the synthetic personas did, so they are not ranked with the task issues.`, `${wordingIssues.length} finding${wordingIssues.length === 1 ? '' : 's'}, not tied to what the personas did`, `<div class="issues">${wordingHtml}</div>`) : ''}
${checksHtml ? folded('pagechecks', 'Page checks, not about the task', `Automatic checks of how each page lays out at each window size. They do not depend on the task and no synthetic persona is behind them, so they are not ranked with the task issues. Many are common on any large web page. The same flag on several screens or at several sizes counts once, and each window size is listed once.`, `${pageDistinct} distinct flag${pageDistinct === 1 ? '' : 's'} on ${pageScreens} screen${pageScreens === 1 ? '' : 's'}, in ${pageEntries.length} kind${pageEntries.length === 1 ? '' : 's'} of check`, `<div class="issues">${checksHtml}</div>`) : ''}
${results.length ? section('people', 'How the synthetic personas fared', `Outcome of each simulated walkthrough, by persona and window size. Each cell gives the outcomes, the number of repeats in brackets and the steps each run took. "Claimed done" means the synthetic persona said it had finished; it does not mean it had${judged ? ' (the end page was judged separately, see the first section)' : ''}. A count of runs, not a rate. Where a persona was repeated at the same size, the repeats come from the same description, so they show how consistent the result is, not how many real users would behave this way.`, peopleTable) : ''}
${section('screens', 'Screens by size', `Red boxes mark what the checks flagged, where it is inside the window. Select a screen to enlarge it. A window size that was captured at the same size as another is shown once.`, (windowNotes.length ? `<ul class="dim">${windowNotes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : '') + (sheet || '<p class="dim">No screens captured.</p>'))}`}
<section class="part" id="appendix"><h2>Appendix</h2><details open><summary>How this was produced</summary>${howHtml}</details>
<details open><summary>The synthetic personas</summary>${personaHtml}</details>
<details${signIn.ids.size ? ' open' : ''}><summary>Runs</summary>${runsTable}<p class="dim">${cost ? `Cost about $${cost.toFixed(2)} of plan usage. ` : ''}</p></details>
<details><summary>Banners and pop-ups cleared first (${clears.size})</summary>${clearsHtml}</details>
<details ${problems.length ? 'open' : ''}><summary>Problems with the tool itself (${problems.length})</summary>${problems.length ? '<ul>' + problems.map(p => `<li>${esc(p)}</li>`).join('') + '</ul>' : '<p class="dim">None recorded.</p>'}</details>
<details><summary>Findings dropped during review (${dropped.length})</summary>${dropped.length ? '<ul>' + dropped.map(d => `<li>${esc(d.id)}: ${esc(d.reason)}</li>`).join('') + '</ul>' : '<p class="dim">None.</p>'}</details>
${fileNote()}</section>
</main>`;
// Every email address in the visible text, titles and attributes is masked. The pictures (base64 data in the style block) are left alone.
const maskHtml = h => redactText(h).replace(/[A-Za-z0-9._+-]+(?:%40|&#0?64;|&#x0*40;|&commat;)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/gi, '[email]');
const html0 = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic user inspection: ${maskHtml(title)}</title>
<style>:root{${css}}
/* Dialpad DT9 tokens (colors, radii, type ramp). Season VF is used when installed; the file loads no fonts. */
:root{--deep-blue:#10022C;--purple:#7C52FF;--dark-purple:#1D0155;--ulp:#D3BCFF;--light-tan:#F8F7F6;--tan:#F2F0EE;--dark-tan:#CEC8C4;--ultra-dark:#81807F;--white:#fff;--yellow:#FFE89C;--light-yellow:#FFFAE5;--light-red:#FFF2F3;--dark-red:#93173A;--dark-yellow:#533204;--dark-green:#004F2E;--muted:rgba(16,2,44,.72);--font:'Season VF',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{font:500 16px/1.5 var(--font);letter-spacing:.01em;color:var(--deep-blue);margin:0;background:var(--light-tan);text-wrap:pretty}
main{max-width:1080px;margin:0 auto;padding:40px 24px 96px}
h1,h2,h3,th{font-weight:600}h1{font-size:32px;line-height:1.2;margin:0 0 8px;text-wrap:balance}
h2{font-size:20px;line-height:1.2;margin:0 0 8px;text-wrap:balance}h3{font-size:20px;line-height:1.25;margin:0 0 8px;text-wrap:balance;overflow-wrap:anywhere}
b,strong{font-weight:675}p{margin:0 0 8px}code{font:500 14px ui-monospace,SFMono-Regular,Menlo,monospace;background:var(--tan);border-radius:4px;padding:0 4px}
.eyebrow,.kicker{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;margin:0 0 8px}
a{color:inherit}
:focus-visible{outline:3px solid var(--purple);outline-offset:2px;border-radius:4px}
.dim{color:var(--muted)}.ok{color:var(--dark-green);font-weight:675}.warn{color:var(--dark-yellow);font-weight:675}
.sub{font-size:12px;color:var(--muted)}
.top{margin-bottom:32px}.top .sub{margin-bottom:16px}
.banner{background:var(--light-yellow);border:1px solid var(--yellow);border-radius:12px;padding:12px 16px;margin:0 0 12px}
.banner.alert{background:var(--light-red);border-color:var(--dark-red)}
.cant{background:var(--white);border:1px solid var(--tan);border-radius:12px;padding:12px 16px}
nav.jump{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0 0;font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
nav.jump a{text-decoration:none;border:1px solid var(--ultra-dark);border-radius:8px;padding:4px 12px;background:var(--white)}nav.jump a:hover{border-color:var(--deep-blue)}
section.part{margin-top:48px}section.part>.lead{margin:0 0 16px;max-width:75ch}
.part>h2{padding-top:16px;border-top:1px solid var(--dark-tan)}
.issues{display:grid;gap:16px}
.issue{position:relative;display:grid;grid-template-columns:40px minmax(0,1fr);gap:16px;background:var(--white);border:1px solid var(--tan);border-radius:16px;padding:20px 24px}
.num{width:40px;height:40px;display:grid;place-items:center;font-size:20px;font-weight:600;border-radius:8px;border:2px solid var(--deep-blue)}.r0 .num{background:var(--dark-red);border-color:var(--dark-red);color:var(--white)}.r1 .num{background:var(--deep-blue);color:var(--light-tan)}.r2 .num{background:var(--ulp);border-color:var(--dark-purple)}.r3 .num{background:var(--white);border:2px dashed var(--ultra-dark)}
.issue.tool,.issue.pc{background:var(--light-tan);border-style:dashed;border-color:var(--dark-tan)}.tool .num,.pc .num{background:var(--white);border:2px dashed var(--ultra-dark);font-size:16px}
.body{min-width:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,420px);column-gap:24px;row-gap:12px;align-items:start}
.body.noev{grid-template-columns:minmax(0,1fr)}.body>.txt{min-width:0}.body>.ev,.body>.ev+.lb{min-width:0}.body>.strip{grid-column:1/-1}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}.counts{font-size:12px;margin:0 0 8px}.what{font-size:16px;font-weight:600}
.tag{display:inline-block;font-size:12px;font-weight:700;line-height:20px;letter-spacing:.05em;text-transform:uppercase;border:1px solid var(--dark-tan);border-radius:8px;padding:0 8px;background:var(--tan)}
.tag.t0{background:var(--light-red);border-color:var(--dark-red);color:var(--dark-red)}.tag.t1{background:var(--yellow);border-color:var(--dark-yellow);color:var(--deep-blue)}.tag.t2{background:var(--ulp);border-color:var(--dark-purple);color:var(--deep-blue)}.tag.t3{background:var(--tan);color:var(--deep-blue)}
.notes{margin-top:8px}.notes p{max-width:75ch}
.check{border-left:4px solid var(--purple);padding:4px 0 4px 12px;margin:12px 0 0;max-width:75ch}
.cant,.banner,.lead,details p,details ul{max-width:75ch}details.alt{background:none;border:0;border-top:1px solid var(--tan);border-radius:0;padding:0;margin:8px 0;max-width:75ch}details.alt summary{font-size:16px;padding:8px 0}details.alt[open]>summary{border-bottom:0;margin-bottom:0}
/* screenshots: a picture is a div with the screenshot as its background; a crop zooms with background-size/position */
.shot{container-type:inline-size;position:relative;overflow:hidden;aspect-ratio:var(--ar);background-repeat:no-repeat;border:1px solid var(--dark-tan);border-radius:8px;background-color:var(--white);print-color-adjust:exact;-webkit-print-color-adjust:exact}
a.open{display:block;width:fit-content;max-width:100%;text-decoration:none;border-radius:8px;cursor:zoom-in}a.open:hover .shot{border-color:var(--deep-blue)}
.ev{margin:0}.ev a.open{width:min(100%,calc(460px*var(--ar)))}.ev figcaption{font-size:12px;margin-top:8px}.ev figcaption .more{display:block;margin-top:4px}
.open-text{font-size:14px;font-weight:600}.nopt{font-size:14px;font-weight:600;margin:6px 0 0}
.hl{position:absolute;min-width:8px;min-height:8px;border-radius:3px;background:rgba(124,82,255,.14);box-shadow:0 0 0 2px #fff,0 0 0 5px var(--purple),0 0 0 7px #fff;pointer-events:none}
.hl.sec{background:none;box-shadow:0 0 0 1px #fff,0 0 0 3px var(--purple),0 0 0 4px #fff}
.hl.flag{background:rgba(147,23,58,.12);border-radius:2px;box-shadow:0 0 0 1px #fff,0 0 0 3px var(--dark-red),0 0 0 4px #fff}
.hl-tag{position:absolute;white-space:nowrap;max-width:min(320px,80vw,calc(var(--avail,100) * 1cqw));overflow:hidden;text-overflow:ellipsis;font:700 12px/20px var(--font);letter-spacing:.02em;color:#fff;background:var(--purple);border-radius:6px;padding:0 8px;box-shadow:0 0 0 2px #fff}
.hl-tag.a{bottom:100%;margin-bottom:9px}.hl-tag.b{top:100%;margin-top:9px}.hl-tag.l{left:-4px}.hl-tag.r{right:-4px}
.hl-tag.n{width:20px;padding:0;text-align:center;border-radius:50%;max-width:none}
.legend{list-style:none;margin:6px 0 0;padding:0;font-size:12px}.legend li{display:flex;gap:8px;align-items:center;margin:0 0 4px}.legend .hl-tag{position:static;flex:none;box-shadow:none}
.strip{border-top:1px solid var(--tan);padding-top:12px}.strip-h{font-size:12px;max-width:75ch}.strip ol{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.strip li{min-width:0}.strip a.open{width:min(100%,calc(280px*var(--ar)))}.strip li.hit .shot{border-color:var(--purple)}.scap{font-size:12px;margin:6px 0 0;overflow-wrap:anywhere}
.screen{background:var(--white);border:1px solid var(--tan);border-radius:16px;padding:16px;margin:0 0 16px}.screen h3{font-size:16px}
.row{display:flex;gap:16px;overflow-x:auto;padding:4px 2px 12px;align-items:flex-start}figure{margin:0;flex:none}figcaption{font-size:12px;margin-top:8px}.thumb{height:176px;width:auto}
.lb{display:none;position:fixed;inset:0;background:rgba(16,2,44,.88);z-index:9;align-items:center;justify-content:center}.lb:target{display:flex}
.cap,.cap2,.lb .legend{color:var(--white)}.cap{margin:0;align-self:flex-start;font-weight:600}.cap2{margin:0;font-size:14px;max-width:75ch}.lb-bg{position:absolute;inset:0;cursor:zoom-out}.lb-in{position:relative;display:flex;flex-direction:column;align-items:center;gap:12px;max-width:94vw;max-height:96vh;overflow:auto}
.close{background:var(--light-tan);color:var(--deep-blue);font-weight:600;font-size:16px;text-decoration:none;border-radius:8px;padding:8px 16px;align-self:flex-end}
.lb :focus-visible{outline-color:var(--ulp)}.big{flex:none;width:min(94vw,calc(80vh*var(--ar)),var(--mw,1400px))}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--tan);padding:8px 12px;text-align:left;font-size:16px;vertical-align:top}th{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.outcome{background:var(--white);border:1px solid var(--tan);border-radius:16px;border-collapse:separate;border-spacing:0;overflow:hidden}.outcome tr:last-child>td{border-bottom:0}.outcome td:nth-child(4),.outcome th:nth-child(4){width:260px}.outcome a.open{width:min(100%,calc(200px*var(--ar)))}.outcome td .more{display:block;margin-top:4px}.path{font-size:12px;overflow-wrap:anywhere}.why{font-size:14px}
.verdict{display:inline-block;font-size:12px;font-weight:700;line-height:20px;letter-spacing:.05em;text-transform:uppercase;border:1px solid var(--dark-tan);border-radius:8px;padding:0 8px;background:var(--tan)}.v-yes{background:#E3F4EA;border-color:var(--dark-green);color:var(--dark-green)}.v-partly{background:var(--yellow);border-color:var(--dark-yellow)}.v-no{background:var(--light-red);border-color:var(--dark-red);color:var(--dark-red)}
.said{margin:8px 0 0}.said ul{margin:0 0 4px;padding-left:18px;font-size:14px}.said li{margin:0 0 4px}.lab{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em;margin:8px 0 2px}.quote{font-style:normal}
.disagree{background:var(--light-yellow);border:1px solid var(--yellow);border-radius:12px;padding:8px 12px}.disagree p{margin:0 0 4px}.v-disagree{background:var(--yellow);border-color:var(--dark-yellow);color:var(--deep-blue);text-transform:none;letter-spacing:.01em;font-size:14px}.outcome tr.differ>td{background:#FFFDF3}
.paths{margin-top:32px;background:var(--white);border:1px solid var(--tan);border-radius:16px;padding:16px 24px 8px}.paths h3{margin:0 0 8px}.paths .lead{max-width:75ch}
.pathlist{margin:0 0 8px;padding-left:20px}.pathlist li{margin:0 0 6px}.seq{overflow-wrap:anywhere;font-weight:600}.nw{white-space:nowrap}.shortest{background:var(--light-tan);border-left:4px solid var(--purple);padding:8px 12px;margin:12px 0;max-width:75ch}
.effort,.runs{width:100%}.effort td,.runs td{font-size:14px}.effort tbody th{font-size:14px;font-weight:600;text-transform:none;letter-spacing:.01em}.runs td:first-child{white-space:nowrap}
.how{margin:0 0 8px;padding-left:20px;max-width:75ch}.how li{margin:0 0 6px}.flags{margin:0 0 8px;font-size:14px}
details.fold{margin-top:0}details.fold>summary{font-size:16px}details.fold>.issues{margin-bottom:12px}
.people{background:var(--white);border:1px solid var(--tan);border-radius:16px;border-collapse:separate;border-spacing:0;overflow:hidden}.people tbody th{font-size:16px;font-weight:600;text-transform:none;letter-spacing:.01em}.people tr:last-child>*{border-bottom:0}
details{background:var(--white);border:1px solid var(--tan);border-radius:12px;padding:0 16px;margin:8px 0}summary{cursor:pointer;font-weight:600;padding:12px 0}details[open]>summary{border-bottom:1px solid var(--tan);margin-bottom:12px}details>:last-child{margin-bottom:12px}
ul{margin:0 0 8px;padding-left:20px}hr{border:0;border-top:1px solid var(--tan);margin:12px 0}
.sigtable{background:var(--white);border:1px solid var(--tan);border-radius:16px;border-collapse:separate;border-spacing:0;overflow:hidden;max-width:760px}.sigtable tr:last-child>td{border-bottom:0}.sigtable td:last-child{white-space:nowrap}.toolfail{border-left:4px solid var(--dark-tan);padding:4px 0 4px 12px}.subh{font-size:16px;margin:24px 0 8px}
.patterns{list-style:none;margin:8px 0 0;padding:0;display:grid;grid-template-columns:minmax(0,1fr);gap:16px}.pattern{min-width:0;background:var(--white);border:1px solid var(--tan);border-radius:16px;padding:16px 24px}.pattern .ptext{font-size:16px;margin:0 0 4px;overflow-wrap:anywhere}.pattern .pruns{font-size:14px;margin:0 0 8px}@media print{.pattern{break-inside:avoid}}
@media (max-width:860px){.body{display:block}.body>.ev{margin:12px 0}.body>.strip{margin-top:12px}}
@media (max-width:640px){main{padding:24px 16px 64px}h1{font-size:24px}.issue{grid-template-columns:minmax(0,1fr);gap:8px;padding:16px}.num{display:block;width:auto;height:auto;justify-self:start;padding:0 8px;font-size:12px;font-weight:700;line-height:20px;letter-spacing:.05em}.num::before{content:'Issue '}.tool .num::before,.pc .num::before{content:''}
 .strip ol{display:flex;overflow-x:auto;scroll-snap-type:x proximity;padding-bottom:8px}.strip li{flex:none;width:min(240px,72vw);scroll-snap-align:start}
 .effort thead,.runs thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}.effort,.effort tbody,.effort tr,.effort td,.effort tbody th,.runs,.runs tbody,.runs tr,.runs td{display:block}.effort td::before,.runs td::before{content:attr(data-label) ': ';font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}.effort tr,.runs tr{border-bottom:1px solid var(--tan);padding:8px 0}.effort td,.runs td{border-bottom:0;padding-top:2px;padding-bottom:2px}.paths{padding:16px 16px 8px}
 .people thead,.outcome thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}.people,.people tbody,.people tr,.people td,.people tbody th,.outcome,.outcome tbody,.outcome tr,.outcome td{display:block}.people tbody th{border-bottom:0;padding-bottom:0}.people td,.outcome td{border-bottom:0;padding-top:4px;padding-bottom:4px}.people td::before,.outcome td::before{content:attr(data-label) ': ';font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}.people tr,.outcome tr{border-bottom:1px solid var(--tan);padding:8px 0}.people tr:last-child,.outcome tr:last-child{border-bottom:0}.outcome td:nth-child(4){width:auto}.outcome td:nth-child(4) .shot{max-width:320px}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
@page{margin:14mm}@media print{body{background:#fff}main{max-width:none;padding:0}.top{margin-bottom:16px}section.part{margin-top:24px}.lb,nav.jump,.close{display:none!important}.issue,.screen,figure{break-inside:avoid}.row{flex-wrap:wrap;overflow:visible}a.open{cursor:auto}.open-text{display:none}}
</style></head><body>${maskHtml(body)}
<script>
// Enlarged screenshots are plain #links (they work without script). This adds: focus into the dialog, Escape to close, focus back to the link that opened it, and all sections open for print.
(function(){var opener=null;function lb(){var h=location.hash;return h.length>1&&/^#lb-/.test(h)?document.getElementById(h.slice(1)):null}
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a.open,a.open-text');if(a)opener=a});
window.addEventListener('hashchange',function(){var d=lb();if(d){var c=d.querySelector('.close');if(c)c.focus({preventScroll:true})}else if(opener){opener.focus({preventScroll:true});opener=null}});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){var d=lb();if(d){var c=d.querySelector('.close');if(c)location.hash=c.getAttribute('href')}}if(e.key==='Tab'){var d2=lb();if(d2){e.preventDefault();var c2=d2.querySelector('.close');if(c2)c2.focus()}}});
function reveal(){var h=location.hash;if(h.length<2)return;var t=document.getElementById(decodeURIComponent(h.slice(1)));for(var d=t&&t.closest&&t.closest('details');d;d=d.parentElement&&d.parentElement.closest('details'))d.open=true;if(t&&t.scrollIntoView&&!/^#lb-/.test(h))t.scrollIntoView()}
window.addEventListener('hashchange',reveal);reveal();
var was=[];window.addEventListener('beforeprint',function(){was=[].slice.call(document.querySelectorAll('details:not([open])'));was.forEach(function(d){d.open=true})});window.addEventListener('afterprint',function(){was.forEach(function(d){d.open=false})});})();
</script></body></html>`;
// The size shown in the appendix is the size of this very file (the text is the same length to within a few bytes).
const fmtSize = n => n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.round(n / 1e3) + ' KB';
const fileSize = Buffer.byteLength(html0.replace(SIZE, '0.0 MB'));
const html = html0.replace(SIZE, fmtSize(fileSize));
fs.writeFileSync(path.join(runDir, 'report.html'), html);
if (notSignedIn) console.log(`report: ${path.join(runDir, 'report.html')} (the session was not signed in; no issues listed)\n${signInAdvice}`);
else {
  console.log(`report: ${path.join(runDir, 'report.html')} (${issues.length} issues, ${fmtSize(Buffer.byteLength(html))}, ${images.size} pictures${usedModel ? '' : ', no model used'})`);
  if (signIn.mixed) console.log(`${signIn.stopped} of ${signIn.considered} runs stopped at a sign-in page and are left out. ${signInAdvice}`);
  if (!args.includes('--no-open') && openInBrowser(path.join(runDir, 'report.html'))) console.log('Opened the report in your browser.');
}
