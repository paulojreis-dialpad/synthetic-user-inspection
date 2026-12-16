// sw report RUN_FOLDER [--no-model] [--reuse] [--provider claude|codex]
// --reuse: skip the model steps and rebuild the page from the run's existing issues.json (for fast design iteration).
// Builds report.html: what this can't tell you, screens by size, issues in priority order, appendix.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { findCommand, openInBrowser } from './env.mjs';
import { pickProvider, modelFor, ask } from './providers.mjs';
import { collect, review, order, fromFlagsOnly, FLAGS } from './issues.mjs';
import { copyReview } from './copy-review.mjs';
import { presets, isPrivateHost } from './lib.mjs';

const args = process.argv.slice(2);
const runDir = path.resolve(args.find(a => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--provider') || '.');
const reuse = args.includes('--reuse');
const noModel = args.includes('--no-model') || reuse;
const pi = args.indexOf('--provider');
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const readYaml = f => { try { return YAML.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
const short = r => { r = String(r); const c = r.split(/[,;(]| - /)[0].trim(); return c.length > 45 ? c.slice(0, 45).replace(/\s+\S*$/, '') + '…' : c; };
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
const saved = reuse ? readJson(path.join(runDir, 'issues.json'), null) : null;
if (reuse && !saved?.issues) { console.error('--reuse needs an issues.json in the run folder (run sw report once without it).'); process.exit(1); }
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
if (!usedModel) issues = fromFlagsOnly(candidates);
const totalRuns = results.length;
order(issues, totalRuns);
const nPeople = new Set(results.map(r => r.pid)).size;
// 2b. Does the chosen screenshot actually show the issue? Look at the issue's screenshots together and keep the one that does; show none if none does.
const SHOT_SCHEMA = { type: 'object', additionalProperties: false, properties: { best: { type: 'integer' }, reason: { type: 'string' } }, required: ['best', 'reason'] };
if (provider && usedModel && !saved) {
  for (const i of issues) {
    const cands = [i.shotCandidate, ...(i.evidenceCandidates || [])].filter(c => c?.shot && fs.existsSync(path.join(runDir, c.shot)));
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
if (!saved) fs.writeFileSync(path.join(runDir, 'issues.json'), JSON.stringify({ issues: issues.map(({ evidenceCandidates, shotCandidate, ...i }) => ({ ...i, evidence: evidenceCandidates.map(c => c.id) })), dropped }, null, 1));

// 3. render
const images = new Map();   // file -> css variable name
const varFor = rel => { if (!rel) return null; if (!images.has(rel)) { const f = path.join(runDir, rel); if (!fs.existsSync(f)) return null; images.set(rel, '--i' + images.size); } return images.get(rel); };
const boxes = (cell) => (cell.flags || []).filter(f => f.box && f.box.y < cell.viewport.h && f.box.x < cell.viewport.w).slice(0, 12).map(f => `<span class="box" title="${esc(f.kind)}" style="left:${(f.box.x / cell.viewport.w * 100).toFixed(2)}%;top:${(f.box.y / cell.viewport.h * 100).toFixed(2)}%;width:${Math.min(100, f.box.w / cell.viewport.w * 100).toFixed(2)}%;height:${Math.min(100, f.box.h / cell.viewport.h * 100).toFixed(2)}%"></span>`).join('');
const shot = (rel, vp, extra = '', cls = 'shot', label = 'Screenshot') => { const v = varFor(rel); const ar = (vp?.w || 4) / (vp?.h || 3); return v ? `<div class="${cls}" role="img" aria-label="${esc(label)}" style="--ar:${ar.toFixed(4)};background-image:var(${v})">${extra}</div>` : ''; };
const order_ = Object.keys(presets.presets);
const screens = [...new Set(grid.map(c => c.screen))];
const sheet = screens.map((sc, si) => {
  const cells = grid.filter(c => c.screen === sc && !c.error).sort((a, b) => order_.indexOf(a.size) - order_.indexOf(b.size));
  const errs = grid.filter(c => c.screen === sc && c.error);
  return `<section class="screen"><h3>${esc(sc)}</h3><div class="row">${cells.map((c, k) => { const id = `${si}-${k}`; const nflags = new Set((c.flags || []).map(f => f.kind)).size; const lab = `${sc} at ${presets.presets[c.size]?.label || c.size}`;
    return `<figure id="f-${id}"><a class="open" href="#lb-${id}" aria-label="Enlarge: ${esc(lab)}">${shot('sweep/' + c.shot, c.viewport, boxes(c), 'shot thumb', 'Screenshot: ' + lab)}</a><figcaption>${esc(presets.presets[c.size]?.label || c.size)} <span class="dim">${c.viewport.w}x${c.viewport.h}${c.zoom && c.zoom !== 1 ? ', zoom ' + c.zoom : ''}</span><br>${nflags ? `<span class="warn">${nflags} kind${nflags > 1 ? 's' : ''} of flag</span>` : '<span class="ok">no flags</span>'}</figcaption></figure><div class="lb" id="lb-${id}" role="dialog" aria-modal="true" aria-label="${esc(lab)}"><a class="lb-bg" href="#f-${id}" tabindex="-1" aria-hidden="true"></a><div class="lb-in"><a class="close" href="#f-${id}">Close</a><p class="cap">${esc(lab)}</p>${shot('sweep/' + c.shot, c.viewport, boxes(c), 'shot big', 'Screenshot: ' + lab)}</div></div>`; }).join('')}</div>${errs.length ? `<p class="dim">Could not load at: ${errs.map(e => esc(e.size)).join(', ')}.</p>` : ''}</section>`;
}).join('');

const issueHtml = issues.map((i, n) => { const c = i.shotCandidate || {}; const vp = c.viewport || grid.find(g => g.shot === (c.shot || '').replace('sweep/', ''))?.viewport; const total = totalRuns;
  const lab = `Screenshot for issue ${n + 1}: ${i.title}`;
  const sh = c.shot ? shot(c.shot, vp || { w: 4, h: 3 }, c.box && vp ? boxes({ flags: [{ box: c.box }], viewport: vp }) : '', 'shot issue-shot', lab) : '';
  const big = c.shot ? `<div class="lb" id="ib-${n}" role="dialog" aria-modal="true" aria-label="${esc(lab)}"><a class="lb-bg" href="#issue-${n}" tabindex="-1" aria-hidden="true"></a><div class="lb-in"><a class="close" href="#issue-${n}">Close</a><p class="cap">Issue ${n + 1}: ${esc(i.title)}</p>${shot(c.shot, vp || { w: 4, h: 3 }, c.box && vp ? boxes({ flags: [{ box: c.box }], viewport: vp }) : '', 'shot big', lab)}</div></div>` : '';
  return `<article class="issue r${i.rank}" id="issue-${n}"><div class="num" aria-hidden="true">${n + 1}</div><div class="body">
  <p class="meta"><span class="tag t${i.rank}">${esc(i.band)}</span> ${i.foundBy.map(f => `<span class="tag">${esc(f)}</span>`).join(' ')}${i.theme && i.theme !== 'other' ? ` <span class="tag">${esc(i.theme)}</span>` : ''}</p>
  <h3>${esc(i.title)}</h3>
  <p class="counts dim">${[i.runsWith && total ? `${i.runsWith} of ${total} runs` : '', nPeople > 1 && i.personas?.length ? `${i.personas.length} of ${nPeople} synthetic personas: ${i.personas.map(x => esc(short(people.find(p => p.id === x)?.role || x))).join(', ')}` : '', i.sizes.length ? i.sizes.map(s => esc(presets.presets[s]?.label || s)).join(', ') : '', i.runsWith >= 2 && (i.routes || []).length === 1 ? `all began the same way (${esc(i.routes[0])}), so this counts as one cause` : ''].filter(Boolean).join(' &middot; ')}</p>
  <p class="what">${esc(i.what)}</p>
  ${i.noShot ? `<p class="dim">No saved screenshot clearly shows this (${esc(i.noShot)}).</p>` : ''}${sh ? `<a class="open shot-link" style="--ar:${((vp?.w || 4) / (vp?.h || 3)).toFixed(4)}" href="#ib-${n}" aria-label="Enlarge: ${esc(lab)}">${sh}</a>` : ''}
  <div class="notes"><p><b>Why it might matter.</b> ${esc(i.why)}</p>
  ${(i.alternative_explanations || []).length ? `<details class="alt"><summary>Other explanations (${i.alternative_explanations.length})</summary><ul>${i.alternative_explanations.map(a => `<li>${esc(a)}</li>`).join('')}</ul></details>` : ''}${i.demoted ? `<p class="dim">${esc(i.demoted)}</p>` : ''}</div>
  <p class="check"><b>Check with real users.</b> ${esc(i.question_for_people)}</p></div>${big}</article>`; }).join('');

const runsTable = results.length ? `<div class="scroll"><table><thead><tr><th>Persona</th><th>Size</th><th>Run</th><th>Outcome</th><th>Steps</th></tr></thead><tbody>${results.map(r => `<tr><td>${esc(r.pid)}</td><td>${esc(r.size)}</td><td>${r.r}</td><td>${esc(r.outcome)}</td><td>${r.steps ?? ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="dim">No walkthrough runs in this report.</p>';
for (const r of results) { if (r.outcome === 'error' && readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}).tool_stop_step == null) problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) ended with a tool error: ${r.error || 'see its run folder'}.`); if (r.outcome === 'blocked_by_check') problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) was stopped by a human check and was not completed.`); }
for (const r of results) { const rj = readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}); if (rj.blocked_navigations?.length) {
  const hosts = rj.blocked_navigations, local = hosts.filter(h => isPrivateHost(h) || !/^[\w.-]+$/.test(h));
  problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) tried to open ${hosts.join(', ')} and the tool blocked it, so what happened next says nothing about the app. ` + (local.length ? `${local.join(', ')} is on the local network or is not a web page; the tool blocks that unless the adapter lists the host by name in allowedHosts.` : `The adapter's allowedHosts did not include it; add it, or use ["*"] to follow links to any web site.`)); } }
for (const r of results) { if (readJson(path.join(runDir, 'runs', `${r.pid}__${r.size}__r${r.r}`, 'run.json'), {}).net_error) problems.push(`Persona ${r.pid} at ${r.size} (run #${r.r}) ended on a browser error page (a network failure), so it says nothing about the app.`); }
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
const onePerson = persona => `<p><b>${esc(persona.role)}</b><br>${esc(persona.context?.familiarity || '')}. ${esc(persona.context?.situation || '')}</p><p>Does not know: ${esc((persona.knowledge?.unknown || []).join(', ') || 'nothing listed')}. Knows: ${esc((persona.knowledge?.known || []).join(', ') || 'nothing listed')}.</p>${people.length > 1 ? '' : '<p class="dim">Everything about this persona is the test author\'s assumption, not data about real users.</p>'}`;
const personaHtml = people.length ? people.map(onePerson).join('<hr>') + '<p class="dim">Everything about these synthetic personas is the test author\'s assumption, not data about real users.</p>' : '<p class="dim">No persona (size and wording checks only).</p>';

// Lint: a screenshot that is almost blank (a loading splash, an empty page) is flagged, whatever picked it.
const thin = rel => { try { const b = fs.readFileSync(path.join(runDir, rel)); const w = b.readUInt32BE(16), h = b.readUInt32BE(20); return b.length / (w * h) < 0.012; } catch { return false; } };
const suspectCells = grid.filter(c => !c.error && (thin('sweep/' + c.shot) || ((c.controlNames || []).length < 3 && (c.text || '').length < 200)));
for (const c of suspectCells) problems.push(`The screenshot of "${c.screen}" at ${c.size} looks almost blank (a loading screen?); do not trust the flags or findings drawn from it.`);
for (const rel of images.keys()) if (!rel.startsWith('sweep/') && thin(rel)) problems.push(`A screenshot shown with an issue (${rel}) looks almost blank (a loading screen?).`);
const lintBanner = grid.length && suspectCells.length / grid.filter(c => !c.error).length > 0.5 ? '<div class="banner alert"><b>Check the screenshots before using this report.</b> More than half of the size-check screens look blank or like a loading screen.</div>' : '';
if (lintBanner) console.error('WARNING: more than half of the size-check screenshots look blank (loading screen?).');
const css = [...images.entries()].map(([rel, v]) => `${v}:url(data:image/png;base64,${fs.readFileSync(path.join(runDir, rel)).toString('base64')})`).join(';');
const title = esc(adapter?.start?.base || test.base || path.basename(runDir));
const bandCounts = []; for (const i of issues) { const last = bandCounts[bandCounts.length - 1]; if (last && last.band === i.band) last.n++; else bandCounts.push({ band: i.band, n: 1 }); }
const summary = issues.length ? `${issues.length} issue${issues.length > 1 ? 's' : ''}: ${bandCounts.map(b => `${b.n} ${esc(b.band.toLowerCase())}`).join(', ')}.` : '';
const peopleTable = (() => { const ps = [...new Set(results.map(r => r.pid))], sz = [...new Set(results.map(r => r.size))].sort((a, b) => order_.indexOf(a) - order_.indexOf(b)); const lab = { finished: 'claimed done', gave_up: 'gave up', budget: 'ran out of steps', false_finish: 'stopped early', error: 'tool error', blocked_by_check: 'human check' };
  return `<table class="people"><thead><tr><th scope="col">Persona</th>${sz.map(z => `<th scope="col">${esc(presets.presets[z]?.label || z)}</th>`).join('')}</tr></thead><tbody>${ps.map(pid => `<tr><th scope="row">${esc((r => r.length > 70 ? r.slice(0, 70).replace(/\s+\S*$/, '') + '…' : r)(people.find(x => x.id === pid)?.role || pid))}</th>${sz.map(z => { const rs = results.filter(r => r.pid === pid && r.size === z); return `<td data-label="${esc(presets.presets[z]?.label || z)}">${rs.length > 1 ? (() => { const by = {}; for (const r of rs) by[r.outcome] = (by[r.outcome] || 0) + 1; const mixed = Object.keys(by).length > 1; return Object.entries(by).map(([o, n]) => `${n} ${esc(lab[o] || o)}`).join(', ') + ` <span class="dim">(${rs.length} repeats)</span>` + (mixed ? ' <span class="tag">repeats disagreed</span>' : ''); })() : rs.length ? rs.map(r => esc(lab[r.outcome] || r.outcome) + (r.steps ? ` (${r.steps})` : '')).join(', ') : '<span class="dim">no run</span>'}</td>`; }).join('')}</tr>`).join('')}</tbody></table>`; })();
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Synthetic user inspection: ${title}</title>
<style>:root{${css}}
/* Dialpad DT9 tokens (colors, radii, type ramp). Season VF is used when installed; the file loads no fonts. */
:root{--deep-blue:#10022C;--purple:#7C52FF;--dark-purple:#1D0155;--ulp:#D3BCFF;--light-tan:#F8F7F6;--tan:#F2F0EE;--dark-tan:#CEC8C4;--ultra-dark:#81807F;--white:#fff;--yellow:#FFE89C;--light-yellow:#FFFAE5;--light-red:#FFF2F3;--dark-red:#93173A;--dark-yellow:#533204;--dark-green:#004F2E;--muted:rgba(16,2,44,.72);--font:'Season VF',ui-sans-serif,system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%;scroll-behavior:smooth}
body{font:500 16px/1.5 var(--font);letter-spacing:.01em;color:var(--deep-blue);margin:0;background:var(--light-tan);text-wrap:pretty}
main{max-width:1080px;margin:0 auto;padding:40px 24px 96px}
h1,h2,h3,th{font-weight:600}h1{font-size:32px;line-height:1.2;margin:0 0 8px;text-wrap:balance}
h2{font-size:20px;line-height:1.2;margin:0 0 8px;text-wrap:balance}h3{font-size:20px;line-height:1.25;margin:0 0 8px;text-wrap:balance;overflow-wrap:anywhere}
b,strong{font-weight:675}p{margin:0 0 8px}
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
.body{min-width:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,400px);column-gap:24px;align-content:start}
.body>*{grid-column:1}.body>.shot-link{grid-column:2;grid-row:1/span 5;align-self:start}
.meta{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 8px}.counts{font-size:12px;margin:0 0 8px}.what{font-size:16px;font-weight:600}
.tag{display:inline-block;font-size:12px;font-weight:700;line-height:20px;letter-spacing:.05em;text-transform:uppercase;border:1px solid var(--dark-tan);border-radius:8px;padding:0 8px;background:var(--tan)}
.tag.t0{background:var(--light-red);border-color:var(--dark-red);color:var(--dark-red)}.tag.t1{background:var(--yellow);border-color:var(--dark-yellow);color:var(--deep-blue)}.tag.t2{background:var(--ulp);border-color:var(--dark-purple);color:var(--deep-blue)}.tag.t3{background:var(--tan);color:var(--deep-blue)}
.notes{margin-top:8px}.notes p{max-width:75ch}
.check{border-left:4px solid var(--purple);padding:4px 0 4px 12px;margin:12px 0 0;max-width:75ch}
.cant,.banner,.lead,details p,details ul{max-width:75ch}details.alt{background:none;border:0;border-top:1px solid var(--tan);border-radius:0;padding:0;margin:8px 0;max-width:75ch}details.alt summary{font-size:16px;padding:8px 0}details.alt[open]>summary{border-bottom:0;margin-bottom:0}
.shot{position:relative;aspect-ratio:var(--ar);background-size:100% 100%;background-repeat:no-repeat;border:1px solid var(--dark-tan);border-radius:8px;background-color:var(--white);print-color-adjust:exact;-webkit-print-color-adjust:exact}
.issue-shot{width:100%}a.open.shot-link{width:min(100%,calc(380px*var(--ar)))}
a.open{display:block;width:fit-content;max-width:100%;text-decoration:none;border-radius:8px;cursor:zoom-in}a.open:hover .shot{border-color:var(--deep-blue)}
.box{position:absolute;border:2px solid var(--dark-red);background:rgba(147,23,58,.12);border-radius:2px;box-shadow:0 0 0 1px var(--white)}
.screen{background:var(--white);border:1px solid var(--tan);border-radius:16px;padding:16px;margin:0 0 16px}.screen h3{font-size:16px}
.row{display:flex;gap:16px;overflow-x:auto;padding:4px 2px 12px;align-items:flex-start}figure{margin:0;flex:none}figcaption{font-size:12px;margin-top:8px}.thumb{height:176px}
.lb{display:none;position:fixed;inset:0;background:rgba(16,2,44,.88);z-index:9;align-items:center;justify-content:center}.lb:target{display:flex}
.cap{color:var(--white);margin:0;align-self:flex-start;font-weight:600}.lb-bg{position:absolute;inset:0;cursor:zoom-out}.lb-in{position:relative;display:flex;flex-direction:column;align-items:center;gap:12px;max-width:94vw}
.close{background:var(--light-tan);color:var(--deep-blue);font-weight:600;font-size:16px;text-decoration:none;border-radius:8px;padding:8px 16px;align-self:flex-end}
.lb :focus-visible{outline-color:var(--ulp)}.big{width:min(94vw,calc(80vh*var(--ar)),1400px)}
.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--tan);padding:8px 12px;text-align:left;font-size:16px;vertical-align:top}th{font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}
.people{background:var(--white);border:1px solid var(--tan);border-radius:16px;border-collapse:separate;border-spacing:0;overflow:hidden}.people tbody th{font-size:16px;font-weight:600;text-transform:none;letter-spacing:.01em}.people tr:last-child>*{border-bottom:0}
details{background:var(--white);border:1px solid var(--tan);border-radius:12px;padding:0 16px;margin:8px 0}summary{cursor:pointer;font-weight:600;padding:12px 0}details[open]>summary{border-bottom:1px solid var(--tan);margin-bottom:12px}details>:last-child{margin-bottom:12px}
ul{margin:0 0 8px;padding-left:20px}hr{border:0;border-top:1px solid var(--tan);margin:12px 0}
@media (max-width:860px){.body{display:block}.body>.shot-link{margin:8px 0}a.open.shot-link{width:min(100%,calc(280px*var(--ar)))}}
@media (max-width:640px){main{padding:24px 16px 64px}h1{font-size:24px}.issue{grid-template-columns:minmax(0,1fr);gap:8px;padding:16px}.num{display:block;width:auto;height:auto;justify-self:start;padding:0 8px;font-size:12px;font-weight:700;line-height:20px;letter-spacing:.05em}.num::before{content:'Issue '}
 .people thead{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}.people,.people tbody,.people tr,.people td,.people tbody th{display:block}.people tbody th{border-bottom:0;padding-bottom:0}.people td{border-bottom:0;padding-top:4px;padding-bottom:4px}.people td::before{content:attr(data-label) ': ';font-size:12px;font-weight:700;text-transform:uppercase;letter-spacing:.05em}.people tr{border-bottom:1px solid var(--tan);padding:8px 0}.people tr:last-child{border-bottom:0}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}}
@page{margin:14mm}@media print{body{background:#fff}main{max-width:none;padding:0}.top{margin-bottom:16px}section.part{margin-top:24px}.lb,nav.jump,.close{display:none!important}.issue,.screen,figure{break-inside:avoid}.row{flex-wrap:wrap;overflow:visible}a.open{cursor:auto}}
</style></head><body><main>
<header class="top"><p class="eyebrow">Hypotheses for a designer</p><h1>Synthetic user inspection</h1><div class="sub">${title} &middot; ${esc(new Date().toISOString().slice(0, 10))} &middot; checks: ${esc(checks.join(', '))}</div>
<div class="banner"><b>Hypotheses for a designer to review. Not test results.</b> Made by synthetic personas (a language model role-playing the personas described) and automatic checks. No real users were involved.</div>
${lintBanner}<div class="cant"><b>What this can't tell you.</b> Whether real users are confused, how they feel, or what their real context is, and nothing about anyone unlike the persona described. A run that goes smoothly says little, because the model already knows a lot about products and words. A stumble is a hypothesis to check with real users, not a finding.</div>
<nav class="jump" aria-label="Sections"><a href="#issues">Issues</a>${results.length ? '<a href="#people">How the synthetic personas fared</a>' : ''}<a href="#screens">Screens by size</a><a href="#appendix">Appendix</a></nav></header>
<section class="part" id="issues"><h2>Issues, most important first</h2><p class="lead dim">Order: ${['persona did not complete the task', 'repeated across personas, runs or sizes', 'may cause confusion or hesitation', 'cosmetic'].join(', then ')}. No scores and no pass or fail; where something is counted, it is a count of runs, not a rate.${summary ? ' ' + summary : ''}</p>
<div class="issues">${issueHtml || '<p>No issues were found by these checks. That does not mean there are none.</p>'}</div></section>
${results.length ? `<section class="part" id="people"><h2>How the synthetic personas fared</h2><p class="lead dim">Outcome of each simulated walkthrough, by persona and window size, with the number of steps taken in brackets. "Claimed done" means the synthetic persona said it had finished; it does not mean it had. A count of runs, not a rate. Where a persona was repeated at the same size, the repeats come from the same description, so they show how consistent the result is, not how many real users would behave this way.</p>${peopleTable}</section>` : ''}
<section class="part" id="screens"><h2>Screens by size</h2><p class="lead dim">Red boxes mark what the checks flagged. Select a screen to enlarge it.</p>${sheet || '<p class="dim">No screens captured.</p>'}</section>
<section class="part" id="appendix"><h2>Appendix</h2><details open><summary>The synthetic personas</summary>${personaHtml}</details>
<details><summary>Runs</summary>${runsTable}<p class="dim">${firstRun ? `Model command: ${esc(firstRun.provider)}${firstRun.model ? ', model ' + esc(firstRun.model) : ''}. ` : ''}${cost ? `Cost about $${cost.toFixed(2)} of plan usage. ` : ''}${provider ? `Merging and wording review: ${esc(provider)}.` : ''}</p></details>
<details><summary>Banners and pop-ups cleared first (${clears.size})</summary>${clearsHtml}</details>
<details ${problems.length ? 'open' : ''}><summary>Problems with the tool itself (${problems.length})</summary>${problems.length ? '<ul>' + problems.map(p => `<li>${esc(p)}</li>`).join('') + '</ul>' : '<p class="dim">None recorded.</p>'}</details>
<details><summary>Findings dropped during review (${dropped.length})</summary>${dropped.length ? '<ul>' + dropped.map(d => `<li>${esc(d.id)}: ${esc(d.reason)}</li>`).join('') + '</ul>' : '<p class="dim">None.</p>'}</details></section>
</main>
<script>
// Enlarged screenshots are plain #links (they work without script). This adds: focus into the dialog, Escape to close, focus back to the link that opened it, and all sections open for print.
(function(){var opener=null;function lb(){var h=location.hash;return h.length>1&&/^#(lb|ib)-/.test(h)?document.getElementById(h.slice(1)):null}
document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a.open');if(a)opener=a});
window.addEventListener('hashchange',function(){var d=lb();if(d){var c=d.querySelector('.close');if(c)c.focus({preventScroll:true})}else if(opener){opener.focus({preventScroll:true});opener=null}});
document.addEventListener('keydown',function(e){if(e.key==='Escape'){var d=lb();if(d){var c=d.querySelector('.close');if(c)location.hash=c.getAttribute('href')}}if(e.key==='Tab'){var d2=lb();if(d2){e.preventDefault();var c2=d2.querySelector('.close');if(c2)c2.focus()}}});
var was=[];window.addEventListener('beforeprint',function(){was=[].slice.call(document.querySelectorAll('details:not([open])'));was.forEach(function(d){d.open=true})});window.addEventListener('afterprint',function(){was.forEach(function(d){d.open=false})});})();
</script></body></html>`;
fs.writeFileSync(path.join(runDir, 'report.html'), html);
console.log(`report: ${path.join(runDir, 'report.html')} (${issues.length} issues, ${(html.length / 1e6).toFixed(1)} MB${usedModel ? '' : ', no model used'})`);
if (!args.includes('--no-open') && openInBrowser(path.join(runDir, 'report.html'))) console.log('Opened the report in your browser.');
