// Pure helpers for report.mjs: no file access, no model, no side effects (so tests/report2.mjs can load them).
// Personas, paths through a site, steps and time, distinct page-check flags, window sizes, goal wording.

// ---- personas ----
const norm = s => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const body = p => { const { id, pf, evidence, ...rest } = p || {}; return JSON.stringify(rest); };
// How alike the personas are. `distinct` is false when there is one persona or when all role texts are the same,
// so counts must be written as "N of M runs" and nothing may be ranked by persona count.
export function personaInfo(people = []) {
  const ps = people.filter(Boolean), n = ps.length;
  const sameRole = n > 1 && ps.every(p => norm(p.role) === norm(ps[0].role));
  const sameAll = n > 1 && ps.every(p => body(p) === body(ps[0]));
  return { n, sameRole, sameAll, distinct: n > 1 && !sameRole, ids: ps.map(p => p.id), role: ps[0]?.role || '' };
}
// "These 3 personas have the same role text, so this is one persona repeated 12 times." (empty when the personas differ)
export function samenessNote(info, nRuns) {
  if (!info.sameRole) return '';
  const base = `These ${info.n} personas have the same role text, so this is one persona repeated ${nRuns} time${nRuns === 1 ? '' : 's'}.`;
  return info.sameAll ? `${base} Only the id differs between them.` : `${base} They differ only in other details of their description.`;
}
// Groups personas whose descriptions are identical apart from the id: [{ ids: [...], persona }]
export function personaGroups(people = []) {
  const by = new Map(); for (const p of people.filter(Boolean)) { const k = norm(p.role) + '|' + body(p); if (!by.has(k)) by.set(k, { ids: [], persona: p }); by.get(k).ids.push(p.id); }
  return [...by.values()];
}

// ---- paths ----
const trunc = (t, n) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
const parse = u => { try { return new URL(u, 'http://x.invalid'); } catch { return null; } };
// What kind of page a url is, in a word or two: home, search results, article, section, or the last part of the address.
export function pageKind(u) {
  const x = parse(u); if (!x) return 'page';
  const p = decodeURIComponent(x.pathname).replace(/\/+$/, ''), segs = p.split('/').filter(Boolean);
  if (!segs.length || (segs.length <= 2 && segs.every(s => /^(hc|[a-z]{2}(-[a-z]{2})?)$/i.test(s)))) return 'home';
  if (/(^|\/)(search|results?|query)(\/|$)/i.test(p) || x.searchParams.has('query') || x.searchParams.has('q')) return 'search results';
  if (/\/(articles?|docs?|posts?|kb|knowledge[-_ ]?base)\//i.test(p)) return 'article';
  if (/\/(sections?|categories|category|topics?|collections?)\//i.test(p)) return 'section page';
  return trunc(segs[segs.length - 1].replace(/^\d+-/, '').replace(/[-_+]+/g, ' '), 24) || 'page';
}
const failed = s => /timeout|timed out|^could not|no control on the screen matched|nothing visible matched|greyed out/i.test(String(s.result || ''));
const isSearchBox = t => t && ((t.tag === 'input' && (t.type === 'search' || /search/i.test(t.role || '') || /^search/i.test(t.name || ''))) || /^(searchbox|combobox)$/i.test(t.role || ''));
const isSuggestion = t => t && (/^suggest/i.test(t.name || '') || /autocomplete/i.test(t.tag || ''));
// One short label for one step. `after` is the url of the page the step led to (the next step's page, or where the run ended).
export function stepLabel(s, after) {
  const t = s.target && typeof s.target === 'object' ? s.target : null, bad = failed(s) ? ' (did not work)' : '';
  switch (s.action) {
    case 'done': return `done on ${pageKind(s.url)}`;
    case 'give_up': return `gave up on ${pageKind(s.url)}`;
    case 'type': return (isSearchBox(t) ? 'typed query' : 'typed text') + bad;
    case 'press_enter': return 'Enter' + bad;
    case 'scroll_down': case 'scroll_up': case 'scroll': return 'scroll';
    case 'hover': return 'hover' + bad;
    case 'drag': return 'drag' + bad;
    case 'select': return 'chose an option' + bad;
    case 'click': {
      if (isSearchBox(t)) return 'search box' + bad;
      if (isSuggestion(t)) return 'suggestion' + bad;
      const from = pageKind(s.url), to = after ? pageKind(after) : null, name = trunc(t?.name || '', 28);
      if (to && to !== from) return `link to ${to}${bad}`;
      return (name ? `link “${name}”` : 'link') + bad;
    }
    default: return String(s.action || 'step') + bad;
  }
}
// The labels of a whole run: the page it started on, then each step. `finalUrl` is where the run ended.
export function pathLabels(steps = [], finalUrl = '') {
  if (!steps.length) return [];
  const out = [pageKind(steps[0].url)];
  steps.forEach((s, k) => out.push(stepLabel(s, steps[k + 1]?.url || finalUrl)));
  return out;
}
export const median = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
export const spread = a => { const v = a.filter(Number.isFinite); return v.length ? { n: v.length, min: Math.min(...v), median: median(v), max: Math.max(...v) } : null; };
// Merge identical paths. runs: [{ id, labels }]. Most common first; ties keep the shorter path first.
export function groupPaths(runs) {
  const by = new Map();
  for (const r of runs) { if (!r.labels?.length) continue; const k = r.labels.join(' > '); if (!by.has(k)) by.set(k, { key: k, labels: r.labels, runs: [] }); by.get(k).runs.push(r.id); }
  const list = [...by.values()].map(g => ({ ...g, count: g.runs.length }));
  return { distinct: list.length, runs: list.reduce((a, g) => a + g.count, 0), paths: list.sort((a, b) => b.count - a.count || a.labels.length - b.labels.length || a.key.localeCompare(b.key)) };
}
// Steps and time of a set of runs: { n, steps: {n,min,median,max}|null, ms: {...}|null }. Counts only.
export const effortStats = runs => ({ n: runs.length, steps: spread(runs.map(r => r.steps)), ms: spread(runs.map(r => r.ms)) });
// The same per persona and size: [{ pid, size, n, steps, ms }].
export function effortByCell(runs) {
  const by = new Map();
  for (const r of runs) { const k = r.pid + '\u0000' + r.size; if (!by.has(k)) by.set(k, { pid: r.pid, size: r.size, runs: [] }); by.get(k).runs.push(r); }
  return [...by.values()].map(c => ({ pid: c.pid, size: c.size, ...effortStats(c.runs) }));
}
// The shortest path among runs that count as successful (the caller decides which).
export function shortestPath(runs) {
  const ok = runs.filter(r => r.labels?.length && Number.isFinite(r.steps));
  if (!ok.length) return null;
  const min = Math.min(...ok.map(r => r.steps)), at = ok.filter(r => r.steps === min);
  return { steps: min, labels: at[0].labels, runs: at.map(r => r.id) };
}
export const fmtMs = ms => { if (!Number.isFinite(ms)) return ''; const s = Math.round(ms / 1000); return s < 90 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`; };

// ---- page checks ----
// The element a flag is about: its quoted text, or for an unnamed control its element type ("unnamed button").
export function flagLabel(f) {
  const d = String(f.detail || ''), q = d.match(/"([^"]*)"/);
  if (q && q[1].trim()) return q[1].trim();
  const tag = d.match(/^([a-z][\w-]*)\s+""/i)?.[1];
  if (tag) return `unnamed ${tag}`;
  return d.replace(/\s+at \(-?[\d.]+,-?[\d.]+\)/, '').replace(/\d+x\d+px/g, '').replace(/\s+/g, ' ').trim() || f.kind;
}
// Distinct flags across screens and sizes: one entry per kind and element label. Each lists the screens and the sizes it showed up on.
// `byKind` is { kind: [entry...] }; `total` is the number of distinct flags; `raw` is how many flag records there were before merging.
export function distinctFlags(grid = []) {
  const by = new Map(); let raw = 0;
  for (const c of grid) { if (c.error) continue; for (const f of c.flags || []) { raw++;
    const label = flagLabel(f), k = f.kind + '\u0000' + label.toLowerCase();
    if (!by.has(k)) by.set(k, { kind: f.kind, label, screens: new Set(), sizes: new Set(), cells: 0, hidden: 0 });
    const e = by.get(k); e.screens.add(c.screen); e.sizes.add(c.size); e.cells++; if (f.offscreen || (!f.box)) e.hidden++; } }
  const list = [...by.values()].map(e => ({ ...e, screens: [...e.screens], sizes: [...e.sizes] }));
  const byKind = {}; for (const e of list) (byKind[e.kind] ||= []).push(e);
  for (const k of Object.keys(byKind)) byKind[k].sort((a, b) => b.cells - a.cells || a.label.localeCompare(b.label));
  const screens = new Set(list.flatMap(e => e.screens));
  return { total: list.length, raw, byKind, screens: [...screens] };
}

// ---- window sizes ----
// True when the window that was achieved is more than 5% off the preset in width or height (or the capture said so).
export function isClamped(cell, preset) {
  if (cell?.windowClamped === true) return true;
  if (cell?.windowClamped === false) return false;
  const vp = cell?.viewport; if (!vp || !preset) return false;
  // the recorded window is in CSS px, the preset divided by the zoom
  const z = cell.zoom || 1;
  return Math.abs(vp.w * z - preset.width) > preset.width * 0.05 || Math.abs(vp.h * z - preset.height) > preset.height * 0.05;
}
// Which size names captured the same window. Returns [{ w, h, zoom, sizes: [...], clamped: [...sizes that were off their preset] }], in the order of sizeOrder.
export function windowGroups(grid = [], presets = {}, sizeOrder = []) {
  const rank = z => { const k = sizeOrder.indexOf(z); return k < 0 ? 999 : k; };
  const by = new Map();
  for (const c of grid) { if (c.error || !c.viewport) continue;
    const zoom = c.zoom || 1, k = `${c.viewport.w}x${c.viewport.h}@${zoom}`;
    if (!by.has(k)) by.set(k, { w: c.viewport.w, h: c.viewport.h, zoom, sizes: new Set(), clamped: new Set() });
    const g = by.get(k); g.sizes.add(c.size); if (isClamped(c, presets[c.size])) g.clamped.add(c.size); }
  return [...by.values()].map(g => ({ ...g, sizes: [...g.sizes].sort((a, b) => rank(a) - rank(b)), clamped: [...g.clamped].sort((a, b) => rank(a) - rank(b)) })).sort((a, b) => rank(a.sizes[0]) - rank(b.sizes[0]));
}
const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
export const joinList = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
// The sentence for a size that was not captured at its preset, or for sizes that share a window (empty when neither applies).
export function windowNote(g, presets, label = z => z) {
  if (g.sizes.length > 1) return `${cap(joinList(g.sizes.map(z => label(z).toLowerCase())))} were all captured at ${g.w}x${g.h} ${g.clamped.length ? 'because the window was clamped to the screen' : 'so they show the same window'}, so they are shown once.`;
  if (g.clamped.length) { const p = presets[g.sizes[0]]; return `${label(g.sizes[0])} was meant to be ${p?.width}x${p?.height} but was captured at ${g.w}x${g.h}: the browser window could not be set to that size on this screen.`; }
  return '';
}

// ---- goal wording ----
const STOP = new Set('a an and the of for to in on at by with from or is are be my our your their this that these those it its as into onto can how do does did i we you they what which who where when why find look looking get make use using want need'.split(' '));
const words = s => String(s ?? '').toLowerCase().replace(/[’']s\b/g, '').match(/[a-z0-9][a-z0-9-]{1,}/g) || [];
// a light stem so "turning" meets "turn" and "features" meets "feature"
const stem = w => w.length > 4 ? w.replace(/(ing|ed|es|s)$/, '') : w;
// Words of the goal (not filler words) that also appear in the given titles or headings. Plain overlap, no model.
export function goalOverlap(goal, headings = []) {
  const g = [...new Set(words(goal))].filter(w => !STOP.has(w)), pool = new Set(headings.flatMap(words).map(stem));
  return g.filter(w => pool.has(stem(w)));
}
// Lines of saved page text that look like headings: short, few words, no sentence punctuation at the end. The page text has no markup,
// so menu items can slip in; the report says the headings are read from the text.
export function headingLines(text, max = 60) {
  return [...new Set(String(text || '').split(/\n+/).map(l => l.replace(/[\u{1F517}]/gu, '').trim()).filter(l => l.length >= 4 && l.length <= max && l.split(' ').length <= 9 && !/[.:;,]$/.test(l)))];
}

// Issues in report order: sections task, tool, wording_other, page; inside "task" by band, then by runs and sizes (never by persona count).
export const SECTION_ORDER = ['task', 'tool', 'wording_other', 'page'];
const BANDS_RUNS = ['Persona did not complete the task', 'Repeated across runs or sizes', 'May cause confusion or hesitation', 'Cosmetic'];
export const runsOf = i => i.counts?.runs ?? i.runsWith ?? 0;
// When the personas are not distinct, "repeated" can only mean repeated across runs (or sizes, for size checks): re-rank the task issues on that basis.
export function rankWithoutPersonas(issues) {
  for (const i of issues) {
    if (i.section !== 'task') continue;
    const sizeCheck = (i.foundBy || []).includes('size check'), repeated = i.problem !== 'stops_task' && i.problem !== 'cosmetic' && (runsOf(i) >= 2 || (sizeCheck && (i.sizes || []).length >= 2));
    i.rank = i.problem === 'stops_task' ? 0 : repeated ? 1 : i.problem === 'confusion' ? 2 : 3; i.band = BANDS_RUNS[i.rank];
  }
  return sortIssues(issues, false);
}
export function sortIssues(issues, byPersonas = true) {
  const sec = i => { const k = SECTION_ORDER.indexOf(i.section); return k < 0 ? 0 : k; };
  return issues.sort((a, b) => sec(a) - sec(b) || (a.section === 'task' ? (a.rank - b.rank || (byPersonas ? (b.personas?.length || 0) - (a.personas?.length || 0) : 0) || runsOf(b) - runsOf(a) || (b.sizes?.length || 0) - (a.sizes?.length || 0)) : runsOf(b) - runsOf(a)));
}
