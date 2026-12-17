// Tests for what the report says and shows: identical personas, outcome disagreement, paths and effort, sections, distinct flags, window sizes, the appendix.
// Model-free: pure helpers from report-lib.mjs, then builds of report.html on a hand-made run folder (no model, no network). Loaded by selftest.mjs.
import zlib from 'node:zlib';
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

export default async function ({ check, run, here, tmp, fs }) {
  const lib = await import(pathToFileURL(path.join(here, 'report-lib.mjs')).href);
  const { collect } = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  // ---- pure helpers ----
  {
    const P = (id, role = 'Office manager at a small company', extra = {}) => ({ id, role, context: { situation: 's' }, knowledge: { known: [], unknown: [] }, evidence: { x: id }, ...extra });
    const alike = lib.personaInfo([P('a'), P('b'), P('c')]);
    check('report2: personas with the same role text are not distinct', alike.sameRole && alike.sameAll && !alike.distinct && alike.n === 3);
    check('report2: the note for identical personas says it once, in plain words', lib.samenessNote(alike, 12).startsWith('These 3 personas have the same role text, so this is one persona repeated 12 times.'));
    const differ = lib.personaInfo([P('a'), P('b', 'IT admin at a bank')]);
    check('report2: personas with different role texts are distinct and get no note', differ.distinct && lib.samenessNote(differ, 4) === '');
    check('report2: the same role with other details changed still counts as one role, and the note says only other details differ', (() => { const i = lib.personaInfo([P('a'), P('b', undefined, { knowledge: { known: ['x'], unknown: [] } })]); return i.sameRole && !i.sameAll && /differ only in other details/.test(lib.samenessNote(i, 2)); })());
    check('report2: one persona is not "distinct" and has no sameness note', !lib.personaInfo([P('a')]).distinct && lib.samenessNote(lib.personaInfo([P('a')]), 3) === '');
    check('report2: persona groups merge identical descriptions and keep every id', same(lib.personaGroups([P('a'), P('b'), P('c', 'Other')]).map(g => g.ids), [['a', 'b'], ['c']]));

    // paths
    check('report2: page kinds are short words', lib.pageKind('/hc/en-us') === 'home' && lib.pageKind('/') === 'home' && lib.pageKind('/hc/en-us/search?query=x') === 'search results' && lib.pageKind('/hc/en-us/articles/12-Turn-on-AI') === 'article' && lib.pageKind('/hc/en-us/sections/5-abc') === 'section page');
    const tgt = (name, tag = 'a', role = '', type = null) => ({ name, tag, role, type });
    const steps = [
      { step: 1, url: '/hc/en-us', action: 'click', target: tgt('Search', 'input', 'searchbox', 'search'), result: 'click on "Search"' },
      { step: 2, url: '/hc/en-us', action: 'type', target: tgt('Search', 'input', 'combobox', 'search'), result: 'type on "Search"' },
      { step: 3, url: '/hc/en-us', action: 'click', target: tgt('Suggested result 1 Turn on AI', 'zd-autocomplete-title'), result: 'could not click "x" (Timeout 5000ms exceeded)' },
      { step: 4, url: '/hc/en-us', action: 'click', target: tgt('Suggested result 1 Turn on AI', 'zd-autocomplete-title'), result: 'click on "x"' },
      { step: 5, url: '/hc/en-us/articles/12-Turn-on-AI', action: 'click', target: tgt('Enable AI for Company'), result: 'click on "Enable AI for Company"' },
      { step: 6, url: '/hc/en-us/articles/12-Turn-on-AI', action: 'done' }];
    check('report2: a run is collapsed to short labels, a failed click is marked, and the run starts at its first page', same(lib.pathLabels(steps, 'https://x.test/hc/en-us/articles/12-Turn-on-AI'), ['home', 'search box', 'typed query', 'suggestion (did not work)', 'suggestion', 'link “Enable AI for Company”', 'done on article']));
    check('report2: a click that leads to another kind of page is labelled by where it led', lib.pathLabels([{ url: '/hc/en-us/search?query=a', action: 'click', target: tgt('Turn on AI for Offices'), result: 'click on "x"' }, { url: '/hc/en-us/articles/1-a', action: 'done' }])[1] === 'link to article');
    const runs = [{ id: 'r1', labels: ['home', 'search box', 'article'] }, { id: 'r2', labels: ['home', 'search box', 'article'] }, { id: 'r3', labels: ['home', 'typed query', 'Enter', 'article'] }, { id: 'r4', labels: [] }];
    const gp = lib.groupPaths(runs);
    check('report2: identical paths merge with a run count; runs without steps are left out', gp.distinct === 2 && gp.runs === 3 && gp.paths[0].count === 2 && same(gp.paths[0].runs, ['r1', 'r2']) && gp.paths[1].count === 1);
    check('report2: the shortest path is the fewest steps among the runs given', (() => { const sp = lib.shortestPath([{ id: 'a', labels: ['x', 'y', 'z'], steps: 5 }, { id: 'b', labels: ['x', 'z'], steps: 4 }, { id: 'c', labels: ['x', 'q'], steps: 4 }]); return sp.steps === 4 && same(sp.runs, ['b', 'c']); })() && lib.shortestPath([]) === null);
    const e = lib.effortStats([{ steps: 4, ms: 30000 }, { steps: 7, ms: 60000 }, { steps: 6, ms: 45000 }]);
    check('report2: steps and time are min, median, max as counts', e.n === 3 && e.steps.min === 4 && e.steps.median === 6 && e.steps.max === 7 && e.ms.median === 45000 && lib.effortStats([{ steps: 3 }]).ms === null);
    check('report2: effort is grouped per persona and size', same(lib.effortByCell([{ pid: 'a', size: 's', steps: 4 }, { pid: 'a', size: 's', steps: 6 }, { pid: 'b', size: 's', steps: 5 }]).map(c => [c.pid, c.n]), [['a', 2], ['b', 1]]));
    check('report2: time is written in seconds, then minutes', lib.fmtMs(48000) === '48 s' && lib.fmtMs(125000) === '2 min 05 s');

    // flags
    const fl = (kind, detail, extra = {}) => ({ kind, detail, ...extra });
    const grid = [];
    for (const size of ['phone', 'tablet', 'monitor']) for (const screen of ['home', 'other']) grid.push({ screen, size, viewport: { w: 500, h: 700 }, flags: [fl('clipped-text', '"Facebook" is cut off with no tooltip', { offscreen: true }), fl('clipped-text', '"YouTube" is cut off with no tooltip', { box: { x: 1, y: 1, w: 5, h: 5 } }), fl('control-without-name', 'button "" at (-48,18) has no text name', { offscreen: true }), fl('control-without-name', 'img "" at (286,704) has no text name', { box: { x: 1, y: 1, w: 5, h: 5 } }), fl('control-without-name', 'img "" at (10,10) has no text name', { box: { x: 1, y: 1, w: 5, h: 5 } })] });
    const df = lib.distinctFlags(grid);
    check('report2: flags are counted once per kind and element across screens and sizes', df.total === 4 && df.raw === 30 && df.screens.length === 2);
    check('report2: unnamed controls are grouped by element type, named ones by their text', same(df.byKind['control-without-name'].map(x => x.label).sort(), ['unnamed button', 'unnamed img']) && df.byKind['clipped-text'].some(x => x.label === 'Facebook' && x.cells === 6 && x.sizes.length === 3));

    // sizes
    const presets = { phone: { width: 360, height: 780 }, 'big-laptop': { width: 1728, height: 990 }, monitor: { width: 1920, height: 950 }, 'large-monitor': { width: 2560, height: 1310 }, 'small-laptop': { width: 1366, height: 640 } };
    const cell = (size, w, h, extra = {}) => ({ screen: 's', size, viewport: { w, h }, zoom: 1, flags: [], ...extra });
    const sg = [cell('phone', 500, 783), cell('small-laptop', 1366, 643), cell('big-laptop', 1728, 949), cell('monitor', 1728, 949), cell('large-monitor', 1728, 949)];
    check('report2: a window more than 5% off its preset counts as clamped, one within 5% does not', lib.isClamped(sg[0], presets.phone) && !lib.isClamped(sg[1], presets['small-laptop']) && !lib.isClamped(sg[2], presets['big-laptop']) && lib.isClamped(sg[3], presets.monitor));
    check('report2: the capture\'s own windowClamped flag wins over the computed one', lib.isClamped({ ...sg[1], windowClamped: true }, presets['small-laptop']) && !lib.isClamped({ ...sg[0], windowClamped: false }, presets.phone));
    check('report2: a zoomed window is compared at the preset size', !lib.isClamped({ viewport: { w: 683, h: 320 }, zoom: 2 }, presets['small-laptop']));
    const wg = lib.windowGroups(sg, presets, ['phone', 'small-laptop', 'big-laptop', 'monitor', 'large-monitor']);
    check('report2: sizes that captured the same window are one group, in size order', wg.length === 3 && same(wg[2].sizes, ['big-laptop', 'monitor', 'large-monitor']) && same(wg[2].clamped, ['monitor', 'large-monitor']));
    check('report2: the note names the shared window and says it was clamped to the screen', /^Big laptop, monitor and large monitor were all captured at 1728x949 because the window was clamped to the screen/.test(lib.windowNote(wg[2], presets, z => ({ 'big-laptop': 'Big laptop', monitor: 'Monitor', 'large-monitor': 'Large monitor' }[z]))) && lib.windowNote(wg[1], presets) === '');

    // goal wording
    check('report2: the goal overlap is the plain words the goal shares with titles and headings, without filler words', same(lib.goalOverlap('Find instructions for turning on Dialpad\'s AI features for my whole company.', ['Turn on Dialpad AI for Offices – Dialpad', 'Enable Dialpad AI for Company']), ['turning', 'dialpad', 'ai', 'company']) && lib.goalOverlap('Cancel the plan', ['Billing']).length === 0);
    check('report2: heading lines are short lines without sentence punctuation', same(lib.headingLines('Enable AI for Company\nThis is a long sentence that ends with a full stop.\nNo\nFAQ list'), ['Enable AI for Company', 'FAQ list']));

    // ranking
    const iss = [{ section: 'task', problem: 'confusion', title: 'few', runsWith: 1, sizes: ['a'], personas: ['a', 'b', 'c'], foundBy: ['walkthrough'], rank: 1 }, { section: 'task', problem: 'confusion', title: 'many', runsWith: 5, sizes: ['a'], personas: ['a'], foundBy: ['walkthrough'], rank: 2 }, { section: 'page', problem: 'cosmetic', title: 'pg', runsWith: 0 }, { section: 'wording_other', title: 'wd', runsWith: 0 }, { section: 'tool', title: 'tl', runsWith: 2 }];
    lib.rankWithoutPersonas(iss);
    check('report2: without distinct personas issues are ranked by runs, not by persona count, and the band says runs', same(iss.map(i => i.title), ['many', 'few', 'tl', 'wd', 'pg']) && iss[0].band === 'Repeated across runs or sizes' && iss[1].band === 'May cause confusion or hesitation');
  }

  // ---- a build on a hand-made run folder ----
  const dir = path.join(tmp, 'report2-test'); fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1)); };
  const read = rel => JSON.parse(fs.readFileSync(path.join(dir, rel), 'utf8'));
  const ROLE = 'Office manager at a small company who runs the phones';
  const pids = ['alpha', 'beta', 'gamma'], sizes = ['small-laptop', 'monitor'], W = { 'small-laptop': { w: 1000, h: 600 }, monitor: { w: 1000, h: 600 } };
  const article = 'https://example.test/hc/en-us/articles/12-Turn-on-AI-for-the-company', results_ = 'https://example.test/hc/en-us/search?query=ai';
  const id = (p, z) => `${p}__${z}__r1`;
  put('inputs/task.yaml', 'task:\n  id: t\n  goal: Find how to turn on AI for the company\n');
  put('inputs/test.yaml', 'test:\n  checks: [sizes, copy, walkthrough]\n  base: https://example.test\n');
  put('inputs/adapter.yaml', 'adapter:\n  id: x\n  start: { base: "https://example.test", url: / }\n  browser:\n    profile: ~/.synthetic-user-inspection/profiles/mytest\n    channel: chrome\n    headless: false\n');
  for (const p of pids) put(`inputs/persona-${p}.yaml`, `persona:\n  id: ${p}\n  role: ${ROLE}\n  context:\n    situation: s\n  knowledge:\n    known: []\n    unknown: []\n`);
  const all = pids.flatMap(p => sizes.map(z => ({ p, z })));
  put('results.json', all.map(({ p, z }) => ({ pid: p, size: z, r: 1, outcome: 'finished', final_url: p === 'gamma' && z === 'monitor' ? results_ : article, steps: 0 })));
  const tg = (name, tag, role, type) => ({ name, tag, role, type, box: { x: 100, y: 80, w: 200, h: 30 }, frame: null });
  const mk = (n, extra) => ({ step: n, url: '/hc/en-us', shot: `steps/0${n}.png`, viewport: W['small-laptop'], probe: { looking_for: 'a', expects: 'b', confidence: 4, confusion: 'none' }, ...extra });
  for (const { p, z } of all) {
    const rid = id(p, z), failedClick = p === 'alpha' && z === 'monitor', stopsOnResults = p === 'gamma' && z === 'monitor';
    const st = [
      mk(1, { action: 'click', intention: 'Click the search box', target: tg('Search', 'input', 'searchbox', 'search'), result: 'click on "Search"', ms: 3000 }),
      mk(2, { action: 'type', intention: 'Type the query', target: tg('Search', 'input', 'combobox', 'search'), typed: 'turn on ai', result: 'type on "Search"', ms: 4000 }),
      ...(failedClick ? [mk(3, { action: 'click', intention: 'Click the suggestion', target: tg('Suggested result 1 Turn on AI', 'zd-autocomplete-title', '', null), result: 'could not click "Suggested result 1" (locator.click: Timeout 5000ms exceeded)', ms: 6000 })] : []),
      mk(failedClick ? 4 : 3, { action: 'click', intention: 'Click the suggestion', probe: { looking_for: 'the article', expects: 'it opens', confidence: 3, confusion: p === 'alpha' || p === 'beta' ? 'slight' : 'none' }, target: tg('Suggested result 1 Turn on AI', 'zd-autocomplete-title', '', null), result: 'click on "Suggested result 1"', ms: 5000 }),
      mk(failedClick ? 5 : 4, { url: stopsOnResults ? '/hc/en-us/search?query=ai' : '/hc/en-us/articles/12-Turn-on-AI-for-the-company', action: 'done', intention: stopsOnResults ? 'Stop; the Quick answer box on the results page lists the steps.' : 'Stop; the section Enable AI for Company lists the steps.' })];
    put(`runs/${rid}/steps.json`, st);
    st.forEach((s, k) => put(`runs/${rid}/${s.shot}`, png(300, 180, k + 1)));
    put(`runs/${rid}/steps/final.png`, png(300, 180, 50));
    put(`runs/${rid}/run.json`, { final_url: stopsOnResults ? results_ : article, final_title: stopsOnResults ? 'Search results' : 'Turn on AI for the company', final_shot: 'steps/final.png', final_page_text: 'Menu item\nEnable AI for Company\nA long sentence about turning things on that goes on and on.', window: W[z], dpr: 1, outcome: 'finished', provider: 'claude', model: 'sonnet', exec_model: 'haiku', headless: false, browser_engine: 'chromium (saved profile)', steps: st.length, duration_ms: st.reduce((a, s) => a + (s.ms || 2000), 0) + 1000 });
  }
  const resultsNow = read('results.json').map(r => ({ ...r, steps: read(`runs/${id(r.pid, r.size)}/run.json`).steps })); put('results.json', resultsNow);
  const shots = ['phone', 'small-laptop', 'big-laptop', 'monitor', 'large-monitor'], vps = { phone: [500, 783], 'small-laptop': [1366, 643], 'big-laptop': [1728, 949], monitor: [1728, 949], 'large-monitor': [1728, 949] };
  const gridCells = [];
  for (const screen of ['home', 'other']) for (const size of shots) {
    const f = `${screen}__${size}__z1.png`; put(`sweep/${f}`, png(400, 250, 7));
    gridCells.push({ screen, url: screen === 'home' ? '/' : '/other', size, zoom: 1, viewport: { w: vps[size][0], h: vps[size][1] }, shot: f, dismissed: [], text: 'x'.repeat(400), controlNames: ['a', 'b', 'c', 'd'], flags: [
      { kind: 'clipped-text', detail: '"Facebook" is cut off with no tooltip', box: { x: 20, y: 40, w: 80, h: 20 } }, { kind: 'clipped-text', detail: '"YouTube" is cut off with no tooltip', offscreen: true },
      { kind: 'control-without-name', detail: 'button "" at (-48,18) has no text name', offscreen: true }, { kind: 'control-without-name', detail: 'img "" at (30,60) has no text name', box: { x: 30, y: 60, w: 40, h: 20 } }] });
  }
  put('sweep/size-grid.json', gridCells);
  put('copy.json', [{ type: 'jargon', why: 'It may be unclear.', question_for_people: 'What does it mean?', screen: 'home', size: 'small-laptop', shot: 'sweep/home__small-laptop__z1.png', where: 'hero', text: 'Knowledge base', box: { x: 50, y: 50, w: 100, h: 20 } }]);
  const cands = collect(dir), idsOf = f => cands.filter(f).map(c => c.id);
  const stumbleIds = idsOf(c => c.kind === 'stumble' && !c.maybeTool), toolIds = idsOf(c => c.kind === 'stumble' && c.maybeTool), copyIds = idsOf(c => c.source === 'copy review'), flagIds = idsOf(c => c.source === 'size check');
  check('report2: the test folder yields the findings the issues below refer to', stumbleIds.length >= 3 && toolIds.length >= 1 && copyIds.length === 1 && flagIds.length >= 2);
  const runsOfIds = ids => [...new Set(ids.flatMap(i => cands.find(c => c.id === i).runs))];
  const issue = (title, evidence, extra = {}) => ({ title, what: 'What happens.', why: 'It may matter.', question_for_people: 'Where would you look?', problem: 'confusion', theme: 'wayfinding', alternative_explanations: [], tool_limit_suspected: false, evidence, screenshot_from: evidence[0], ...extra });
  const taskRuns = runsOfIds(stumbleIds), toolRuns = runsOfIds(toolIds);
  put('issues.json', { issues: [
    issue('TASKISSUE slight doubt at the suggestion', stumbleIds, { section: 'task', evidence_runs: taskRuns, counts: { runs: taskRuns.length, personas: 3, steps: stumbleIds.length }, cause_key: 'click:suggestion', personas: pids }),
    issue('TOOLISSUE click timed out', toolIds, { tool_limit_suspected: true, section: 'tool', evidence_runs: toolRuns, counts: { runs: toolRuns.length, personas: 1, steps: toolIds.length }, cause_key: 'timeout', personas: ['alpha'] }),
    issue('WORDINGISSUE knowledge base', copyIds, { theme: 'wording', section: 'wording_other', evidence_runs: [], counts: { runs: 0, personas: 0, steps: 0 }, cause_key: '', personas: [] }),
    issue('PAGEISSUE flags', flagIds, { section: 'page', theme: 'accessibility' })], dropped: [], meta: { provider: 'claude', review_model: 'review-model-x', copy_review_model: 'review-model-x' } });
  const g = (key, url, title, runs, met, extra) => ({ key, final_url: url, final_title: title, count: runs.length, runs, met, why: 'The judge reason.', shot: `runs/${runs[0]}/steps/final.png`, ...extra });
  const saidOf = runs => runs.map(r => ({ run: r, text: read(`runs/${r}/steps.json`).at(-1).intention }));
  const aRuns = all.filter(x => !(x.p === 'gamma' && x.z === 'monitor')).map(x => id(x.p, x.z)), bRuns = [id('gamma', 'monitor')];
  put('outcome.json', { goal: 'Find how to turn on AI for the company', judge: { provider: 'claude', model: 'judge-model-y' }, groups: [
    g('a', article, 'Turn on AI for the company', aRuns, 'yes', { quote: 'Enable AI for Company: step 1, step 2', agrees: 'yes', persona_said: saidOf(aRuns) }),
    g('b', results_, 'Search results', bRuns, 'no', { why: 'Only a list of results.', quote: 'Quick answer: for an Office', agrees: 'no', persona_said: saidOf(bRuns) })], by_run: {} });

  const build = async () => { const r = await run('report.mjs', [dir, '--reuse', '--no-open']); return { r, html: fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '' }; };
  const { r: r1, html } = await build();
  check('report2: builds from the hand-made folder' + (r1.c ? ': ' + r1.o.slice(-300) : ''), r1.c === 0 && html.length > 1000);
  const at = s => html.indexOf(s);
  const part = (a, b) => html.slice(at(`id="${a}"`), at(`id="${b}"`));
  const text = html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<script>[\s\S]*?<\/script>/g, '').replace(/style="[^"]*"/g, '');

  // personas
  check('report2: identical personas are named once near the top, as one persona repeated N times', /These 3 personas have the same role text, so this is one persona repeated 6 times\./.test(html.slice(0, at('id="outcome"'))) && (html.match(/same role text, so this is one persona repeated/g) || []).length >= 1);
  check('report2: counts are written as runs, never as "of 3 synthetic personas"', /\d+ of 6 runs/.test(part('issues', 'tool')) && !/of 3 synthetic personas/.test(html));
  check('report2: the band says "Repeated across runs" when the personas are the same', /Repeated across runs or sizes/.test(part('issues', 'tool')) && !/Repeated across personas/.test(html) && /then repeated across runs or sizes/.test(part('issues', 'tool')));
  check('report2: each persona id sits next to its role in the people table', /<b>alpha<\/b><br><span class="dim">Office manager at a small company/.test(part('people', 'screens')) && /<b>gamma<\/b>/.test(part('people', 'screens')));
  check('report2: the issue links the runs behind it', /Which runs \(\d+\)/.test(part('issues', 'tool')) && /href="#run-alpha__small-laptop__r1"/.test(part('issues', 'tool')) && /id="run-alpha__small-laptop__r1"/.test(html));
  check('report2: the "same cause" note comes from cause_key and only when 2 or more runs share it', /the same cause in each of these runs \(click:suggestion\)/.test(part('issues', 'tool')) && !/began the same way/.test(html));

  // outcome
  const outcome = part('outcome', 'issues');
  check('report2: where the persona and the judge disagree the report says so and shows both', /The persona and the judge disagree/.test(outcome) && /Stop; the Quick answer box on the results page lists the steps\./.test(outcome) && /Only a list of results\./.test(outcome) && /Quick answer: for an Office/.test(outcome));
  check('report2: a disagreement never gets a bare Yes/No badge', !/class="verdict v-no"/.test(outcome) && !/class="verdict v-yes">No</.test(outcome) && /class="verdict v-disagree"/.test(outcome));
  check('report2: the persona\'s statement and the judge\'s quote sit beside the verdict that agrees, still "judged by a model, not verified"', /Yes<\/span> <span class="dim">judged by a model, not verified/.test(outcome) && /What the persona said when it stopped/.test(outcome) && /On the page: “Enable AI for Company: step 1, step 2”/.test(outcome));

  // paths and effort
  const paths = part('paths', 'issues');
  check('report2: the paths block counts distinct paths over runs', /3 distinct paths across 6 runs/.test(paths));
  check('report2: identical paths are merged with a run count', /<b>4 runs:<\/b> <span class="seq">home &gt; search box &gt; typed query &gt; suggestion &gt; done on article<\/span> <span class="dim">\(4 steps\)<\/span>/.test(paths));
  check('report2: a click that did not work is a step in its own path', /suggestion \(did not work\) &gt; suggestion &gt; done on article/.test(paths));
  check('report2: the shortest path seen is given in steps, from runs judged to meet the goal', /The shortest path seen: <b>4 steps<\/b>/.test(paths) && /a model judged to meet the goal/.test(paths));
  check('report2: steps and time per run are min / median / max per persona and size', /<th scope="row"><b>alpha<\/b><br>/.test(paths) && /steps <span class="nw">4 \/ 4\.5 \/ 5<\/span>/.test(paths) && /time <span class="nw">\d+ s \/ [\d.]+ s \/ \d+ s<\/span>/.test(paths) && /All personas/.test(paths));
  check('report2: each run is listed with its steps and time', /Each run \(6\)/.test(paths) && (paths.match(/<tr id="run-/g) || []).length === 6 && /\d+ s<\/td>/.test(paths));

  // sections
  const wordingPart = part('wording', 'pagechecks'), pagePart = html.slice(at('id="pagechecks"'), at('id="people"'));
  check('report2: wording findings of other pages sit in their own section, folded, with a one-line count', /<details class="fold"><summary>1 finding, not tied to what the personas did<\/summary>/.test(wordingPart) && wordingPart.includes('WORDINGISSUE') && !part('issues', 'tool').includes('WORDINGISSUE'));
  check('report2: page checks are folded by default and say how many distinct flags on how many screens', /<details class="fold"><summary>4 distinct flags on 2 screens, in 2 kinds of check<\/summary>/.test(pagePart));
  check('report2: the task and tool issues stay open and in their own sections', part('issues', 'tool').includes('TASKISSUE') && part('tool', 'wording').includes('TOOLISSUE') && !/<details class="fold"/.test(part('issues', 'wording')));
  check('report2: the nav lists the new sections', /href="#wording"/.test(html) && /href="#paths"/.test(html));

  // flags and sizes
  check('report2: page checks say "N distinct flags on M screens", not flags times screens times sizes', /2 distinct flags on 2 screens/.test(pagePart) && !/\b(40|20) flags?\b/.test(pagePart) && /\(2 screens\)/.test(pagePart));
  check('report2: sizes that captured the same window are listed once in a page check', /Big laptop, Monitor and Large monitor <span class="dim">\(the same 1728x949 window\)<\/span>/.test(pagePart));
  check('report2: the clamped-window note is in the screens section and under problems with the tool', (html.match(/Big laptop, monitor and large monitor were all captured at 1728x949 because the window was clamped to the screen/g) || []).length >= 2 && /Problems with the tool itself \(\d+\)/.test(html));
  check('report2: screens by size shows each distinct window once with every size name', /Big laptop, Monitor, Large monitor <span class="dim">1728x949, one window<\/span>/.test(part('screens', 'appendix')) && !/>Monitor <span class="dim">1728x949/.test(part('screens', 'appendix')) && !/>Large monitor <span class="dim">1728x949/.test(part('screens', 'appendix')));

  // people table
  check('report2: the people table caption matches its cells (repeats and steps), not "steps in brackets"', /number of repeats in brackets and the steps each run took/.test(part('people', 'screens')) && !/steps taken in brackets/.test(html) && /steps? 4/.test(part('people', 'screens')));

  // appendix
  const app = html.slice(at('id="appendix"'));
  check('report2: the appendix names the persona model and the control-picking model', /Synthetic persona<\/b> \(decides what to do\): model sonnet via claude/.test(app) && /Control picking<\/b>[^<]*\(turns[^)]*\): model haiku/.test(app));
  check('report2: the appendix says visible window and saved profile, by profile name only', /Browser<\/b>: a visible window/.test(app) && /Saved browser profile<\/b>: yes \(mytest\)/.test(app) && !/synthetic-user-inspection\/profiles/.test(app));
  check('report2: the appendix names the judge, merge and wording-review models', /End-page judge<\/b>: model judge-model-y via claude/.test(app) && /Merging findings and wording review<\/b>: model review-model-x via claude/.test(app));
  check('report2: the appendix gives repeats, and the identical-persona line', /Repeats<\/b>: 1 per persona and size; 6 runs in all\. These 3 personas have the same role text/.test(app));
  check('report2: the appendix lists the goal words that also appear in the answer page headings', /The goal shares these words with the answer page: turn, ai, company\./.test(app));
  check('report2: the persona appendix lists the three ids once for the one description', /<b>alpha<\/b>, <b>beta<\/b>, <b>gamma<\/b>/.test(app));

  // no rates anywhere in the text
  check('report2: no percentages or rates appear anywhere in the report text', !/\d\s*%/.test(text) && !/\bper cent\b/i.test(text));
  check('report2: the honesty text is still there', /Hypotheses for a designer to review\. Not test results\./.test(html) && /What this can't tell you/.test(html) && /judged by a model, not verified/.test(html));
  check('report2: the file stays small', html.length < 6e6);

  // ---- the same folder with different roles: persona counts come back ----
  put('inputs/persona-beta.yaml', 'persona:\n  id: beta\n  role: IT admin at a bank\n  context:\n    situation: s\n');
  const { html: h2 } = await build();
  check('report2: with different role texts the sameness note is gone and persona counts are shown with ids', !/same role text/.test(h2) && /\d of 3 synthetic personas: <b>alpha<\/b>/.test(h2) && /Repeated across personas, runs or sizes/.test(h2));
  put('inputs/persona-beta.yaml', `persona:\n  id: beta\n  role: ${ROLE}\n  context:\n    situation: s\n  knowledge:\n    known: []\n    unknown: []\n`);

  // ---- an older folder: none of the new fields ----
  const oi = read('issues.json'); for (const i of oi.issues) { delete i.section; delete i.counts; delete i.evidence_runs; delete i.cause_key; delete i.personas; } delete oi.meta; put('issues.json', oi);
  const oo = read('outcome.json'); for (const x of oo.groups) { delete x.persona_said; delete x.quote; delete x.agrees; } delete oo.judge; put('outcome.json', oo);
  const { r: r3, html: h3 } = await build();
  check('report2: an older folder with none of the new fields still builds' + (r3.c ? ': ' + r3.o.slice(-300) : ''), r3.c === 0 && h3.length > 1000);
  check('report2: for an older folder the persona\'s words come from the run, and the disagreement is worked out from "claimed done"', /What the persona said when it stopped/.test(h3) && /The persona and the judge disagree/.test(h3) && /Worked out here from “claimed done”/.test(h3));
  check('report2: for an older folder the appendix says what it does not know', /End-page judge<\/b>: a model; which one is not recorded/.test(h3) && /not recorded in this folder/.test(h3));
  check('report2: an older folder still shows each distinct window once (the clamp is worked out from the preset)', /Big laptop, Monitor, Large monitor <span class="dim">1728x949, one window/.test(h3));

  // ---- without any steps or outcome the block is simply left out ----
  fs.rmSync(path.join(dir, 'outcome.json'));
  for (const { p, z } of all) fs.rmSync(path.join(dir, 'runs', id(p, z), 'steps.json'));
  const { r: r4, html: h4 } = await build();
  check('report2: runs without steps.json build without a path block' + (r4.c ? ': ' + r4.o.slice(-200) : ''), r4.c === 0 && !h4.includes('id="paths"') && /Not judged/.test(h4));
  fs.rmSync(dir, { recursive: true, force: true });

  // ---- combine: persona-*.yaml folders, and two folders that use the same persona id ----
  {
    const root = path.join(tmp, 'combine2-test'); fs.rmSync(root, { recursive: true, force: true });
    const w = (f, d) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof d === 'string' ? d : JSON.stringify(d)); };
    for (const n of ['one', 'two']) {
      const d = path.join(root, n);
      w(path.join(d, 'inputs/persona-pat.yaml'), 'persona:\n  id: pat\n  role: Office manager\n');
      w(path.join(d, 'inputs/task.yaml'), 'task:\n  goal: g\n');
      w(path.join(d, 'results.json'), [{ pid: 'pat', size: 'small-laptop', r: 1, outcome: 'finished', steps: 2 }]);
      w(path.join(d, 'runs/pat__small-laptop__r1/steps.json'), [{ step: 1, url: '/', action: 'done', ms: 10 }]);
      w(path.join(d, 'runs/pat__small-laptop__r1/run.json'), { duration_ms: 1234, window: { w: 1366, h: 643 } });
      w(path.join(d, 'sweep/size-grid.json'), []);
    }
    const out = path.join(root, 'out'), r = await run('combine.mjs', [path.join(root, 'one'), path.join(root, 'two'), '--out', out, '--no-report']);
    const res = fs.existsSync(path.join(out, 'results.json')) ? JSON.parse(fs.readFileSync(path.join(out, 'results.json'), 'utf8')) : [];
    check('report2: combine reads persona-*.yaml folders and keeps each persona id unique' + (r.c ? ': ' + r.o.slice(-200) : ''), r.c === 0 && same(res.map(x => x.pid), ['pat', 'pat-2']) && fs.existsSync(path.join(out, 'inputs/persona-pat-2.yaml')) && /id: pat-2/.test(fs.readFileSync(path.join(out, 'inputs/persona-pat-2.yaml'), 'utf8')));
    check('report2: combine carries each run folder with its steps and time under the new persona id', res.every(x => fs.existsSync(path.join(out, 'runs', `${x.pid}__small-laptop__r1`, 'steps.json'))) && JSON.parse(fs.readFileSync(path.join(out, 'runs/pat-2__small-laptop__r1/run.json'), 'utf8')).duration_ms === 1234);
    fs.rmSync(root, { recursive: true, force: true });
  }
}
