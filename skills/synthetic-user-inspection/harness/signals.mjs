// Behavioural signals: what the synthetic personas DID, read from the run steps. No model is used and the persona's own ratings
// (confidence, confusion) are never read, so nothing here is the persona describing itself.
//   computeSignals(runDir)     reads results.json and runs/*/steps.json + run.json, returns the signals and writes signals.json at the folder root.
//   signalsFromRuns(runs)      the same for runs already in memory: [{ id, pid, size, r, outcome, steps: [...], stop, finalUrl, duration_ms, steps_reported, executor_misses }].
//   independentRuns(pattern, runs)   how many runs a second, simpler method finds the pattern in (the issue count cross-check uses it).
//
// Definitions. A step is one entry of steps.json; its url is the page the persona was looking at before it acted. Old folders without `typed` or `ms` work:
// the typed text falls back to `text`, and a run with no timing has duration_ms null.
//   visit        a run of consecutive steps on one url (the hash is ignored). A page "visited 2+ times" is one the run left and came back to.
//   backtrack    an action "back", or a step whose url is one the run already left earlier (a new visit to a page seen before). A back action followed by the step on the
//                page it went back to is one backtrack, not two. `from` is the page that was left.
//   repeat       the same target name acted on again with the same action (click, select, hover, drag) within 3 steps (step numbers differ by 3 or less). Typing is
//                a requery, not a repeat. A failed action followed by a retry counts as a repeat only when the target is the same, and is flagged afterFailure
//                when the failed step is the only reason it repeated; those are tool retries and are left out of the summary and the patterns.
//   requery      a second `type` into the same field with different text (case, spacing and end punctuation ignored); both texts are recorded. A press_enter right
//                after a type only sends it, so it adds nothing, unless the step carries text of its own: then it counts like a type into the last field typed in.
//                A field is the same when its target name is the same, or when both are search boxes.
//   scrollBack   a scroll_up after any scroll_down in the same run.
//   deadEnd      a step with changed false that did not fail (and is not a greyed-out control).
//   failed       the result says "could not ...", "no control ... matched", a timeout, a control no longer on the page or a blocked action, or the step is marked miss.
//                These are tool failures: counted and listed apart (tool_failures), never in the behaviour counts, except the retry rule above.
//   revisits     urls (path and query) with 2+ visits.
//   detour       steps minus the fewest steps among runs whose outcome was a successful finish (finished or success) at the same end page; null when no such run
//                exists. A run is said to show a detour when it needs 2 or more steps beyond that without counting its own failed actions: one extra step is within
//                the ordinary spread between repeated runs of the same description.
//   Steps from the tool's stop step on (run.json tool_stop_step) are not read for behaviour; failed actions are counted over all steps.
//   pattern      a signal that 2+ runs share in the same context: the same kind and the same target (repeat, deadEnd), field (requery) or page (backtrack: the page left;
//                revisit: the page come back to; scrollBack: the page; detour: the end page). Counts of runs only.
// signals.json: { version, runs: [...], patterns: [...], summary, tool_failures, check }. `check` lists where a second, simpler count of each signal differed.
import fs from 'node:fs';
import path from 'node:path';

const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
export const SIGNAL_KINDS = ['backtrack', 'repeat', 'requery', 'scrollBack', 'deadEnd', 'revisit', 'detour'];
const SUCCESS = new Set(['finished', 'success']);
const NEAR = 3, DETOUR_MIN = 2;
const REPEAT_ACTIONS = new Set(['click', 'select', 'hover', 'drag']);
const VERB = { click: 'clicked', select: 'chose', hover: 'hovered over', drag: 'dragged' };

// ---- small helpers ----
const squash = t => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const clip = (t, n) => { t = String(t ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n).replace(/\s+\S*$/, '') + '…' : t; };
const textKey = t => squash(t).replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const nameOf = s => { const t = s?.target; return String((typeof t === 'string' ? t : t?.name) || ''); };
const targetKey = s => squash(nameOf(s)).slice(0, 80);
const typedOf = s => String(s?.typed ?? s?.text ?? '');
const stepNo = (s, i) => Number.isFinite(s?.step) ? s.step : i + 1;
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
export const median = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
const parse = u => { if (!u) return null; try { return new URL(String(u), 'https://rel.invalid'); } catch { return null; } };
const trimPath = p => p.replace(/\/+$/, '') || '/';
// the page a url is, without its hash: identity of a visit (path and query; the host only when the url carries one)
export const pageKey = u => { const x = parse(u); return x ? (x.hostname === 'rel.invalid' ? '' : x.host) + trimPath(x.pathname) + x.search : null; };
export const pageUrl = u => { const x = parse(u); return x ? trimPath(x.pathname) + x.search : String(u ?? ''); };
export const pagePath = u => { const x = parse(u); return x ? trimPath(x.pathname) : String(u ?? ''); };
const endKey = u => { const x = parse(u); return x ? (x.hostname === 'rel.invalid' ? '' : x.host) + trimPath(x.pathname) : null; };
const QUOTED = /"[^"]*"/g;
// Did the action itself not work? The quoted control names are left out so that a control called "Could not log in? Help" is not a failure.
export const isFailed = s => !!s && (s.miss === true || /could not|timed? ?out|timeout|no control|nothing (?:visible )?matched|no longer on the page|blocked/i.test(String(s.result || '').replace(QUOTED, ' ')));
const fieldOf = s => {
  const t = s?.target && typeof s.target === 'object' ? s.target : {}, name = nameOf(s);
  if (t.type === 'search' || /search/i.test(t.role || '') || /search/i.test(name)) return { key: 'search', label: 'search', search: true };
  return { key: squash(name) || [t.tag, t.type, t.role].filter(Boolean).join(':') || 'field', label: clip(name, 40) || 'field', search: false };
};

// ---- one run, read the main way ----
// `u`: the usable steps as [{ s, n }] (step and its number). Returns the events in order of step.
function behaviour(u) {
  const keys = u.map(x => pageKey(x.s.url)), events = [];
  // visits: a new one starts where the url changes; it is a return when the page was seen in an earlier visit
  const seen = new Set(), returned = new Set(), visits = new Map();
  u.forEach((x, i) => {
    if (keys[i] == null || (i && keys[i] === keys[i - 1])) return;
    if (seen.has(keys[i])) returned.add(i);
    seen.add(keys[i]);
    const v = visits.get(keys[i]) || { n: 0, url: pageUrl(x.s.url) }; v.n++; visits.set(keys[i], v);
  });
  u.forEach((x, i) => {
    const prev = u[i - 1]?.s;
    if (x.s.action === 'back') events.push({ kind: 'backtrack', step: x.n, steps: [x.n], key: pagePath(x.s.url), label: pagePath(x.s.url), via: 'back', to: u[i + 1] ? pagePath(u[i + 1].s.url) : null });
    else if (returned.has(i) && i > 0 && prev.action !== 'back') events.push({ kind: 'backtrack', step: x.n, steps: [x.n], key: pagePath(prev.url), label: pagePath(prev.url), via: 'url', to: pagePath(x.s.url) });
    if (returned.has(i)) events.push({ kind: 'revisit', step: x.n, steps: [x.n], key: pagePath(x.s.url), label: pagePath(x.s.url) });
  });
  // repeats: occurrences of one action on one target, chained while each is within NEAR steps of the one before
  const occ = new Map();
  for (const x of u) { if (!REPEAT_ACTIONS.has(x.s.action) || !targetKey(x.s)) continue; const k = x.s.action + '|' + targetKey(x.s); if (!occ.has(k)) occ.set(k, []); occ.get(k).push(x); }
  for (const list of occ.values()) {
    let chain = [];
    const flush = () => {
      if (chain.length >= 2) {
        const ok = chain.filter(c => !isFailed(c.s)).length;
        events.push({ kind: 'repeat', step: chain[0].n, steps: chain.map(c => c.n), key: targetKey(chain[0].s), label: clip(nameOf(chain[0].s), 70), verb: VERB[chain[0].s.action] || 'acted on', count: chain.length, afterFailure: chain.some(c => isFailed(c.s)) && ok < 2 });
      }
      chain = [];
    };
    for (const x of list) { if (chain.length && x.n - chain[chain.length - 1].n > NEAR) flush(); chain.push(x); }
    flush();
  }
  // requeries: a type (or a press_enter that carries text) into a field that already got different text
  const last = new Map(); let lastField = null;
  for (const x of u) {
    const typing = x.s.action === 'type' || (x.s.action === 'press_enter' && textKey(typedOf(x.s)));
    if (!typing || isFailed(x.s) || !textKey(typedOf(x.s))) continue;
    const f = x.s.action === 'type' ? fieldOf(x.s) : lastField || { key: 'search', label: 'search', search: true };
    if (x.s.action === 'type') lastField = f;
    const before = last.get(f.key), now = typedOf(x.s);
    if (before != null && textKey(before) !== textKey(now)) events.push({ kind: 'requery', step: x.n, steps: [x.n], key: f.key, label: f.label, search: f.search, from: before, to: now });
    last.set(f.key, now);
  }
  // scroll back up after scrolling down
  let down = false;
  for (const x of u) { if (x.s.action === 'scroll_down') down = true; else if (x.s.action === 'scroll_up' && down) events.push({ kind: 'scrollBack', step: x.n, steps: [x.n], key: pagePath(x.s.url), label: pagePath(x.s.url) }); }
  // dead ends
  for (const x of u) if (x.s.changed === false && !isFailed(x.s) && !x.s.disabled) events.push({ kind: 'deadEnd', step: x.n, steps: [x.n], key: targetKey(x.s) || pagePath(x.s.url), label: clip(nameOf(x.s), 70) || pagePath(x.s.url), named: !!targetKey(x.s) });
  events.sort((a, b) => a.step - b.step || SIGNAL_KINDS.indexOf(a.kind) - SIGNAL_KINDS.indexOf(b.kind));
  return { events, revisits: [...visits.values()].filter(v => v.n >= 2).map(v => v.url) };
}

// ---- the second, simpler count (made from the usable steps by other means, see the doc comment) ----
// Returns { backtrack, revisit, repeat, requery, scrollBack, deadEnd } as lists of { key }.
function simpleEvents(u) {
  const out = { backtrack: [], revisit: [], repeat: [], requery: [], scrollBack: [], deadEnd: [] };
  const keys = u.map(x => pageKey(x.s.url));
  u.forEach((x, i) => {
    if (x.s.action === 'back') out.backtrack.push({ key: pagePath(x.s.url) });
    const returns = i > 0 && keys[i] != null && keys[i - 1] != null && keys[i] !== keys[i - 1] && keys.indexOf(keys[i]) < i;
    if (returns && u[i - 1].s.action !== 'back') out.backtrack.push({ key: pagePath(u[i - 1].s.url) });
    if (returns) out.revisit.push({ key: pagePath(x.s.url) });
  });
  // repeats: targets with two working occurrences of one action, at most NEAR steps apart
  const acts = u.filter(x => REPEAT_ACTIONS.has(x.s.action) && targetKey(x.s) && !isFailed(x.s));
  const hit = new Set();
  for (const a of acts) if (acts.some(b => b !== a && b.s.action === a.s.action && targetKey(b.s) === targetKey(a.s) && Math.abs(b.n - a.n) <= NEAR)) hit.add(targetKey(a.s));
  for (const k of hit) out.repeat.push({ key: k });
  // requeries: the texts of each field with consecutive repeats collapsed; one fewer than that is the number of rewordings
  const texts = new Map();
  for (const x of u) { if (x.s.action !== 'type' || isFailed(x.s) || !textKey(typedOf(x.s))) continue; const f = fieldOf(x.s).key; texts.set(f, [...(texts.get(f) || []), textKey(typedOf(x.s))]); }
  for (const [f, list] of texts) { const collapsed = list.filter((t, j) => j === 0 || t !== list[j - 1]); for (let j = 1; j < collapsed.length; j++) out.requery.push({ key: f }); }
  // scroll back: the scroll steps as letters; an up that comes after a down
  const scrolls = u.filter(x => x.s.action === 'scroll_up' || x.s.action === 'scroll_down');
  const letters = scrolls.map(x => x.s.action === 'scroll_up' ? 'u' : 'd').join('');
  scrolls.forEach((x, j) => { if (letters[j] === 'u' && letters.slice(0, j).includes('d')) out.scrollBack.push({ key: pagePath(x.s.url) }); });
  // dead ends: unchanged steps less the ones that failed or were greyed out
  for (const x of u.filter(x => x.s.changed === false)) if (!(isFailed(x.s) || x.s.disabled)) out.deadEnd.push({ key: targetKey(x.s) || pagePath(x.s.url) });
  return out;
}

// ---- all the runs ----
const usable = r => r.steps.map((s, i) => ({ s, n: stepNo(s, i) })).filter(x => r.stop == null || x.n < r.stop);
const endOf = r => r.finalUrl || r.final_url || (r.steps.length ? r.steps[r.steps.length - 1].url : null);

export function signalsFromRuns(runs) {
  const have = (runs || []).filter(r => Array.isArray(r.steps) && r.steps.length), skipped = (runs || []).filter(r => !(Array.isArray(r.steps) && r.steps.length)).map(r => r.id);
  const rows = have.map(r => {
    const u = usable(r), b = behaviour(u), all = r.steps.map((s, i) => ({ s, n: stepNo(s, i) }));
    const click = u.find(x => x.s.action === 'click' && !isFailed(x.s) && nameOf(x.s));
    const ms = r.steps.every(s => Number.isFinite(s.ms)) ? r.steps.reduce((a, s) => a + s.ms, 0) : null;
    return { r, u, b, failed_steps: all.filter(x => isFailed(x.s)).map(x => ({ step: x.n, target: clip(nameOf(x.s), 80) || null })), click, duration: Number.isFinite(r.duration_ms) ? r.duration_ms : ms, end: endOf(r) };
  });
  // the fewest steps of a successful finish, for each end page
  const fewest = new Map();
  for (const x of rows) if (SUCCESS.has(x.r.outcome) && endKey(x.end)) { const k = endKey(x.end); fewest.set(k, Math.min(fewest.get(k) ?? Infinity, x.r.steps.length)); }
  const records = rows.map(x => {
    const { r, b } = x, n = r.steps.length, k = endKey(x.end);
    const detour = k != null && fewest.has(k) ? n - fewest.get(k) : null, detourBehaviour = detour == null ? null : Math.max(0, detour - x.failed_steps.length);
    const events = b.events.map(e => ({ ...e }));
    if (detourBehaviour != null && detourBehaviour >= DETOUR_MIN) {
      const at = events.find(e => e.kind !== 'revisit') || null, lastStep = x.u.filter(y => y.s.action !== 'done' && y.s.action !== 'give_up').pop() || x.u[x.u.length - 1];
      events.push({ kind: 'detour', step: at ? at.step : lastStep?.n ?? 1, steps: [at ? at.step : lastStep?.n ?? 1], key: pagePath(x.end), label: pagePath(x.end), extra: detourBehaviour, shortest: fewest.get(k) });
    }
    const repeats = events.filter(e => e.kind === 'repeat').map(e => ({ target: e.label, count: e.count, steps: e.steps, afterFailure: e.afterFailure }));
    return {
      id: r.id, pid: r.pid, size: r.size, r: r.r ?? null, outcome: r.outcome ?? null, steps: n, duration_ms: x.duration,
      firstClick: x.click ? { target: clip(nameOf(x.click.s), 80), url: pagePath(x.click.s.url) } : null,
      backtracks: events.filter(e => e.kind === 'backtrack').length, repeats,
      requeries: events.filter(e => e.kind === 'requery').map(e => ({ from: e.from, to: e.to, step: e.step, field: e.label })),
      scrollBacks: events.filter(e => e.kind === 'scrollBack').length, deadEnds: events.filter(e => e.kind === 'deadEnd').length,
      failed: x.failed_steps.length, revisits: b.revisits, detour, detour_without_failed: detourBehaviour,
      end_page: x.end ? pagePath(x.end) : null, events: events.map(({ kind, step, steps, key }) => ({ kind, step, steps, key })), failed_steps: x.failed_steps,
      _events: events,
    };
  });
  const patterns = makePatterns(records);
  const shortest = [...fewest.values()].length ? Math.min(...fewest.values()) : null;
  const behaves = (rec, kind) => rec._events.some(e => e.kind === kind && !e.afterFailure);
  const summary = {
    runs: records.length,
    runs_with: { backtrack: records.filter(x => behaves(x, 'backtrack')).length, repeat: records.filter(x => behaves(x, 'repeat')).length, requery: records.filter(x => behaves(x, 'requery')).length,
      scrollBack: records.filter(x => behaves(x, 'scrollBack')).length, deadEnd: records.filter(x => behaves(x, 'deadEnd')).length, revisit: records.filter(x => behaves(x, 'revisit')).length,
      detour: records.filter(x => behaves(x, 'detour')).length, failed: records.filter(x => x.failed > 0).length },
    repeat_after_failure_only: records.filter(x => x._events.some(e => e.kind === 'repeat' && e.afterFailure) && !behaves(x, 'repeat')).length,
    shortest_successful_steps: shortest, median_steps: median(records.map(x => x.steps)), detour_min_extra_steps: DETOUR_MIN,
    note: 'Counts of runs, not rates. A run is counted once per signal however often it showed it.',
  };
  const retries = records.flatMap(x => x._events.filter(e => e.kind === 'repeat' && e.afterFailure).map(e => ({ run: x.id, step: e.step, target: e.label })));
  const tool_failures = { runs: records.filter(x => x.failed > 0).map(x => x.id), steps: records.flatMap(x => x.failed_steps.map(f => ({ run: x.id, ...f }))), retries_of_the_same_control: retries, note: 'Failed actions are the tool\'s (control picking, timeouts); they are not counted as behaviour.' };
  const check = crossCheck(rows);
  for (const x of records) delete x._events;
  return { version: 1, runs: records, patterns, summary, tool_failures, check, ...(skipped.length ? { skipped_runs_without_steps: skipped } : {}) };
}

// ---- patterns ----
const TEXT = {
  backtrack: (n, es) => `${n} went back from ${es[0].label}`,
  revisit: (n, es) => `${n} came back to ${es[0].label}`,
  scrollBack: (n, es) => `${n} scrolled back up on ${es[0].label}`,
  deadEnd: (n, es) => es[0].named ? `${n} acted on "${es[0].label}" and the page did not change` : `${n} did something on ${es[0].label} that left the page unchanged`,
  repeat: (n, es) => { const v = [...new Set(es.map(e => e.verb))]; return `${n} ${v.length === 1 ? v[0] : 'acted on'} "${es[0].label}" again within ${NEAR} steps`; },
  requery: (n, es) => {
    const pairs = es.filter((e, i) => es.findIndex(x => textKey(x.from) === textKey(e.from) && textKey(x.to) === textKey(e.to)) === i), shown = pairs.slice(0, 2).map(e => `"${clip(e.from, 60)}" -> "${clip(e.to, 60)}"`).join('; ');
    return `${n} ${es[0].search ? 'reworded their search' : `retyped the "${es[0].label}" field`}: ${shown}${pairs.length > 2 ? ` (and ${pairs.length - 2} more)` : ''}`;
  },
  detour: (n, es) => `${n} took ${DETOUR_MIN} or more steps beyond the shortest successful path (${es[0].shortest} steps) to ${es[0].label}, not counting failed actions`,
};
function makePatterns(records) {
  const by = new Map();
  for (const rec of records) for (const e of rec._events) {
    if (e.afterFailure) continue;   // a tool retry, not behaviour
    const k = `${e.kind}:${e.key}`; if (!by.has(k)) by.set(k, { kind: e.kind, key: k, hits: [] });
    by.get(k).hits.push({ run: rec.id, e });
  }
  const order = records.map(x => x.id);
  let out = [...by.values()].map(g => {
    const runs = [...new Set(g.hits.map(h => h.run))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    return { g, runs };
  }).filter(x => x.runs.length >= 2).map(({ g, runs }) => {
    const hits = [...g.hits].sort((a, b) => order.indexOf(a.run) - order.indexOf(b.run) || a.e.step - b.e.step);
    return { kind: g.kind, key: g.key, label: hits[0].e.label, runs, steps: hits.flatMap(h => h.e.steps.map(step => ({ run: h.run, step }))), text: TEXT[g.kind](`${runs.length} runs`, hits.map(h => h.e)) };
  });
  // a revisit that a backtrack pattern already lists (the same runs, or fewer) says nothing more
  const back = out.filter(p => p.kind === 'backtrack');
  out = out.filter(p => p.kind !== 'revisit' || !back.some(b => p.runs.every(r => b.runs.includes(r))));
  return out.sort((a, b) => b.runs.length - a.runs.length || SIGNAL_KINDS.indexOf(a.kind) - SIGNAL_KINDS.indexOf(b.kind) || a.key.localeCompare(b.key));
}

// ---- the cross-check ----
// For each run, a second count of each signal by the simple methods above, against the one in the record. Differences are listed, never hidden.
function crossCheck(rows) {
  const mismatches = []; let compared = 0;
  for (const x of rows) {
    const s = simpleEvents(x.u), ev = x.b.events, id = x.r.id;
    const pairs = [
      ['backtracks', ev.filter(e => e.kind === 'backtrack').length, s.backtrack.length],
      ['revisits', ev.filter(e => e.kind === 'revisit').length, s.revisit.length],
      ['repeats', new Set(ev.filter(e => e.kind === 'repeat' && !e.afterFailure).map(e => e.key)).size, s.repeat.length],
      ['requeries', ev.filter(e => e.kind === 'requery').length, s.requery.length],
      ['scrollBacks', ev.filter(e => e.kind === 'scrollBack').length, s.scrollBack.length],
      ['deadEnds', ev.filter(e => e.kind === 'deadEnd').length, s.deadEnd.length],
      ['failed', x.failed_steps.length, x.r.steps.length - x.r.steps.filter(st => !isFailed(st)).length],
    ];
    if (Number.isFinite(x.r.steps_reported)) pairs.push(['steps', x.r.steps.length, x.r.steps_reported]);
    // the tool counts its own misses (steps that matched no control); a miss that was not counted as failed would be a hole in the failed count
    if (Number.isFinite(x.r.executor_misses)) pairs.push(['failed_vs_executor_misses', Math.max(x.failed_steps.length, x.r.executor_misses), x.failed_steps.length]);
    for (const [signal, counted, other] of pairs) { compared++; if (counted !== other) mismatches.push({ run: id, signal, counted, check: other }); }
  }
  return { ok: mismatches.length === 0, compared, mismatches, note: 'A second count of each signal made by other means (for example, backtracks from the url sequence and the back actions). Differences are listed here and not fixed.' };
}

// How many of `runs` ([{ id, steps, stop, outcome, finalUrl }]) a simple, separate method finds the pattern in. Used to cross-check an issue made from a pattern.
export function independentRuns(pattern, runs) {
  const key = String(pattern.key).slice(pattern.kind.length + 1), list = (runs || []).filter(r => Array.isArray(r.steps) && r.steps.length);
  if (pattern.kind === 'detour') {
    const ends = new Map();
    for (const r of list) if (SUCCESS.has(r.outcome) && endKey(endOf(r))) ends.set(endKey(endOf(r)), [...(ends.get(endKey(endOf(r))) || []), r.steps.length]);
    return list.filter(r => pagePath(endOf(r)) === key && ends.has(endKey(endOf(r))) && r.steps.length - Math.min(...ends.get(endKey(endOf(r)))) - r.steps.filter(isFailed).length >= DETOUR_MIN).length;
  }
  return list.filter(r => (simpleEvents(usable(r))[pattern.kind] || []).some(e => e.key === key)).length;
}

// ---- the run folder ----
export function loadRuns(runDir) {
  let results = readJson(path.join(runDir, 'results.json'), null);
  if (!Array.isArray(results)) {
    // no results.json: the run folders themselves (named persona__size__rN)
    let names = []; try { names = fs.readdirSync(path.join(runDir, 'runs')).filter(n => fs.existsSync(path.join(runDir, 'runs', n, 'steps.json'))).sort(); } catch {}
    results = names.map(n => { const [pid, size, rn] = n.split('__'); return { pid, size, r: Number(String(rn || '').replace(/^r/, '')) || 1, id: n }; });
  }
  return results.map(x => {
    const id = x.id || `${x.pid}__${x.size}__r${x.r}`, d = path.join(runDir, 'runs', id), rj = readJson(path.join(d, 'run.json'), {});
    return { id, pid: x.pid, size: x.size, r: x.r, outcome: x.outcome ?? rj.outcome ?? null, steps: readJson(path.join(d, 'steps.json'), []), stop: rj.tool_stop_step ?? null, finalUrl: rj.final_url || x.final_url || null,
      duration_ms: rj.duration_ms, steps_reported: rj.steps ?? x.steps, executor_misses: rj.executor_misses };
  });
}

export function computeSignals(runDir, { write = true } = {}) {
  const sig = signalsFromRuns(loadRuns(runDir));
  if (write) fs.writeFileSync(path.join(runDir, 'signals.json'), JSON.stringify(sig, null, 1));
  return sig;
}

export { plural };
