// Model-free tests for the claims layer: every count and section in issues.json comes from the runs' own steps (recount, tool overlap, cause key, sections),
// and every wording finding's quote is checked against the captured page text. The merge model's output is made by hand and fed in as data.
import { pathToFileURL } from 'node:url';

export default async function ({ check, here, tmp, fs, path }) {
  const is = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const cr = await import(pathToFileURL(path.join(here, 'copy-review.mjs')).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ---- a hand-made run folder: 3 runs, 2 personas ----
  const dir = path.join(tmp, 'claims-run');
  fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true }); fs.mkdirSync(path.join(dir, 'sweep'), { recursive: true });
  const st = (step, action, target, result, o = {}) => ({ step, action, target, result, url: o.url || '/shop', intention: o.int || '', shot: `steps/${step}.png`, probe: { looking_for: o.look || 'a plan', expects: o.exp || '', confidence: o.conf ?? 4, confusion: o.cf || 'none' }, ...(o.miss ? { miss: true } : {}) });
  const SEARCH = '/shop/search?q=plan';
  const OK = n => `click on "${n}"`;
  const runs = {
    'pA__laptop__r1': [
      st(1, 'click', 'Search', OK('Search')), st(2, 'type', 'Search', 'type on "Search"'),
      st(3, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { cf: 'slight', int: 'Click the suggestion Offers & Plans' }),
      st(4, 'done', null, '', { url: SEARCH, exp: 'The Quick answer box lists the steps, so I am done.', int: 'Stop' })],
    'pA__laptop__r2': [
      st(1, 'click', 'Search', OK('Search')), st(2, 'type', 'Search', 'type on "Search"'),
      st(3, 'click', 'Offers & Plans link', 'could not click "Offers & Plans link" (TimeoutError: locator.click: Timeout 4000ms exceeded.)', { cf: 'slight', int: 'Click Offers & Plans' }),
      st(4, 'click', 'Suggested result 1 Offers & Plans', OK('Suggested result 1 Offers & Plans'), { cf: 'slight', int: 'Click Offers & Plans again; the Quick answer shows the steps' }),
      st(5, 'scroll_down', null, 'scrolled a list on the page', { url: SEARCH, int: 'Scroll down to read more' }),
      st(6, 'done', null, '', { url: '/shop/plans' })],
    'pB__phone__r1': [
      st(1, 'type', 'search_placeholder', 'type on "search_placeholder"'), st(2, 'press_enter', null, 'pressed Enter'),
      st(3, 'scroll_down', null, 'scrolled a list on the page', { url: SEARCH, cf: 'slight', int: 'Scroll down to see the results' }),
      st(4, 'click', 'Offers & Plans', OK('Offers & Plans'), { url: SEARCH, cf: 'slight', int: 'Click Offers & Plans' }),
      st(5, 'done', null, '', { url: '/shop/plans' })],
  };
  const results = Object.keys(runs).map(id => { const [pid, size, r] = id.split('__'); return { pid, size, r: Number(r.slice(1)), outcome: 'finished' }; });
  fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results));
  for (const [id, steps] of Object.entries(runs)) { fs.mkdirSync(path.join(dir, 'runs', id), { recursive: true }); fs.writeFileSync(path.join(dir, 'runs', id, 'steps.json'), JSON.stringify(steps)); fs.writeFileSync(path.join(dir, 'runs', id, 'run.json'), JSON.stringify({ outcome: 'finished', final_url: '/shop/plans' })); }
  fs.writeFileSync(path.join(dir, 'inputs/task.yaml'), JSON.stringify({ task: { id: 't', goal: 'Find a plan', start: { url: '/' } } }));
  const vp = { w: 1000, h: 600 };
  fs.writeFileSync(path.join(dir, 'sweep/size-grid.json'), JSON.stringify([
    { screen: 'start', url: '/', size: 'laptop', viewport: vp, shot: 's.png', text: 'Welcome to the shop', textRects: [], controlNames: [], flags: [] },
    { screen: 'home', url: '/shop', size: 'laptop', viewport: vp, shot: 'h.png', text: 'Offers & Plans. Compare what you get.', textRects: [], controlNames: [], flags: [{ kind: 'control-without-name', detail: 'a', box: { x: 5, y: 5, w: 20, h: 20 } }] },
    { screen: 'results', url: '/shop/search?q=plan#top', size: 'laptop', viewport: vp, shot: 'r.png', text: 'Quick answer: open Admin, then Plans. Offers & Plans', textRects: [], controlNames: [], flags: [] },
    { screen: 'pricing', url: '/pricing', size: 'laptop', viewport: vp, shot: 'p.png', text: 'Per seat, per month', textRects: [], controlNames: [], flags: [] }]));
  const finding = (text, screen, shot) => ({ text, where: 'x', type: 'jargon', why: 'may be misread', question_for_people: 'q', screen, size: 'laptop', shot: 'sweep/' + shot });
  // copy.json in the newer shape ({ findings, dropped })
  fs.writeFileSync(path.join(dir, 'copy.json'), JSON.stringify({ findings: [finding('Quick answer', 'results', 'r.png'), finding('Per seat', 'pricing', 'p.png'), finding('Offers & Plans', 'home', 'h.png'), finding('Welcome', 'start', 's.png')], dropped: [] }));

  const cands = is.collect(dir);
  const T = (run, step) => cands.find(c => c.run === run && c.step === step);
  const C = text => cands.find(c => c.source === 'copy review' && c.text.startsWith(`"${text}"`));
  const S = cands.find(c => c.source === 'size check');

  // ---- tool failures: a doubt right after a failed action is not a doubt ----
  check('claims: a stumble on a failed step, and the one right after it, are marked as maybe the tool; a clean one is not', T('pA__laptop__r2', 3).maybeTool === true && T('pA__laptop__r2', 4).maybeTool === true && T('pA__laptop__r1', 3).maybeTool === false && T('pB__phone__r1', 4).maybeTool === false);
  check('claims: toolAffected also covers steps from a tool stop on, and a miss', is.toolAffected([{ step: 1 }, { step: 2 }, { step: 3 }], 2, 3) === true && is.toolAffected([{ step: 1, miss: true }, { step: 2 }], 1) === true && is.toolAffected([{ step: 1 }, { step: 2 }], 1) === false);
  check('claims: the tool\'s own advice after a miss ("... a panel that scrolls ...") is not what the persona said', !/scroll/.test(is.stepText({ result: 'no control on the screen matched that description (it may be out of view in a panel that scrolls); look again', probe: { looking_for: 'x' } })) && /timeouterror/.test(is.stepText({ result: 'could not click "a" (TimeoutError: x)' })));

  // ---- terms ----
  check('claims: terms are lowercased, trimmed and deduplicated, with nothing too short or generic, at most 6', same(is.cleanTerms([' Quick  Answer ', 'quick answer', 'AI', 'page', 'a', 'Scroll', 'two words', 'five', 'six', 'seven', 'eight']), ['quick answer', 'scroll', 'two words', 'five', 'six', 'seven']) && same(is.cleanTerms(undefined), []));

  // ---- what the merge model said, as data ----
  const issue = (title, evidence, extra = {}) => ({ title, what: 'w', why: 'y', question_for_people: 'q', problem: 'confusion', theme: 'wording', alternative_explanations: ['the test account may differ'], tool_limit_suspected: false, evidence, evidence_terms: [], evidence_kind: 'seen', screenshot_from: evidence[0], ...extra });
  const merged = { issues: [
    issue('doubt at the plans suggestion', [T('pA__laptop__r1', 3).id, T('pA__laptop__r2', 3).id, T('pA__laptop__r2', 4).id, T('pB__phone__r1', 4).id], { evidence_terms: ['Offers & Plans'], evidence_kind: 'doubt' }),
    issue('quick answer wording', [C('Quick answer').id, T('pB__phone__r1', 3).id], { evidence_terms: ['quick answer', 'the steps'] }),
    issue('needed a scroll', [T('pB__phone__r1', 3).id], { evidence_terms: ['scroll', 'a list on the page'] }),
    issue('click timed out', [T('pA__laptop__r2', 3).id], { evidence_terms: ['could not click'], tool_limit_suspected: true }),
    issue('pricing wording', [C('Per seat').id], { evidence_terms: ['quick answer'] }),
    issue('copy about a page nobody saw', [C('Per seat').id], { evidence_terms: ['zzz not said by anyone'] }),
    issue('copy about the home page', [C('Offers & Plans').id], { evidence_terms: ['offers & plans'] }),
    issue('copy about the start page', [C('Welcome').id], { evidence_terms: ['offers & plans'] }),
    issue('flag', [S.id], { evidence_terms: ['icon'] }),
    issue('old style: no terms, the cited runs are counted', [T('pA__laptop__r1', 3).id, T('pA__laptop__r2', 3).id, T('pA__laptop__r2', 4).id, C('Offers & Plans').id], { evidence_kind: undefined }),
    issue('old style: wording of a visited page', [C('Offers & Plans').id], { evidence_terms: undefined, evidence_kind: undefined }),
    issue('old style: wording of a page nobody visited', [C('Per seat').id], { evidence_terms: undefined, evidence_kind: undefined }),
    issue('old style: mostly the tool', [T('pA__laptop__r2', 3).id, T('pA__laptop__r2', 4).id, T('pB__phone__r1', 4).id], { evidence_terms: undefined, evidence_kind: undefined }),
  ] };
  const out = is.applyMerge(merged, cands), by = t => out.find(i => i.title === t);
  const A = by('doubt at the plans suggestion'), B = by('quick answer wording'), Sc = by('needed a scroll'), Tl = by('click timed out');

  // ---- recount ----
  check('claims: the doubt issue counts only the doubts the tool did not spoil (2 of 4 steps were a failed click or came right after one)', same(A.evidence_runs, ['pA__laptop__r1', 'pB__phone__r1']) && same(A.counts, { runs: 2, personas: 2, steps: 2 }) && A.runsWith === 2);
  check('claims: the overlap with the tool is stated in alternative_explanations, once', A.alternative_explanations.filter(a => /failed or came right after/.test(a)).length === 1 && /2 of 4 matching steps, in 1 run/.test(A.alternative_explanations.join(' ')) && A.alternative_explanations.includes('the test account may differ'));
  const again = is.order(out, 3), A2 = again.find(i => i.title === A.title);
  check('claims: counting again (a rebuild from saved issues) does not repeat the tool note', A2.alternative_explanations.filter(a => /failed or came right after/.test(a)).length === 1);
  check('claims: a run counts when its steps mention a term, even if the model did not cite it, and not when it cited a run that says nothing of the term', same(B.evidence_runs, ['pA__laptop__r1', 'pA__laptop__r2']) && same(Sc.evidence_runs, ['pA__laptop__r2', 'pB__phone__r1']));
  check('claims: personas are the distinct ones behind the runs; a step that matches two terms is one step, a run is never counted twice', B.counts.runs === 2 && B.counts.personas === 1 && B.counts.steps === 2 && same(B.personas, ['pA']) && Sc.counts.personas === 2);
  check('claims: "seen" counts a step the tool may have spoiled (the persona did read the quick answer there)', B.evidence_runs.includes('pA__laptop__r2') && !B.alternative_explanations.some(a => /failed or came right after/.test(a)));
  check('claims: sizes are those of the counted runs', same(A.sizes, ['laptop', 'phone']) && same(B.sizes, ['laptop']));
  check('claims: an issue about the tool counts the failed steps themselves', Tl.section === 'tool' && same(Tl.evidence_runs, ['pA__laptop__r2']) && Tl.counts.steps === 1);
  const none = by('copy about a page nobody saw');
  check('claims: no run mentions the terms: the run counts are 0 and no run is named', same(none.counts, { runs: 0, personas: 0, steps: 0 }) && none.evidence_runs.length === 0 && none.personas.length === 0 && none.runsWith === 0 && none.cause_key === null);
  const old = by('old style: no terms, the cited runs are counted'), oldTool = by('old style: mostly the tool');
  check('claims: without terms the cited runs are counted, minus the doubts the tool may have spoiled when clean ones are left', same(old.evidence_runs, ['pA__laptop__r1']) && old.counts.runs === 1 && same(old.evidence_terms, []));
  check('claims: without terms, mostly-tool evidence goes to the tool section and keeps the clean run only', oldTool.section === 'tool' && same(oldTool.evidence_runs, ['pB__phone__r1']));
  check('claims: without terms nothing can be checked, so a wording finding is a task issue only if some run visited its page', by('old style: wording of a visited page').section === 'task' && by('old style: wording of a visited page').counts.runs === 0 && by('old style: wording of a page nobody visited').section === 'wording_other');
  check('claims: the old "routes" field is gone', out.every(i => !('routes' in i)));

  // ---- cause key ----
  check('claims: the cause key is <action>:<target>:<result head> of the evidence step', is.causeKey({ action: 'click', target: 'Suggested result 1 Offers & Plans', result: 'click on "Suggested result 1 Offers & Plans"' }) === 'click:suggested result 1 offers plans:click on' && is.causeKey({ action: 'click', target: { name: 'Offers & Plans link' }, result: 'could not click "Offers & Plans link" (TimeoutError: x)' }) === 'click:offers plans link:could not click timeouterror');
  check('claims: a "done" with no target and no result gives no cause key', is.causeKey({ action: 'done', target: null, result: '' }) === null);
  check('claims: runs that scrolled the same way share one cause key; the issue states it', Sc.cause_key === 'scroll_down::scrolled a list on the page' && Sc.counts.runs >= 2 && Object.values(Sc.cause_keys).every(k => k === Sc.cause_key));
  check('claims: runs with different keys, or none, give no shared cause', A.cause_key === null && B.cause_key === null && Object.keys(A.cause_keys).length === 2);

  // ---- sections ----
  check('claims: a doubt issue that mixes tool and non-tool evidence stays a task issue and is ranked', A.section === 'task' && A.band != null && by('copy about the home page').section === 'task');
  check('claims: a wording finding about a page a counted run visited is a task issue (query and hash ignored)', B.section === 'task' && C('Quick answer').url === '/shop/search?q=plan#top');
  check('claims: a wording finding about a page no counted run visited, or with 0 runs, is "wording_other"', by('pricing wording').section === 'wording_other' && by('pricing wording').counts.runs === 1 && none.section === 'wording_other' && none.band === null && none.rank === null);
  check('claims: the start page counts as visited by every run', by('copy about the start page').section === 'task');
  check('claims: a size-check-only issue is a page check, even with terms', by('flag').section === 'page' && by('flag').counts.runs === 0);
  check('claims: sections come in order task, tool, wording_other, page', same(out.map(i => i.section), [...out.map(i => i.section)].sort((a, b) => is.SECTIONS.indexOf(a) - is.SECTIONS.indexOf(b))) && same(is.SECTIONS, ['task', 'tool', 'wording_other', 'page']));
  check('claims: issues.json keeps no run data of the candidates (the run data is not saved)', !JSON.stringify(out.map(({ evidenceCandidates, shotCandidate, ...i }) => ({ ...i, evidence: evidenceCandidates.map(c => c.id) }))).includes('"probe"') && cands.every(c => !Object.keys(c).includes('ctx')));
  check('claims: urlKey ignores host, query, hash and a trailing slash', is.urlKey('https://x.com/a/b/?q=1#z') === '/a/b' && is.urlKey('/a/b') === '/a/b' && is.urlKey('https://x.com') === '/');

  // ---- an old run folder: copy.json as a plain list, no task.yaml, no steps ----
  const dir2 = path.join(tmp, 'claims-old'); fs.mkdirSync(path.join(dir2, 'sweep'), { recursive: true });
  fs.writeFileSync(path.join(dir2, 'sweep/size-grid.json'), JSON.stringify([{ screen: 'home', url: '/shop', size: 'laptop', viewport: vp, shot: 'h.png', text: 'Offers', textRects: [], controlNames: [], flags: [] }]));
  fs.writeFileSync(path.join(dir2, 'copy.json'), JSON.stringify([finding('Offers', 'home', 'h.png')]));
  const old2 = is.collect(dir2);
  check('claims: an old copy.json (a plain list) and a run folder with no runs still work', old2.length === 1 && old2[0].source === 'copy review' && cr.readCopy(dir2).dropped.length === 0 && is.applyMerge({ issues: [issue('w', [old2[0].id], { evidence_terms: ['offers'] })] }, old2)[0].section === 'wording_other');
  check('claims: a run folder with no copy.json gives no findings', cr.readCopy(path.join(tmp, 'claims-none')).findings.length === 0);

  // ---- copy review: the quote has to be on the screen it is cited on ----
  const rect = (t, x, y) => ({ t, x, y, w: 200, h: 18 });
  const home = { screen: 'home', size: 'laptop', shot: 'home.png', text: 'Dialpad Meetings. From zero to hero on all things AI Meetings.', textRects: [rect('From zero to hero on all things AI Meetings.', 20, 300)] };
  const article = { screen: 'article', size: 'laptop', shot: 'article.png', text: 'Admin Settings > AI Settings. Toggle on Allow AI to be used company-wide.', textRects: [rect('Toggle on Allow AI to be used company-wide', 30, 200)] };
  const phoneArticle = { screen: 'article', size: 'phone', shot: 'article-phone.png', text: 'Hidden on laptop: Show more', textRects: [] };
  const pool = [article, home, phoneArticle];
  check('claims: a quote is found in the page text or the text lines, ignoring case, spacing and punctuation', cr.quoteIn('zero  TO hero', home) && cr.quoteIn('allow ai to be used company wide', article) && !cr.quoteIn('Zero to hero', article) && !cr.quoteIn('', home) && cr.quoteIn('Toggle on', { text: '', textRects: [rect('Toggle on', 1, 1)] }));
  const fs1 = [{ text: 'From zero to hero on all things AI', where: 'category', type: 'idiom-or-metaphor', why: 'w', question_for_people: 'q' }, { text: 'Allow AI to be used company-wide', where: 'toggle', type: 'jargon', why: 'w', question_for_people: 'q' }, { text: 'Show more', where: 'x', type: 'other', why: 'w', question_for_people: 'q' }, { text: 'A sentence nobody wrote', where: 'x', type: 'other', why: 'w', question_for_people: 'q' }];
  const k = cr.checkQuotes(fs1, article, pool);
  check('claims: a quote cited on the article that is on the home page is moved there (screen, shot, box)', k.kept[0].screen === 'home' && k.kept[0].shot === 'sweep/home.png' && k.kept[0].moved_from === 'article' && k.kept[0].box.y === 300);
  check('claims: a quote that is on its screen stays, with its box', k.kept[1].screen === 'article' && !('moved_from' in k.kept[1]) && k.kept[1].box.y === 200);
  check('claims: a quote found only at another window size is moved to that size', k.kept[2].screen === 'article' && k.kept[2].size === 'phone' && k.kept[2].moved_from === 'article');
  check('claims: a quote found nowhere is dropped and listed with the reason', k.kept.length === 3 && k.dropped.length === 1 && k.dropped[0].text === 'A sentence nobody wrote' && k.dropped[0].screen === 'article' && /not in the text/.test(k.dropped[0].reason));
  // the whole path with the model stubbed: copy.json gets { findings, dropped }
  const dir3 = path.join(tmp, 'claims-copy'); fs.mkdirSync(path.join(dir3, 'sweep'), { recursive: true });
  const cell = (c, shot) => ({ ...c, shot, url: '/' + c.screen, controlNames: [], flags: [] });
  fs.writeFileSync(path.join(dir3, 'sweep/size-grid.json'), JSON.stringify([cell(article, 'article.png'), cell(home, 'home.png')]));
  const askFn = async o => ({ data: { findings: /article/.test(o.images[0]) ? fs1.slice(0, 2).concat(fs1[3]) : [] } });
  const got = await cr.copyReview(dir3, { provider: 'x', model: 'x', askFn });
  const saved = JSON.parse(fs.readFileSync(path.join(dir3, 'copy.json'), 'utf8'));
  check('claims: copy.json lists the findings and the dropped quotes; "Zero to hero" is no longer on the article screen', got.length === 2 && saved.findings.length === 2 && saved.dropped.length === 1 && saved.findings.find(f => /zero to hero/i.test(f.text)).screen === 'home' && saved.findings.every(f => !(f.screen === 'article' && /zero to hero/i.test(f.text))));
  check('claims: readCopy reads both shapes', cr.readCopy(dir3).dropped.length === 1 && cr.readCopy(dir2).findings.length === 1);
}
