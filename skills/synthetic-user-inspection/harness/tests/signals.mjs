// Behavioural signals from the steps (signals.mjs): backtrack, repeat, requery, scroll back, revisit, failed actions kept apart, detour, patterns shared by 2+ runs,
// one-run signals that stay one-run, old folders without `typed`/`ms`, the issues derived from patterns, the second count, and the report section. Model-free.
import zlib from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
function png(w, h, seed = 1) {
  const row = w * 3 + 1, raw = Buffer.alloc(row * h); let s = seed;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * row + 1 + x * 3; s = (s * 1103515245 + 12345) & 0x7fffffff; const n = y < 30 ? s & 255 : 0; raw[o] = (x * 255 / w + n) & 255; raw[o + 1] = (y * 255 / h + n) & 255; raw[o + 2] = (180 + n) & 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export default async function ({ check, run, here, fs }) {
  const sig = await import(pathToFileURL(path.join(here, 'signals.mjs')).href);
  const is = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-signals-'));
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1)); };
  const VP = { w: 1000, h: 700 };
  // one step: url is the page before the action, as in steps.json
  const st = (step, action, url, o = {}) => ({ step, action, url, shot: `steps/${String(step).padStart(2, '0')}.png`, viewport: VP,
    ...(o.name ? { target: { name: o.name, tag: o.tag || 'a', role: o.role || '', type: o.type || '', box: { x: 100, y: 100, w: 200, h: 40 } } } : {}),
    ...(o.typed != null ? (o.old ? { text: o.typed } : { text: o.typed, typed: o.typed }) : {}), result: o.result || (action === 'done' ? undefined : action === 'back' ? 'went back' : action === 'press_enter' ? 'pressed Enter' : `${action}${o.name ? ` on "${o.name}"` : ''}`),
    ...(action === 'done' ? {} : { changed: o.changed ?? true }), ...(o.miss ? { miss: true } : {}), ...(o.ms != null ? { ms: o.ms } : {}) });
  const SEARCH = { name: 'Search', tag: 'input', role: 'combobox', type: 'search' };
  const S1 = '/search?q=turn+on+AI', S2 = '/search?q=enable+AI+features';
  const ann = [   // goes back from article a, and rewords the search (new folder: typed and ms present)
    st(1, 'type', '/home', { ...SEARCH, typed: 'Turn on AI', ms: 900 }), st(2, 'press_enter', '/home', { ms: 400 }), st(3, 'click', S1, { name: 'Result A', ms: 800 }), st(4, 'back', '/article/a', { ms: 300 }),
    st(5, 'type', S1, { ...SEARCH, typed: 'enable AI features', ms: 700 }), st(6, 'press_enter', S1, { ms: 300 }), st(7, 'click', S2, { name: 'Result B', ms: 800 }), st(8, 'done', '/article/b#top', { ms: 100 })];
  const ben = [   // the same, in an old folder: no typed, no ms; the first text differs only in case
    st(1, 'type', '/home', { ...SEARCH, typed: 'turn on ai', old: true }), st(2, 'press_enter', '/home'), st(3, 'click', S1, { name: 'Result A' }), st(4, 'back', '/article/a'),
    st(5, 'type', S1, { ...SEARCH, typed: 'enable AI features', old: true }), st(6, 'press_enter', S1), st(7, 'click', S2, { name: 'Result B' }), st(8, 'done', '/article/b')];
  const cy = [    // every signal once: repeat, scroll back, dead end, a failed action and its retry, a miss, a return by a link, a long way round
    st(1, 'click', '/home', { name: 'Apply' }), st(2, 'click', '/home', { name: 'Apply' }), st(3, 'scroll_down', '/home', { result: 'scrolled' }), st(4, 'scroll_up', '/home', { result: 'scrolled' }),
    st(5, 'click', '/home', { name: 'Info', changed: false }),
    st(6, 'click', '/home', { name: 'Next', result: 'could not click "Next" (TimeoutError: locator.click: Timeout 4000ms exceeded.)', changed: false }), st(7, 'click', '/home', { name: 'Next' }),
    st(8, 'click', '/home', { result: 'no control on the screen matched that description (it may be described differently)', miss: true, changed: false }),
    st(9, 'click', '/home', { name: 'Result C' }), st(10, 'click', '/article/c', { name: 'Home link' }), st(11, 'click', '/home', { name: 'Result B' }), st(12, 'done', '/article/b')];
  const di = [st(1, 'type', '/home', { ...SEARCH, typed: 'enable AI features' }), st(2, 'press_enter', '/home'), st(3, 'click', S2, { name: 'Result B' }), st(4, 'done', '/article/b')];   // the shortest successful path: 4 steps
  const eve = [st(1, 'click', '/home', { name: 'Search box' }), st(2, 'type', '/home', { ...SEARCH, typed: 'enable AI features' }), st(3, 'press_enter', '/home'), st(4, 'scroll_down', S2, { result: 'scrolled' }), st(5, 'scroll_down', S2, { result: 'scrolled' }), st(6, 'click', S2, { name: 'Result B' }), st(7, 'done', '/article/b')];
  const fay = [st(1, 'click', '/home', { name: 'Search box' }), st(2, 'type', '/home', { ...SEARCH, typed: 'enable AI features' }), st(3, 'press_enter', '/home'), st(4, 'scroll_down', S2, { result: 'scrolled' }), st(5, 'click', S2, { name: 'Result B' }), st(6, 'done', '/article/b')];
  const people = { ann, ben, cy, di, eve, fay }, id = p => `${p}__laptop__r1`;
  put('results.json', Object.entries(people).map(([p, s]) => ({ pid: p, size: 'laptop', r: 1, outcome: 'finished', final_url: 'https://x.test/article/b#top', steps: s.length })));
  const png1 = png(1000, 700, 3);
  for (const [p, s] of Object.entries(people)) {
    put(`runs/${id(p)}/steps.json`, s);
    put(`runs/${id(p)}/run.json`, { final_url: 'https://x.test/article/b#top', final_title: 'Article B', outcome: 'finished', steps: s.length, window: VP, dpr: 1, persona: p, size: 'laptop', ...(p === 'ann' ? { duration_ms: 4300 } : {}) });
    for (const x of s) put(`runs/${id(p)}/${x.shot}`, png1);
  }

  const out = sig.computeSignals(dir), by = Object.fromEntries(out.runs.map(r => [r.pid, r]));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check('signals: signals.json is written at the run folder root and says the same', same(JSON.parse(fs.readFileSync(path.join(dir, 'signals.json'), 'utf8')), JSON.parse(JSON.stringify(out))));
  check('signals: each run has the fields of the brief', ['pid', 'size', 'outcome', 'steps', 'duration_ms', 'firstClick', 'backtracks', 'repeats', 'requeries', 'scrollBacks', 'deadEnds', 'failed', 'revisits', 'detour'].every(k => out.runs.every(r => k in r)));
  // backtrack
  check('signals: a back action is one backtrack, and the step on the page it went back to is not a second one', by.ann.backtracks === 1 && by.ben.backtracks === 1);
  check('signals: that return is a revisit of the search page', same(by.ann.revisits, [S1]));
  check('signals: a return to a left page by a link (no back action) is a backtrack and a revisit', by.cy.backtracks === 1 && same(by.cy.revisits, ['/home']));
  // requery
  check('signals: a second type into the search box with other words is a requery, with both texts', by.ann.requeries.length === 1 && by.ann.requeries[0].from === 'Turn on AI' && by.ann.requeries[0].to === 'enable AI features' && by.ann.requeries[0].step === 5);
  check('signals: an old folder (only `text`, no `typed`) gives the same requery', by.ben.requeries.length === 1 && by.ben.requeries[0].from === 'turn on ai' && by.ben.requeries[0].to === 'enable AI features');
  const caseOnly = sig.signalsFromRuns([{ id: 'k__laptop__r1', pid: 'k', size: 'laptop', outcome: 'finished', steps: [st(1, 'type', '/h', { ...SEARCH, typed: 'Turn on AI' }), st(2, 'type', '/h', { ...SEARCH, typed: ' turn on ai. ' }), st(3, 'done', '/h')] }]);
  check('signals: a case, spacing or end punctuation change is not a requery', caseOnly.runs[0].requeries.length === 0);
  // old folders
  check('signals: a run with no timing has duration_ms null; one with run.json duration keeps it; the sum of ms is used when run.json has none', by.ben.duration_ms === null && by.ann.duration_ms === 4300
    && sig.signalsFromRuns([{ id: 'm__laptop__r1', pid: 'm', size: 'laptop', outcome: 'finished', steps: [st(1, 'click', '/h', { name: 'A', ms: 100 }), st(2, 'done', '/h', { ms: 50 })] }]).runs[0].duration_ms === 150);
  // repeat, scroll back, dead end
  check('signals: the same control clicked again within 3 steps is a repeat with its count and steps', by.cy.repeats.some(r => r.target === 'Apply' && r.count === 2 && same(r.steps, [1, 2]) && !r.afterFailure));
  check('signals: a repeat with more than 3 steps in between is not a repeat', sig.signalsFromRuns([{ id: 'r__laptop__r1', pid: 'r', size: 'laptop', outcome: 'finished', steps: [st(1, 'click', '/h', { name: 'A' }), st(2, 'click', '/h', { name: 'B' }), st(3, 'click', '/h', { name: 'C' }), st(4, 'click', '/h', { name: 'D' }), st(5, 'click', '/h', { name: 'A' }), st(6, 'done', '/h')] }]).runs[0].repeats.length === 0);
  check('signals: clicking a field and then typing in it is not a repeat', sig.signalsFromRuns([{ id: 'q__laptop__r1', pid: 'q', size: 'laptop', outcome: 'finished', steps: [st(1, 'click', '/h', { ...SEARCH }), st(2, 'type', '/h', { ...SEARCH, typed: 'x' }), st(3, 'done', '/h')] }]).runs[0].repeats.length === 0);
  check('signals: scroll_up after scroll_down is a scroll back; scrolling down twice is not', by.cy.scrollBacks === 1 && by.eve.scrollBacks === 0);
  check('signals: a step that changed nothing and did not fail is a dead end; failed ones are not', by.cy.deadEnds === 1);
  // failed actions
  check('signals: failed actions (a timed-out click, a miss) are counted as failed, and only there', by.cy.failed === 2 && by.ann.failed === 0 && by.cy.deadEnds === 1);
  const retry = by.cy.repeats.find(r => r.target === 'Next');
  check('signals: a failed click followed by a retry of the same control is a repeat, flagged as after a failure', !!retry && retry.afterFailure === true && same(retry.steps, [6, 7]));
  check('signals: the failed steps are listed apart from the behaviour counts', same(out.tool_failures.runs, [id('cy')]) && out.tool_failures.steps.length === 2 && out.tool_failures.retries_of_the_same_control.length === 1);
  check('signals: summary counts runs, with failed apart and the retry left out of the repeats', out.summary.runs === 6 && out.summary.runs_with.failed === 1 && out.summary.runs_with.repeat === 1 && out.summary.repeat_after_failure_only === 0);
  // first click
  check('signals: first click is the first working click and the page it was on', same(by.cy.firstClick, { target: 'Apply', url: '/home' }) && same(by.eve.firstClick, { target: 'Search box', url: '/home' }) && by.di.firstClick.target === 'Result B');
  // detour and summary
  check('signals: detour is steps minus the fewest steps of a successful finish at the same end page', by.di.detour === 0 && by.fay.detour === 2 && by.eve.detour === 3 && by.ann.detour === 4 && by.cy.detour === 8);
  check('signals: detour is null when no run finished at that end page', sig.signalsFromRuns([{ id: 'g__laptop__r1', pid: 'g', size: 'laptop', outcome: 'gave_up', finalUrl: 'https://x.test/nowhere', steps: [st(1, 'click', '/h', { name: 'A' })] }]).runs[0].detour === null);
  check('signals: summary has the shortest successful path and the median steps', out.summary.shortest_successful_steps === 4 && out.summary.median_steps === 7.5);
  check('signals: a run shows a detour at 2 or more steps beyond the shortest, not counting its failed actions', out.summary.runs_with.detour === 5 && by.cy.detour_without_failed === 6);
  // patterns
  const pat = k => out.patterns.find(p => p.key === k);
  check('signals: a backtrack that 2 runs share is a pattern, with run ids and steps', same(pat('backtrack:/article/a')?.runs, [id('ann'), id('ben')]) && same(pat('backtrack:/article/a')?.steps, [{ run: id('ann'), step: 4 }, { run: id('ben'), step: 4 }]) && pat('backtrack:/article/a').text === '2 runs went back from /article/a');
  check('signals: a requery that 2 runs share is a pattern whose text gives the words', pat('requery:search')?.text === '2 runs reworded their search: "Turn on AI" -> "enable AI features"');
  check('signals: a detour that runs share is a pattern on the end page', same(pat('detour:/article/b')?.runs, [id('ann'), id('ben'), id('cy'), id('eve'), id('fay')]) && /^5 runs took 2 or more steps beyond the shortest successful path \(4 steps\) to \/article\/b/.test(pat('detour:/article/b').text));
  check('signals: signals shown by one run are not patterns (repeat, scroll back, dead end, the return by a link)', !out.patterns.some(p => ['repeat', 'scrollBack', 'deadEnd'].includes(p.kind) || p.key === 'backtrack:/article/c') && out.patterns.every(p => p.runs.length >= 2));
  check('signals: a revisit already named by a backtrack pattern is not listed twice', !out.patterns.some(p => p.kind === 'revisit'));
  check('signals: patterns come most runs first', out.patterns[0].kind === 'detour' && out.patterns.map(p => p.runs.length).every((n, i, a) => !i || a[i - 1] >= n));
  // two runs that retry the same control only after a failure, and two that share only a dead end
  const failRun = p => ({ id: `${p}__laptop__r1`, pid: p, size: 'laptop', outcome: 'finished', steps: [st(1, 'click', '/h', { name: 'Next', result: 'could not click "Next" (TimeoutError)', changed: false }), st(2, 'click', '/h', { name: 'Next' }), st(3, 'done', '/h')] });
  const failOnly = sig.signalsFromRuns([failRun('u'), failRun('v')]);
  check('signals: retries right after a failed action are no pattern and no repeat in the counts', failOnly.patterns.length === 0 && failOnly.summary.runs_with.repeat === 0 && failOnly.summary.repeat_after_failure_only === 2 && failOnly.summary.runs_with.failed === 2);
  const deadRun = p => ({ id: `${p}__laptop__r1`, pid: p, size: 'laptop', outcome: 'finished', steps: [st(1, 'click', '/h', { name: 'Info', changed: false }), st(2, 'done', '/h')] });
  const dead = sig.signalsFromRuns([deadRun('u'), deadRun('v')]);
  check('signals: a dead end that 2 runs share is a pattern', dead.patterns.length === 1 && dead.patterns[0].kind === 'deadEnd' && /^2 runs acted on "Info" and the page did not change/.test(dead.patterns[0].text));

  // cross-check
  check('signals: the second count agrees on every run of the hand-made folder', out.check.ok === true && out.check.mismatches.length === 0 && out.check.compared > 40);
  const off = sig.signalsFromRuns([{ id: 'z__laptop__r1', pid: 'z', size: 'laptop', outcome: 'finished', steps_reported: 5, steps: [st(1, 'click', '/h', { name: 'A' }), st(2, 'done', '/h')] }]);
  check('signals: a difference between the counts is written to check, not hidden', off.check.ok === false && off.check.mismatches.some(m => m.signal === 'steps' && m.counted === 2 && m.check === 5));

  // derived issues
  const loaded = sig.loadRuns(dir), ctx = { runs: loaded.map(r => ({ id: r.id, pid: r.pid, size: r.size, outcome: r.outcome, steps: r.steps, stop: r.stop, finalUrl: r.finalUrl })), startUrl: null, outcome: null };
  const made = is.signalIssues([], ctx), by_ = t => made.find(i => i.signal?.key === t);
  check('issues: a shared backtrack and a shared detour each make one issue; dead ends, repeats and failures make none', made.length === 2 && !!by_('backtrack:/article/a') && !!by_('detour:/article/b'));
  const bi = by_('backtrack:/article/a');
  check('issues: the issue has the stated fields (task, confusion, wayfinding, walkthrough + signals, derived signal, runs, counts, cause key)', bi.section === 'task' && bi.problem === 'confusion' && bi.theme === 'wayfinding' && same(bi.foundBy, ['walkthrough', 'signals']) && bi.derived === 'signal'
    && same(bi.evidence_runs, [id('ann'), id('ben')]) && bi.counts.runs === 2 && bi.counts.personas === 2 && bi.counts.steps === 2 && bi.cause_key === 'backtrack:/article/a');
  check('issues: it states its doubts and asks real users', bi.alternative_explanations.some(a => /testing the page/.test(a)) && /real users|you/i.test(bi.question_for_people) && !!bi.why && /synthetic personas/.test(bi.what));
  check('issues: no percentage and no score in the issue text', !/%|score/i.test([bi.title, bi.what, bi.why, bi.question_for_people, ...bi.alternative_explanations].join(' ')));
  check('issues: the requery on the same two runs is not a second issue (an existing issue covers those runs)', !by_('requery:search'));
  const existing = [{ section: 'task', evidence_runs: [id('ann'), id('ben'), id('di')] }];
  check('issues: an existing issue about the same runs (overlap above 0.5) stops a duplicate', !is.signalIssues(existing, ctx).some(i => i.signal.key === 'backtrack:/article/a'));
  const rq = [{ id: 'a__laptop__r1', pid: 'a', size: 'laptop', outcome: 'finished', steps: [st(1, 'type', '/h', { ...SEARCH, typed: 'one' }), st(2, 'type', '/h', { ...SEARCH, typed: 'two' }), st(3, 'done', '/h')], finalUrl: 'https://x.test/e' }, { id: 'b__laptop__r1', pid: 'b', size: 'laptop', outcome: 'finished', steps: [st(1, 'type', '/h', { ...SEARCH, typed: 'one' }), st(2, 'type', '/h', { ...SEARCH, typed: 'two' }), st(3, 'done', '/h')], finalUrl: 'https://x.test/e' }];
  const rqi = is.signalIssues([], { runs: rq });
  check('issues: a requery that 2 runs share makes an issue naming both texts', rqi.length === 1 && /reworded their search: "one" -> "two"/.test(rqi[0].what) && rqi[0].signal.kind === 'requery');
  const ordered = is.order([], 6, ctx);
  check('issues: order() adds them with a count check that treats the pattern runs as an independent count, and ranks them as task issues', ordered.length === 2 && ordered.every(i => i.count_check?.independent === i.counts.runs && i.count_check.ok && i.rank != null && i.section === 'task'));
  check('issues: order() twice does not duplicate them', is.order(ordered, 6, ctx).length === 2);
  check('issues: the independent run count of a pattern comes from the simple method', sig.independentRuns(out.patterns.find(p => p.key === 'backtrack:/article/a'), ctx.runs) === 2 && sig.independentRuns(out.patterns.find(p => p.key === 'detour:/article/b'), ctx.runs) === 5);

  // the report
  const rep = await run('report.mjs', [dir, '--no-model', '--no-open']);
  const html = fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '';
  const at = k => html.indexOf(`id="${k}"`), sec = (() => { const i = at('signals'), j = html.indexOf('<section', i + 10); return i < 0 ? '' : html.slice(i, j < 0 ? undefined : j); })();
  const visible = sec.replace(/<(script|style)[\s\S]*?<\/\1>/g, '').replace(/<[^>]+>/g, ' ').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
  check('report: builds with signals', rep.c === 0 && html.length > 0);
  check('report: "What the synthetic personas did" comes after the path block and before the task issues', at('paths') > 0 && at('signals') > at('paths') && at('issues') > at('signals') && /<h2>What the synthetic personas did<\/h2>/.test(sec));
  check('report: the section says what it is built from and that counts are runs', visible.includes('These come from what the runs did, not from what the personas said about themselves. Tool failures are listed separately. Counts are runs, not rates.'));
  check('report: a table of signal kinds with the number of runs, and the shortest path and the median', /Went back, or returned to a page they had left 3 of 6/.test(visible) && /Shortest successful path: 4 steps/.test(visible) && /Median steps over these 6 runs: 7\.5/.test(visible));
  check('report: the tool failures line is there, separate', /Tool failures: 1 run had a failed action \(they are not counted as behaviour\)/.test(visible));
  check('report: patterns are listed with their text, most runs first, with links to the run anchors', visible.indexOf('5 runs took 2 or more steps') > 0 && visible.indexOf('5 runs took') < visible.indexOf('2 runs went back from /article/a') && visible.includes('2 runs reworded their search: "Turn on AI" -> "enable AI features"')
    && sec.includes(`href="#run-${id('ann')}"`) && html.includes(`id="run-${id('ann')}"`));
  check('report: a pattern shows a step strip of its runs', /class="strip"/.test(sec) && /<li class="pattern"/.test(sec) && /class="scap"/.test(sec));
  check('report: no percentage and no score in the section', !/\d\s*%/.test(visible) && !/\bscore/i.test(visible) && !/\brate of\b/i.test(visible));
  check('report: the derived issue is in the task issues, tagged walkthrough and signals', /went back from \/article\/a/.test(html.slice(at('issues'))) && />signals</.test(html.slice(at('issues'))));
  check('report: signals.json is refreshed by the report', fs.existsSync(path.join(dir, 'signals.json')));

  // a folder with no pattern: one line says so, and a folder without screenshots still builds
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sui-signals2-'));
  const put2 = (rel, data) => { const f = path.join(dir2, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === 'string' ? data : JSON.stringify(data, null, 1)); };
  put2('results.json', [{ pid: 'cy', size: 'laptop', r: 1, outcome: 'finished', final_url: 'https://x.test/article/b', steps: cy.length }, { pid: 'di', size: 'laptop', r: 1, outcome: 'finished', final_url: 'https://x.test/article/b', steps: di.length }]);
  for (const [p, s] of [['cy', cy], ['di', di]]) { put2(`runs/${id(p)}/steps.json`, s.map(({ shot, ...x }) => x)); put2(`runs/${id(p)}/run.json`, { final_url: 'https://x.test/article/b', outcome: 'finished', steps: s.length, persona: p, size: 'laptop' }); }
  const rep2 = await run('report.mjs', [dir2, '--no-model', '--no-open']);
  const html2 = fs.existsSync(path.join(dir2, 'report.html')) ? fs.readFileSync(path.join(dir2, 'report.html'), 'utf8') : '';
  check('report: with no shared signal the section says so in one line and shows no pattern', rep2.c === 0 && html2.includes('No signal was shared by 2 or more runs in the same context.') && !/<li class="pattern"/.test(html2));
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(dir2, { recursive: true, force: true });
}
