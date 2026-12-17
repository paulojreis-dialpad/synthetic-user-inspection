// Model-free tests for how many runs an issue is said to have: terms that only name the interface do not count, a tool issue counts failed steps, a page check has no run counts,
// the outcome adds an "end page" issue once, and every count is checked against a simpler independent count. The merge model's output is made by hand and fed in as data.
import { pathToFileURL } from 'node:url';

export default async function ({ check, run, here, tmp, fs, path }) {
  const is = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ---- the term rule on its own ----
  check('counts: a phrase of interface words is not specific; a named thing is', !is.isSpecificPhrase('suggested result') && !is.isSpecificPhrase('search results') && !is.isSpecificPhrase('the page') && !is.isSpecificPhrase('scroll') && is.isSpecificPhrase('quick answer') && is.isSpecificPhrase('turn on dialpad ai for offices') && is.isSpecificPhrase('first suggestion'));
  const hay = ' click the first suggestion in the dropdown under the search box ';
  check('counts: a single word never counts alone, two distinct terms or one specific phrase do', !is.stepMatches(hay, ['dropdown', 'zzz']) && !is.stepMatches(hay, ['suggestion']) && is.stepMatches(hay, ['dropdown', 'suggestion']) && is.stepMatches(hay, ['first suggestion']) && !is.stepMatches(hay, ['suggested result']));
  check('counts: a term inside a longer matched term is not a second term', !is.stepMatches(hay, ['search', 'search box']) && is.stepMatches(hay, ['search', 'suggestion']));

  // ---- a hand-made run folder: 6 runs, 3 personas; two groups of end pages ----
  const dir = path.join(tmp, 'counts-run');
  fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true }); fs.mkdirSync(path.join(dir, 'sweep'), { recursive: true });
  const SEARCH = '/shop/search?q=plan', ARTICLE = '/shop/plans', ART_URL = 'https://x.test' + ARTICLE, SEARCH_URL = 'https://x.test/shop/search?q=plan';
  const TIMEOUT = n => `could not click "${n}" (TimeoutError: locator.click: Timeout 4000ms exceeded.)`, NOMATCH = 'no control on the screen matched that description (it may be described differently, be out of view in a panel that scrolls, or not exist); look again';
  const OK = n => `click on "${n}"`;
  const st = (step, action, target, result, o = {}) => ({ step, action, target, result, url: o.url || '/shop', intention: o.int || '', shot: `steps/${step}.png`, probe: { looking_for: o.look || 'a plan', expects: o.exp || '', confidence: o.conf ?? 4, confusion: o.cf || 'none' }, ...(o.miss ? { miss: true } : {}) });
  const SUG = 'Click the first suggestion in the dropdown';
  const runs = {
    'pA__laptop__r1': [st(1, 'click', 'Search', OK('Search'), { int: 'Click the search box' }), st(2, 'type', 'Search', 'type on "Search"', { int: 'Type the query' }), st(3, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { int: SUG }), st(4, 'done', null, '', { url: ARTICLE, int: 'Stop; the section lists the steps' })],
    'pA__laptop__r2': [st(1, 'click', 'Search', OK('Search'), { int: 'Click the search box' }), st(2, 'type', 'Search', 'type on "Search"', { int: 'Type the query' }), st(3, 'click', 'Offers & Plans', TIMEOUT('Offers & Plans'), { cf: 'slight', int: SUG }), st(4, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { cf: 'slight', int: SUG + ' again' }), st(5, 'done', null, '', { url: ARTICLE, int: 'Stop; the section lists the steps' })],
    'pB__phone__r1': [st(1, 'type', 'search_placeholder', 'type on "search_placeholder"', { int: 'Type the query' }), st(2, 'press_enter', null, 'pressed Enter', { int: 'Press Enter' }), st(3, 'scroll_down', null, 'scrolled a list on the page', { url: SEARCH, cf: 'slight', int: 'Scroll down the results list to see more' }), st(4, 'click', 'Offers & Plans', OK('Offers & Plans'), { url: SEARCH, int: 'Click the Offers & Plans link' }), st(5, 'done', null, '', { url: ARTICLE, int: 'Stop; the section lists the steps' })],
    'pB__phone__r2': [st(1, 'type', 'search_placeholder', 'type on "search_placeholder"', { int: 'Type the query' }), st(2, 'press_enter', null, 'pressed Enter', { int: 'Press Enter' }), st(3, 'click', null, NOMATCH, { url: SEARCH, miss: true, cf: 'slight', int: 'Click the Offers & Plans link' }), st(4, 'click', 'Offers & Plans', OK('Offers & Plans'), { url: SEARCH, cf: 'slight', int: 'Click the Offers & Plans link' }), st(5, 'done', null, '', { url: ARTICLE, int: 'Stop; the section lists the steps' })],
    'pC__laptop__r1': [st(1, 'type', 'Search', 'type on "Search"', { int: 'Type the query' }), st(2, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { int: 'Click the first suggestion' }), st(3, 'done', null, '', { url: SEARCH, exp: 'The Quick answer box lists the steps, so I am done.', int: 'Stop; the Quick answer box shows the steps' })],
    'pC__laptop__r2': [st(1, 'type', 'Search', 'type on "Search"', { int: 'Type the query' }), st(2, 'click', 'Offers & Plans', TIMEOUT('Offers & Plans'), { cf: 'slight', int: 'Click the first suggestion' }), st(3, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { cf: 'slight', int: 'Click the first suggestion again' }), st(4, 'done', null, '', { url: SEARCH, int: 'Stop; the Quick answer box shows the steps' })],
  };
  const ids = Object.keys(runs), [a1, a2, b1, b2, c1, c2] = ids;
  const results = ids.map(id => { const [pid, size, r] = id.split('__'); return { pid, size, r: Number(r.slice(1)), outcome: 'finished' }; });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results));
  for (const [id, steps] of Object.entries(runs)) { fs.mkdirSync(path.join(dir, 'runs', id), { recursive: true }); fs.writeFileSync(path.join(dir, 'runs', id, 'steps.json'), JSON.stringify(steps)); fs.writeFileSync(path.join(dir, 'runs', id, 'run.json'), JSON.stringify({ outcome: 'finished', final_url: steps.at(-1).url === SEARCH ? SEARCH_URL : ART_URL })); }
  fs.writeFileSync(path.join(dir, 'inputs/task.yaml'), JSON.stringify({ task: { id: 't', goal: 'Find a plan', start: { url: '/' } } }));
  const vp = { w: 1000, h: 600 };
  fs.writeFileSync(path.join(dir, 'sweep/size-grid.json'), JSON.stringify([
    { screen: 'home', url: '/shop', size: 'laptop', viewport: vp, shot: 'h.png', text: 'Offers & Plans', textRects: [], controlNames: [], flags: [{ kind: 'control-without-name', detail: 'a', box: { x: 5, y: 5, w: 20, h: 20 } }] },
    { screen: 'results', url: '/shop/search?q=plan#top', size: 'laptop', viewport: vp, shot: 'r.png', text: 'Quick answer: open Admin, then Plans', textRects: [], controlNames: [], flags: [] }]));
  fs.writeFileSync(path.join(dir, 'copy.json'), JSON.stringify({ findings: [{ text: 'Quick answer', where: 'x', type: 'jargon', why: 'may be misread', question_for_people: 'q', screen: 'results', size: 'laptop', shot: 'sweep/r.png' }], dropped: [] }));
  const outcome = (groups, extra = {}) => ({ goal: 'Find a plan', groups, by_run: {}, ...extra });
  const grp = (key, url, title, rs, met, o = {}) => ({ key, final_url: url, final_title: title, count: rs.length, runs: rs, met, why: 'The judge reason.', quote: '', ...o });
  const said = rs => rs.map(r => ({ run: r, text: runs[r].at(-1).int || runs[r].at(-1).intention }));
  const main = grp('a', ART_URL, 'Turn on Offers & Plans – Shop', [a1, a2, b1, b2], 'yes', { quote: 'Step 1, step 2' });
  const minor = (met = 'yes', o = {}) => grp('c', SEARCH_URL, 'Search results – Shop', [c1, c2], met, { why: 'The Quick answer box appears to list the steps.', quote: 'Open Admin, then Plans', quote_verified: false, persona_said: said([c1, c2]), ...o });
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([main, minor()])));

  const cands = is.collect(dir);
  const T = (r, step) => cands.find(c => c.run === r && c.step === step), C = text => cands.find(c => c.source === 'copy review' && c.text.startsWith(`"${text}"`)), S = cands.find(c => c.source === 'size check');
  check('counts: collect() hands the outcome to the counting', cands.ctx.outcome?.groups?.length === 2 && cands.every(c => !Object.keys(c).includes('ctx')));

  const issue = (title, evidence, extra = {}) => ({ title, what: 'w', why: 'y', question_for_people: 'q', problem: 'confusion', theme: 'wayfinding', alternative_explanations: ['the test account may differ'], tool_limit_suspected: false, evidence, evidence_terms: [], evidence_kind: 'seen', screenshot_from: evidence[0], ...extra });
  const base = () => ({ issues: [
    issue('tool: first suggestion', [T(a2, 3), T(a2, 4), T(c2, 2), T(c2, 3)].map(c => c.id), { evidence_terms: ['first suggestion'], tool_limit_suspected: true }),
    issue('tool: link miss', [T(b2, 3), T(b2, 4)].map(c => c.id), { evidence_terms: ['offers plans link'], tool_limit_suspected: true }),
    issue('generic phrase', [T(a2, 4).id], { evidence_terms: ['suggested result'] }),
    issue('single words', [T(a2, 4).id], { evidence_terms: ['dropdown', 'zzz not said'] }),
    issue('two terms', [T(a2, 4).id], { evidence_terms: ['dropdown', 'suggestion'] }),
    issue('scroll, model suspects the tool', [T(b1, 3).id], { evidence_terms: ['scroll', 'a list on the page'], evidence_kind: 'doubt', tool_limit_suspected: true }),
    issue('page check with terms that match steps', [S.id], { evidence_terms: ['offers plans link'], tool_limit_suspected: true, theme: 'accessibility' }),
    issue('wording nobody doubted', [C('Quick answer').id], { evidence_terms: ['quick answer'], theme: 'wording' }),
    issue('wording a persona doubted', [C('Quick answer').id], { evidence_terms: ['offers plans link'], theme: 'wording' }),
  ] });
  const out = is.applyMerge(base(), cands), by = t => out.find(i => i.title === t);

  // ---- terms that only name the interface ----
  const G = by('generic phrase'), Sg = by('single words'), P = by('two terms');
  check('counts: a generic phrase that most steps contain counts no run', G.counts.runs === 0 && G.evidence_runs.length === 0 && G.counts.steps === 0);
  check('counts: a single word alone, however common, counts no run', Sg.counts.runs === 0 && Sg.counts.steps === 0);
  check('counts: two distinct terms in one step count that run; a step where the action failed is not "seen"', same(P.evidence_runs, [a1, a2]) && P.counts.runs === 2 && P.counts.steps === 2 && P.counts.personas === 1);

  // ---- a tool issue counts failed steps only ----
  const T1 = by('tool: first suggestion'), T2 = by('tool: link miss');
  check('counts: a tool issue counts the runs with a failed step, not the runs whose steps only mention its words', T1.section === 'tool' && same(T1.evidence_runs, [a2, c2]) && !T1.evidence_runs.includes(a1) && !T1.evidence_runs.includes(c1));
  check('counts: a tool issue reports counts.steps as the number of failed steps', T1.counts.steps === 2 && T1.counts.runs === 2 && T2.counts.steps === 1 && same(T2.evidence_runs, [b2]));
  check('counts: a tool issue is not ranked and says so', T1.rank === null && T1.band === null && /limit of the tool/.test(T1.demoted));
  const Sc = by('scroll, model suspects the tool');
  check('counts: scrolling is not a failed action, so a suspected-tool scroll issue stays a task issue', Sc.section === 'task' && same(Sc.evidence_runs, [b1]) && Sc.band != null);
  check('counts: sectionOf puts a suspected-tool issue in "tool" only when its evidence is failed steps', (() => { const info = failedEvidence => ({ runs: ['r'], failedEvidence, visited: new Set(), visitedAny: new Set() }), ev = [{ source: 'walkthrough', run: 'r' }]; return is.sectionOf({ evidenceCandidates: ev, tool_limit_suspected: true }, info(false)) === 'task' && is.sectionOf({ evidenceCandidates: ev }, info(true)) === 'tool'; })());

  // ---- a page check has no run counts ----
  const F = by('page check with terms that match steps');
  check('counts: a page check has no run counts and no evidence runs, whatever the steps say', F.section === 'page' && same(F.counts, { runs: 0, personas: 0, steps: 0 }) && same(F.evidence_runs, []) && same(F.personas, []) && F.runsWith === 0 && F.cause_key === null);
  check('counts: a page check is not given a count to cross-check', F.count_check.independent === null && F.count_check.ok === true);

  // ---- a wording finding ----
  const W0 = by('wording nobody doubted'), W1 = by('wording a persona doubted');
  check('counts: a wording finding that a persona merely read has 0 runs and goes to "wording_other" with zero counts', W0.section === 'wording_other' && same(W0.counts, { runs: 0, personas: 0, steps: 0 }));
  check('counts: a task wording finding gets the runs where a persona doubted, and the runs that visited its page next to them', W1.section === 'task' && same(W1.evidence_runs, [b2]) && W1.counts.runs === 1 && W1.counts.seen_by_runs === 4);
  check('counts: seen_by_runs is only set on a wording finding in the task section', !('seen_by_runs' in T1.counts) && !('seen_by_runs' in W0.counts) && !('seen_by_runs' in P.counts));

  // ---- the end page issue ----
  const SC = out.filter(i => i.derived === 'shortcut');
  const sc = SC[0];
  check('counts: runs that ended on another page, judged "yes", give one issue', SC.length === 1 && sc.section === 'task' && sc.theme === 'wayfinding' && sc.problem === 'confusion' && same(sc.foundBy, ['walkthrough', 'outcome']));
  check('counts: its title says how many runs reached the goal on which page without opening which (the site name every title ends with is left off)', sc.title === '2 runs reached the goal from the Quick answer on Search results without opening Turn on Offers & Plans');
  check('counts: its evidence runs are exactly that group, and its counts follow', same(sc.evidence_runs, [c1, c2]) && same(sc.counts, { runs: 2, personas: 1, steps: 0 }) && sc.runsWith === 2 && same(sc.personas, ['pC']));
  check('counts: its text is factual: the persona\'s words and the judge\'s quote, with the quote\'s verification state', /2 of 6 runs ended on “Search results”, not on “Turn on Offers & Plans”, where 4 runs ended/.test(sc.what) && /the Quick answer box shows the steps/.test(sc.what) && /Open Admin, then Plans/.test(sc.what) && /did not find this quote/.test(sc.what) && /model judging that end page said the goal was met/.test(sc.what));
  check('counts: why, the open question and the other explanations are as agreed', /summary box instead of the full article, so check that the summary matches the article/.test(sc.why) && /^When you see this box on the results page, what do you do next\?$/.test(sc.question_for_people) && sc.alternative_explanations.some(a => /stopped early/.test(a)) && sc.alternative_explanations.some(a => /judge is a model/.test(a)) && sc.alternative_explanations.some(a => /differ from the full page/.test(a)));
  check('counts: it is ranked in the task section like any other', sc.rank != null && sc.band != null && out.indexOf(sc) < out.findIndex(i => i.section === 'tool'));
  check('counts: counting again (a rebuild) does not add it a second time', is.order(out, 6).filter(i => i.derived === 'shortcut').length === 1 && out.filter(i => i.derived === 'shortcut').length === 1);
  const withQ = is.applyMerge({ issues: [...base().issues, issue('quick answer used', [T(c2, 3).id], { evidence_terms: ['quick answer'] })] }, cands);
  check('counts: no end page issue when an issue already covers that group', withQ.find(i => i.title === 'quick answer used' && same(i.evidence_runs, [c1, c2])) && !withQ.some(i => i.derived === 'shortcut'));
  const wide = is.applyMerge({ issues: [issue('quick answer, wider', [T(c2, 3).id, T(a2, 4).id], { evidence_terms: ['quick answer', 'first suggestion'] })] }, cands);
  check('counts: an issue that covers only a small part of the group does not hide it', wide.some(i => i.derived === 'shortcut'));
  // the other way round: the judge says the smaller group did not get the steps
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([main, minor('no', { why: 'Only a list of results, with no steps.', quote: 'Search results for plan' })])));
  const no = is.applyMerge(base(), is.collect(dir)).find(i => i.derived === 'shortcut');
  check('counts: judged "no", the issue says the runs ended there without the steps, with the judge\'s reason and quote', no && no.title === '2 runs ended on Search results without the steps' && /was not met: Only a list of results, with no steps\./.test(no.what) && /Search results for plan/.test(no.what) && same(no.evidence_runs, [c1, c2]));
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([{ ...main, met: 'no' }, minor('no')])));
  check('counts: no end page issue when the largest group was not judged to meet the goal either', !is.applyMerge(base(), is.collect(dir)).some(i => i.derived === 'shortcut'));
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([main, minor('unknown')])));
  check('counts: no end page issue when the smaller group was not judged', !is.applyMerge(base(), is.collect(dir)).some(i => i.derived === 'shortcut'));
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([{ ...main, runs: [a1, a2, b1], count: 3 }, minor('yes', { runs: [b2, c1, c2], count: 3 })])));
  check('counts: no end page issue when two groups tie for the largest', !is.applyMerge(base(), is.collect(dir)).some(i => i.derived === 'shortcut'));
  // runs that passed through the largest group's page on their way did not skip it
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([grp('s', SEARCH_URL, 'Search results – Shop', [c1, c2, a1], 'yes'), grp('a', ART_URL, 'Turn on Offers & Plans – Shop', [b1, b2], 'yes')])));
  check('counts: no end page issue when every run of the group had opened the largest group\'s page', !is.applyMerge(base(), is.collect(dir)).some(i => i.derived === 'shortcut'));
  fs.rmSync(path.join(dir, 'outcome.json'));
  check('counts: no outcome.json, no end page issue', !is.applyMerge(base(), is.collect(dir)).some(i => i.derived === 'shortcut'));
  fs.writeFileSync(path.join(dir, 'outcome.json'), JSON.stringify(outcome([main, minor()])));

  // ---- the cross-check ----
  check('counts: a tool issue is compared with the runs that have any failed step (3 here)', T1.count_check.independent === 3 && T1.count_check.ok === true && T2.count_check.independent === 3);
  check('counts: a count more than 1 run away from the independent one is flagged, with a note in alternative_explanations', T2.count_check.ok === false && T2.alternative_explanations.includes('The run count may be off: an independent count found 3.') && /3/.test(T2.count_check.note) && !T1.alternative_explanations.some(a => /run count may be off/.test(a)));
  check('counts: counting again does not repeat the note', is.order(out, 6).find(i => i.title === 'tool: link miss').alternative_explanations.filter(a => /run count may be off/.test(a)).length === 1);
  check('counts: a doubt or "seen" issue is compared with the runs whose steps say all of its longest term', P.count_check.independent === 4 && !P.count_check.ok && P.alternative_explanations.some(a => /found 4/.test(a)));
  check('counts: the end page issue is compared with the runs whose recorded end page is that page', sc.count_check.ok === true && sc.count_check.independent === 2);
  const fake = n => ({ runs: Array.from({ length: n }, (_, k) => ({ id: 'r' + k, steps: [{ step: 1, result: 'could not click x' }] })) });
  const cc = (reported, found) => is.countCheck({ section: 'tool', counts: { runs: reported } }, fake(found)).ok;
  check('counts: the threshold is more than 1 run, or more than half of the larger count', cc(1, 2) && cc(6, 6) && cc(2, 3) && !cc(0, 1) && !cc(2, 4) && !cc(1, 3) && cc(0, 0));
  check('counts: an issue with no terms is counted from what it cited, so there is nothing independent to compare', (() => { const o = is.applyMerge({ issues: [issue('old style', [T(a2, 4).id], { evidence_terms: undefined })] }, cands).find(i => i.title === 'old style'); return o.count_check.independent === null && o.count_check.ok === true; })());

  // ---- the appendix says what was checked ----
  fs.writeFileSync(path.join(dir, 'issues.json'), JSON.stringify({ issues: out.map(({ evidenceCandidates, shotCandidate, ...i }) => ({ ...i, evidence: evidenceCandidates.map(c => c.id) })), dropped: [], meta: {} }));
  const r1 = await run('report.mjs', [dir, '--reuse', '--no-open']);
  const html = fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '';
  check('counts: the report builds from the folder, with the end page issue among the task issues' + (r1.c ? ': ' + r1.o.slice(-300) : ''), r1.c === 0 && /2 runs reached the goal from the Quick answer on Search results without opening Turn on Offers &amp; Plans/.test(html));
  const checked = out.filter(i => i.count_check && i.count_check.independent !== null), differ = checked.filter(i => !i.count_check.ok);
  const line = (html.match(/Counts cross-checked against the run steps: ([^<]*)</) || [])[1] || '';
  check('counts: the appendix says how many issues were checked and how many differ, and names them', line.startsWith(`${checked.length} issues checked, ${differ.length} differ (`) && /tool: link miss/.test(line) && differ.length >= 2);
}
