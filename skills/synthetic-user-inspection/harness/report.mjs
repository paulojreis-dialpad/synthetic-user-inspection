// sw report RUN_FOLDER [--no-model] [--provider claude|codex]
// Builds report.html: what this can't tell you, screens by size, issues in priority order, appendix.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { findCommand } from './env.mjs';
import { pickProvider, modelFor, ask } from './providers.mjs';
import { collect, review, order, fromFlagsOnly, FLAGS } from './issues.mjs';
import { copyReview } from './copy-review.mjs';
import { presets, isPrivateHost } from './lib.mjs';

const args = process.argv.slice(2);
const runDir = path.resolve(args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--provider') || '.');
const noModel = args.includes('--no-model');
const pi = args.indexOf('--provider');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readYaml = f => { try { return YAML.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const test = readYaml(path.join(runDir, 'inputs/test.yaml'))?.test || {};
const people = (() => { try { return fs.readdirSync(path.join(runDir, 'inputs')).filter(f => /^persona.*\.ya?ml$/.test(f)).sort().map(f => readYaml(path.join(runDir, 'inputs', f))?.persona).filter(Boolean); } catch { return []; } })();
const persona = people[0] || null;
const adapter = readYaml(path.join(runDir, 'inputs/adapter.yaml'))?.adapter || null;
const checks = test.checks || ['sizes', 'copy', 'walkthrough'];
const results = readJson(path.join(runDir, 'results.json'), []);
const grid = readJson(path.join(runDir, 'sweep/size-grid.json'), []);
const problems = [];   // about the tool, not the app

let provider = null;
if (!noModel && (checks.includes('copy') || results.length)) { try { provider = pickProvider(pi > -1 ? args[pi + 1] : test.provider); } catch (e) { problems.push(`No model command was available (${e.message}), so wording review and issue merging were skipped.`); } }

// 1. wording review (model, no persona)
if (provider && checks.includes('copy') && grid.length && !fs.existsSync(path.join(runDir, 'copy.json'))) {
  try { await copyReview(runDir, { provider, model: modelFor(provider, test.model, 'review'), unknown: [...new Set(people.flatMap(p => p.knowledge?.unknown || []))] }); }
  catch (e) { problems.push('The wording review failed: ' + e.message); }
}

// 2. candidates, then merge and prune
const candidates = collect(runDir);
if (candidates.cut) problems.push(`${candidates.cut} minor stumbles were left out before merging (at most 5 per run are kept).`);
const byId = Object.fromEntries(candidates.map(c => [c.id, c]));
let issues = [], dropped = [], usedModel = false;
if (provider && candidates.length) {
  try {
    const r = await review(runDir, candidates, { provider, model: modelFor(provider, test.model, 'review') });
    usedModel = true; dropped = r.dropped || [];
    issues = (r.issues || []).map(i => { const ev = (i.evidence || []).map(id => byId[id]).filter(Boolean); return { ...i, evidenceCandidates: ev, shotCandidate: byId[i.screenshot_from] || ev.find(e => e.shot) || ev[0] }; }).filter(i => i.evidenceCandidates.length);
  } catch (e) { problems.push('Merging the findings with a model failed (' + e.message + '); showing the raw code findings instead.'); }
}
if (!usedModel) issues = fromFlagsOnly(candidates);
const totalRuns = results.length;
order(issues, totalRuns);
const nPeople = new Set(results.map(r => r.pid)).size;
// 2b. Does the chosen screenshot actually show the issue? Look at the issue's screenshots together and keep the one that does; show none if none does.
const SHOT_SCHEMA = { type: 'object', additionalProperties: false, properties: { best: { type: 'integer' }, reason: { type: 'string' } }, required: ['best', 'reason'] };
if (provider && usedModel) {
  for (const i of issues) {
    const cands = [i.shotCandidate, ...(i.evidenceCandidates || [])].filter(c => c?.shot && fs.existsSync(path.join(runDir, c.shot)));
    const uniq = [...new Map(cands.map(c => [c.shot, c])).values()].slice(0, 5);
    if (!uniq.length) continue;
    try {
      const r = await ask({ provider, model: modelFor(provider, test.model, 'review'), cwd: runDir, schema: SHOT_SCHEMA, images: uniq.map(c => c.shot),
        system: 'You check that a screenshot shown in a design report really illustrates the finding it sits under.',
        prompt: `Finding: "${i.title}". ${i.what}\n\nThe ${uniq.length} attached screenshots are numbered 1 to ${uniq.length} in the order given. Which ONE shows this finding best, so that a designer looking only at it would see what the text describes? Answer 0 if none of them shows it (for example a loading splash, a blank or unrelated screen, or a screen where the thing described is not visible). Do not choose a screenshot just because it is the nearest.` });
      const b = Number(r.data.best);
      if (b >= 1 && b <= uniq.length) i.shotCandidate = uniq[b - 1];
      else { i.shotCandidate = { id: 'none' }; i.noShot = r.data.reason; }
    } catch (e) { problems.push(`Checking the screenshot for "${i.title}" failed (${e.message}); the first one is shown unchecked.`); }
  }
}
fs.writeFileSync(path.join(runDir, 'issues.json'), JSON.stringify({ issues: issues.map(({ evidenceCandidates, shotCandidate, ...i }) => ({ ...i, evidence: evidenceCandidates.map(c => c.id) })), dropped }, null, 1));

// 3. render
const images = new Map();   // file -> css variable name
const varFor = rel => { if (!rel) return null; if (!images.has(rel)) { const f = path.join(runDir, rel); if (!fs.existsSync(f)) return null; images.set(rel, '--i' + images.size); } return images.get(rel); };
const boxes = (cell) => (cell.flags || []).filter(f => f.box && f.box.y < cell.viewport.h && f.box.x < cell.viewport.w).slice(0, 12).map(f => `<span class="box" title="${esc(f.kind)}" style="left:${(f.box.x / cell.viewport.w * 100).toFixed(2)}%;top:${(f.box.y / cell.viewport.h * 100).toFixed(2)}%;width:${Math.min(100, f.box.w / cell.viewport.w * 100).toFixed(2)}%;height:${Math.min(100, f.box.h / cell.viewport.h * 100).toFixed(2)}%"></span>`).join('');
const shot = (rel, vp, extra = '', cls = 'shot') => { const v = varFor(rel); return v ? `<div class="${cls}" role="img" aria-label="Screenshot" style="aspect-ratio:${vp?.w || 4}/${vp?.h || 3};${cls.includes('issue-shot') ? `width:min(100%,${Math.round(300 * (vp?.w || 4) / (vp?.h || 3))}px);` : ''}background-image:var(${v})">${extra}</div>` : ''; };
const order_ = Object.keys(presets.presets);
const screens = [...new Set(grid.map(c => c.screen))];
const sheet = screens.map(sc => {
  const cells = grid.filter(c => c.screen === sc && !c.error).sort((a, b) => order_.indexOf(a.size) - order_.indexOf(b.size));
  const errs = grid.filter(c => c.screen === sc && c.error);
  return `<section class="screen"><h3>${esc(sc)}</h3><div class="row">${cells.map((c, k) => { const id = `lb-${esc(sc)}-${k}`; const nflags = new Set((c.flags || []).map(f => f.kind)).size;
    return `<figure><a href="#${id}">${shot('sweep/' + c.shot, c.viewport, boxes(c), 'shot thumb')}</a><figcaption>${esc(presets.presets[c.size]?.label || c.size)} <span class="dim">${c.viewport.w}x${c.viewport.h}${c.zoom && c.zoom !== 1 ? ', zoom ' + c.zoom : ''}</span><br>${nflags ? `<span class="warn">${nflags} kind${nflags > 1 ? 's' : ''} of flag</span>` : '<span class="ok">no flags</span>'}</figcaption></figure><div class="lb" id="${id}"><a class="close" href="#">Close</a>${shot('sweep/' + c.shot, c.viewport, boxes(c), 'shot big')}</div>`; }).join('')}</div>${errs.length ? `<p class="dim">Could not load at: ${errs.map(e => esc(e.size)).join(', ')}.</p>` : ''}</section>`;
}).join('');

const issueHtml = issues.map((i, n) => { const c = i.shotCandidate || {}; const vp = c.viewport || grid.find(g => g.shot === (c.shot || '').replace('sweep/', ''))?.viewport; const total = totalRuns;
  return `<article class="issue r${i.rank}"><div class="num">${n + 1}</div><div class="body">
  <h3>${esc(i.title)}</h3>
  <p class="meta"><span class="tag t${i.rank}">${esc(i.band)}</span> ${i.foundBy.map(f => `<span class="tag">${esc(f)}</span>`).join(' ')}${i.runsWith && total ? ` <span class="dim">${i.runsWith} of ${total} runs</span>` : ''}${nPeople > 1 && i.personas?.length ? ` <span class="dim">${i.personas.length} of ${nPeople} people: ${i.personas.map(esc).join(', ')}</span>` : ''}${i.sizes.length ? ` <span class="dim">${i.sizes.map(s => esc(presets.presets[s]?.label || s)).join(', ')}</span>` : ''}</p>
  <p>${esc(i.what)}</p>
  ${i.noShot ? `<p class="dim">No saved screenshot clearly shows this (${esc(i.noShot)}).</p>` : ''}${c.shot ? shot(c.shot, vp || { w: 4, h: 3 }, c.box && vp ? boxes({ flags: [{ box: c.box }], viewport: vp }) : '', 'shot issue-shot') : ''}
  <p><b>Why it might matter.</b> ${esc(i.why)}</p>
  ${(i.alternative_explanations || []).length ? `<p><b>Other explanations.</b> ${(i.alternative_explanations).map(esc).join(' ')}</p>` : ''}${i.demoted ? `<p class="dim">${esc(i.demoted)}</p>` : ''}
  <p class="check"><b>Check with people.</b> ${esc(i.question_for_people)}</p></div></article>`; }).join('');

const runsTable = results.length ? `<table><tr><th>Person</th><th>Size</th><th>Run</th><th>Outcome</th><th>Steps</th></tr>${results.map(r => `<tr><td>${esc(r.pid)}</td><td>${esc(r.size)}</td><td>${r.r}</td><td>${esc(r.outcome)}</td><td>${r.steps ?? ''}</td></tr>`).join('')}</table>` : '<p class="dim">No walkthrough runs in this report.</p>';
for (const r of results) { if (r.outcome === 'error' && readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}).tool_stop_step == null) problems.push(`Run ${r.pid} at ${r.size} (#${r.r}) ended with a tool error: ${r.error || 'see its run folder'}.`); if (r.outcome === 'blocked_by_check') problems.push(`Run ${r.pid} at ${r.size} (#${r.r}) was stopped by a human check and was not completed.`); }
for (const r of results) { const rj = readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}); if (rj.blocked_navigations?.length) {
  const hosts = rj.blocked_navigations, local = hosts.filter(h => isPrivateHost(h) || !/^[\w.-]+$/.test(h));
  problems.push(`Run ${r.pid} at ${r.size} (#${r.r}) tried to open ${hosts.join(', ')} and the tool blocked it, so what happened next says nothing about the app. ` + (local.length ? `${local.join(', ')} is on the local network or is not a web page; the tool blocks that unless the adapter lists the host by name in allowedHosts.` : `The adapter's allowedHosts did not include it; add it, or use ["*"] to follow links to any web site.`)); } }
for (const r of results) { if (readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}).net_error) problems.push(`Run ${r.pid} at ${r.size} (#${r.r}) ended on a browser error page (a network failure), so it says nothing about the app.`); }
for (const c of grid.filter(c => c.error)) problems.push(`Screen "${c.screen}" could not be loaded at ${c.size}: ${c.error}.`);
for (const sz of [...new Set(results.map(r => r.size))]) { const want = presets.presets[sz]; const rj = results.filter(r => r.size === sz).map(r => readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {})).find(x => x.window); if (want && rj && (Math.abs(rj.window.w - want.width) > want.width * 0.05 || Math.abs(rj.window.h - want.height) > want.height * 0.15)) problems.push(`Size "${sz}" was meant to be ${want.width}x${want.height} but the browser window was ${rj.window.w}x${rj.window.h}, so its results describe that window instead.`); }
const firstRun = results.map(r => readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), null)).find(Boolean);
const cost = results.reduce((a, r) => a + (r.cost_usd || 0), 0);
// Banners and pop-ups the tool cleared before looking, so the screens above are shown without them.
const clears = new Map();
const addClear = d => { const k = `${d.kind}: ${d.label}`; clears.set(k, (clears.get(k) || 0) + 1); };
for (const c of grid) (c.dismissed || []).forEach(addClear);
for (const r of results) for (const st of readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'steps.json'), [])) (st.dismissed || []).forEach(addClear);
const clearsHtml = clears.size ? '<ul>' + [...clears.entries()].map(([k, n]) => `<li>${esc(k)}, clicked ${n} time${n > 1 ? 's' : ''}</li>`).join('') + '</ul><p class="dim">Cookie banners get "reject" or "necessary only" where offered, otherwise "accept". These were cleared automatically so they would not block the checks; a banner that covers the page is a design question in its own right.</p>' : '<p class="dim">None.</p>';
const onePerson = persona => `<p><b>${esc(persona.role)}</b><br>${esc(persona.context?.familiarity || '')}. ${esc(persona.context?.situation || '')}</p><p>Does not know: ${esc((persona.knowledge?.unknown || []).join(', ') || 'nothing listed')}. Knows: ${esc((persona.knowledge?.known || []).join(', ') || 'nothing listed')}.</p><p class="dim">Everything about this person is the test author's assumption, not data about real people.</p>`;
const personaHtml = people.length ? people.map(onePerson).join('<hr>') + '<p class="dim">Everything about these people is the test author\'s assumption, not data about real users.</p>' : '<p class="dim">No persona (size and wording checks only).</p>';

// Lint: a screenshot that is almost blank (a loading splash, an empty page) is flagged, whatever picked it.
const thin = rel => { try { const b = fs.readFileSync(path.join(runDir, rel)); const w = b.readUInt32BE(16), h = b.readUInt32BE(20); return b.length / (w * h) < 0.012; } catch { return false; } };
const suspectCells = grid.filter(c => !c.error && (thin('sweep/' + c.shot) || ((c.controlNames || []).length < 3 && (c.text || '').length < 200)));
for (const c of suspectCells) problems.push(`The screenshot of "${c.screen}" at ${c.size} looks almost blank (a loading screen?); do not trust the flags or findings drawn from it.`);
for (const rel of images.keys()) if (!rel.startsWith('sweep/') && thin(rel)) problems.push(`A screenshot shown with an issue (${rel}) looks almost blank (a loading screen?).`);
const lintBanner = grid.length && suspectCells.length / grid.filter(c => !c.error).length > 0.5 ? '<div class="banner" style="background:#fde2e2;border-color:#e59a9a"><b>Check the screenshots before using this report.</b> More than half of the size-check screens look blank or like a loading screen.</div>' : '';
if (lintBanner) console.error('WARNING: more than half of the size-check screenshots look blank (loading screen?).');
const css = [...images.entries()].map(([rel, v]) => `${v}:url(data:image/png;base64,${fs.readFileSync(path.join(runDir, rel)).toString('base64')})`).join(';');
const title = esc(adapter?.start?.base || test.base || path.basename(runDir));
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic user inspection: ${title}</title>
<style>:root{${css}}
*{box-sizing:border-box}body{font:15px/1.5 system-ui,sans-serif;color:#1c1c1e;margin:0;background:#f6f6f4}main{max-width:1000px;margin:0 auto;padding:24px 20px 80px}
h1{font-size:24px;margin:0 0 4px}h2{font-size:19px;margin:36px 0 12px;padding-top:12px;border-top:1px solid #ddd}h3{font-size:16px;margin:0 0 6px}
.banner{background:#fff4d6;border:1px solid #e5c96b;border-radius:8px;padding:10px 14px;margin:14px 0}.cant{background:#fff;border:1px solid #ddd;border-left:4px solid #888;border-radius:6px;padding:10px 14px}
.dim{color:#666}.ok{color:#2a7a3b}.warn{color:#a15c00}.row{display:flex;gap:16px;overflow-x:auto;padding:6px 2px 10px;align-items:flex-start}figure{margin:0;flex:none}figcaption{font-size:12px;margin-top:4px}
.shot{position:relative;background-size:100% 100%;background-repeat:no-repeat;border:1px solid #bbb;border-radius:4px;background-color:#fff}.thumb{height:200px}.issue-shot{margin:8px 0}.big{width:min(94vw,1300px);max-height:90vh}
.box{position:absolute;border:2px solid #d92b2b;background:rgba(217,43,43,.12);border-radius:2px}
.lb{display:none;position:fixed;inset:0;background:rgba(0,0,0,.8);z-index:9;align-items:center;justify-content:center;flex-direction:column}.lb:target{display:flex}.close{color:#fff;margin-bottom:8px}
.issue{display:flex;gap:14px;background:#fff;border:1px solid #ddd;border-radius:8px;padding:14px;margin:12px 0}.num{font-size:20px;font-weight:700;color:#999;min-width:28px}.body{flex:1;min-width:0}.body p{margin:6px 0}
.tag{display:inline-block;font-size:12px;border:1px solid #ccc;border-radius:10px;padding:0 8px;background:#f4f4f4}.t0{background:#fde2e2;border-color:#e59a9a}.t1{background:#ffe9cf;border-color:#e5b97a}.t2{background:#fff6cc;border-color:#e0d078}.t3{background:#eef2f6}
.check{background:#eef6ff;border-radius:6px;padding:6px 10px}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:5px 8px;text-align:left;font-size:14px}details{margin:8px 0}
</style></head><body><main>
<h1>Synthetic user inspection</h1><div class="dim">${title} &middot; ${esc(new Date().toISOString().slice(0, 10))} &middot; checks: ${esc(checks.join(', '))}</div>
<div class="banner"><b>Hypotheses for a designer to review. Not test results.</b> Made by a simulated person and automatic checks, with no real people involved.</div>
${lintBanner}<div class="cant"><b>What this can't tell you.</b> Whether real people are confused, how they feel, or what their real context is, and nothing about anyone unlike the person described. A run that goes smoothly proves little, because the model already knows a lot about products and words. A stumble is a hint worth checking, not a finding.</div>
${results.length ? `<h2>Who got through</h2><p class="dim">Outcome of each simulated walkthrough, by person and window size. A count of runs, not a rate.</p>${(() => { const ps = [...new Set(results.map(r => r.pid))], sz = [...new Set(results.map(r => r.size))].sort((a, b) => order_.indexOf(a) - order_.indexOf(b)); const lab = { finished: 'claimed done', gave_up: 'gave up', budget: 'ran out of steps', false_finish: 'stopped early', error: 'tool error', blocked_by_check: 'human check' };
  return `<table><tr><th></th>${sz.map(z => `<th>${esc(presets.presets[z]?.label || z)}</th>`).join('')}</tr>${ps.map(pid => `<tr><td>${esc(people.find(x => x.id === pid)?.role?.slice(0, 60) || pid)}</td>${sz.map(z => { const rs = results.filter(r => r.pid === pid && r.size === z); return `<td>${rs.length ? rs.map(r => esc(lab[r.outcome] || r.outcome) + (r.steps ? ` (${r.steps})` : '')).join(', ') : ''}</td>`; }).join('')}</tr>`).join('')}</table>`; })()}` : ''}
<h2>Screens by size</h2><p class="dim">Red boxes mark what the checks flagged. Click a screen to enlarge it.</p>${sheet || '<p class="dim">No screens captured.</p>'}
<h2>Issues, most important first</h2><p class="dim">Order: ${['stops the task', 'repeated across runs or sizes', 'causes confusion or hesitation', 'cosmetic'].join(', then ')}. No scores and no pass or fail; where something is counted, it is a count of runs, not a rate.</p>
${issueHtml || '<p>No issues were found by these checks. That does not mean there are none.</p>'}
<h2>Appendix</h2><details open><summary>The person</summary>${personaHtml}</details>
<details><summary>Runs</summary>${runsTable}<p class="dim">${firstRun ? `Model command: ${esc(firstRun.provider)}${firstRun.model ? ', model ' + esc(firstRun.model) : ''}. ` : ''}${cost ? `Cost about $${cost.toFixed(2)} of plan usage. ` : ''}${provider ? `Merging and wording review: ${esc(provider)}.` : ''}</p></details>
<details><summary>Banners and pop-ups cleared first (${clears.size})</summary>${clearsHtml}</details>
<details ${problems.length ? 'open' : ''}><summary>Problems with the tool itself (${problems.length})</summary>${problems.length ? '<ul>' + problems.map(p => `<li>${esc(p)}</li>`).join('') + '</ul>' : '<p class="dim">None recorded.</p>'}</details>
<details><summary>Findings dropped during review (${dropped.length})</summary>${dropped.length ? '<ul>' + dropped.map(d => `<li>${esc(d.id)}: ${esc(d.reason)}</li>`).join('') + '</ul>' : '<p class="dim">None.</p>'}</details>
</main></body></html>`;
fs.writeFileSync(path.join(runDir, 'report.html'), html);
console.log(`report: ${path.join(runDir, 'report.html')} (${issues.length} issues, ${(html.length / 1e6).toFixed(1)} MB${usedModel ? '' : ', no model used'})`);
