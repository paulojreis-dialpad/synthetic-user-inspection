// Tests for the report: geometry helpers, which section an issue goes in, and a model-free build of report.html
// on a tiny hand-made run folder (no model, no network). Loaded by selftest.mjs.
import zlib from 'node:zlib';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = buf => { let c = 0xFFFFFFFF; for (const b of buf) c = crcTable[(c ^ b) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
// A real PNG (a gradient with some noise along the top, so it does not look like a blank loading screen).
function png(w, h, seed = 1) {
  const row = w * 3 + 1, raw = Buffer.alloc(row * h); let s = seed;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * row + 1 + x * 3; s = (s * 1103515245 + 12345) & 0x7fffffff; const n = y < 30 ? s & 255 : 0; raw[o] = (x * 255 / w + n) & 255; raw[o + 1] = (y * 255 / h + n) & 255; raw[o + 2] = (180 + n) & 255; }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

export default async function ({ check, run, here, tmp, fs }) {
  const { clampBox, flagBox, cropRect, scaleBox, sectionOf, order, pageChecks } = await import(pathToFileURL(path.join(here, 'issues.mjs')).href);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const vp = { w: 1000, h: 600 };

  // ---- geometry ----
  check('report: a box inside the window is kept as it is', same(clampBox({ x: 100, y: 50, w: 80, h: 20 }, vp), { x: 100, y: 50, w: 80, h: 20 }));
  check('report: a box that lies left of the window (x=-48) is not drawn', clampBox({ x: -48, y: 18, w: 32, h: 32 }, vp) === null && clampBox({ x: -304, y: 123, w: 107, h: 18 }, vp) === null);
  check('report: a box below the window is not drawn', clampBox({ x: 10, y: 600, w: 50, h: 20 }, vp) === null);
  check('report: a box that sticks out is cut to the window', same(clampBox({ x: -10, y: 590, w: 50, h: 40 }, vp), { x: 0, y: 590, w: 40, h: 10 }));
  check('report: a missing or malformed box gives no box', clampBox(undefined, vp) === null && clampBox({ x: 1, y: 1 }, vp) === null && clampBox({ x: 1, y: 1, w: 5, h: 5 }, null) === null);
  check('report: a flag marked offscreen has no box, even if it has coordinates', flagBox({ offscreen: true, box: { x: 10, y: 10, w: 10, h: 10 } }, vp) === null && flagBox({ box: { x: 10, y: 10, w: 10, h: 10 } }, vp)?.w === 10);
  {
    const frame = { w: 1366, h: 640 }, big = cropRect({ x: 600, y: 300, w: 100, h: 30 }, frame);
    check('report: the crop around a box has padding of 25% of the window width on each side', big.w === 100 + 2 * 341.5 && big.x === 600 + 50 - big.w / 2 || big.w === frame.w);
    const phone = cropRect({ x: 20, y: 318, w: 460, h: 56 }, { w: 500, h: 783 });
    check('report: a crop never leaves the screen and always contains the box', phone.x >= 0 && phone.y >= 0 && phone.x + phone.w <= 500 && phone.y + phone.h <= 783 && phone.x <= 20 && phone.x + phone.w >= 480 && phone.y <= 318 && phone.y + phone.h >= 374);
    const tiny = cropRect({ x: 400, y: 300, w: 20, h: 10 }, { w: 2000, h: 1200 }, { pad: 0 });
    check('report: a crop is at least 320x200 px', tiny.w === 320 && tiny.h === 200 && tiny.x === 250 && tiny.y === 205);
    const small = cropRect({ x: 5, y: 5, w: 20, h: 10 }, { w: 300, h: 150 });
    check('report: on a screen smaller than the minimum the crop is the whole screen', same(small, { x: 0, y: 0, w: 300, h: 150 }));
    const edge = cropRect({ x: 0, y: 0, w: 40, h: 20 }, frame);
    check('report: a box in the corner gives a crop that starts at the corner', edge.x === 0 && edge.y === 0);
  }
  check('report: boxes are scaled by the screenshot width over the window width', same(scaleBox({ x: 10, y: 20, w: 30, h: 40 }, { w: 500, h: 783 }, 1000), { x: 20, y: 40, w: 60, h: 80 }));

  // ---- sections ----
  const cand = (source, extra = {}) => ({ source, runs: source === 'walkthrough' ? ['p__phone__r1'] : [], sizes: ['phone'], ...extra });
  const ev = (...c) => ({ evidenceCandidates: c });
  check('report: size-check-only issues are page checks', sectionOf(ev(cand('size check'), cand('size check'))) === 'page');
  check('report: a size-check issue stays a page check even if the model suspects the tool', sectionOf({ ...ev(cand('size check')), tool_limit_suspected: true }) === 'page');
  check('report: an issue with tool_limit_suspected goes to "probably the tool"', sectionOf({ ...ev(cand('walkthrough')), tool_limit_suspected: true }) === 'tool');
  check('report: an issue whose evidence is mostly maybeTool goes to "probably the tool"', sectionOf(ev(cand('walkthrough', { maybeTool: true }), cand('walkthrough', { maybeTool: true }), cand('walkthrough'))) === 'tool');
  check('report: half of the evidence marked maybeTool is not enough', sectionOf(ev(cand('walkthrough', { maybeTool: true }), cand('walkthrough'))) === 'task');
  check('report: a wording finding is never "probably the tool"', sectionOf({ ...ev(cand('copy review')), tool_limit_suspected: true }) === 'task');
  check('report: a size check plus a walkthrough is a task issue', sectionOf(ev(cand('size check'), cand('walkthrough'))) === 'task');
  {
    const mk = (title, problem, extra, ...c) => ({ title, problem, theme: 'other', ...extra, evidenceCandidates: c });
    const list = [
      mk('page', 'confusion', {}, cand('size check', { runs: [] })),
      mk('tool', 'stops_task', { tool_limit_suspected: true }, cand('walkthrough')),
      mk('cosmetic', 'cosmetic', {}, cand('copy review')),
      mk('stops', 'stops_task', {}, cand('walkthrough')),
      mk('confusion', 'confusion', {}, cand('walkthrough', { runs: ['q__phone__r1'] })),
    ];
    const out = order(list, 10).map(i => i.title);
    check('report: sections come in order task, tool, page; bands only rank inside the task section', same(out, ['stops', 'confusion', 'cosmetic', 'tool', 'page']));
    const tool = list.find(i => i.title === 'tool'), page = list.find(i => i.title === 'page');
    check('report: tool and page issues get no band', tool.band === null && page.band === null && list.find(i => i.title === 'stops').band === 'Persona did not complete the task');
    check('report: a tool-suspected "stops the task" is not shown as stopping the task', tool.section === 'tool' && !/did not complete/i.test(tool.band || ''));
  }
  {
    const grid = [
      { screen: 'home', size: 'phone', viewport: { w: 500, h: 783 }, shot: 'a.png', flags: [{ kind: 'control-without-name', box: { x: -48, y: 18, w: 32, h: 32 } }, { kind: 'control-without-name', box: { x: 40, y: 60, w: 30, h: 30 } }, { kind: 'clipped-text', offscreen: true }] },
      { screen: 'home', size: 'monitor', viewport: { w: 1920, h: 950 }, shot: 'b.png', flags: [{ kind: 'control-without-name', box: { x: 40, y: 60, w: 30, h: 30 } }] },
      { screen: 'other', size: 'phone', viewport: { w: 500, h: 783 }, shot: 'c.png', flags: [{ kind: 'control-without-name', offscreen: true }] },
    ];
    const sc = (kind, screen, sizes) => ({ source: 'size check', kind, screen, sizes, runs: [] });
    const issues = [{ section: 'page', title: 'Merged by the model', evidenceCandidates: [sc('control-without-name', 'home', ['phone', 'monitor']), sc('clipped-text', 'home', ['phone']), sc('control-without-name', 'other', ['phone'])] }, { section: 'task', title: 't', evidenceCandidates: [] }];
    const pc = pageChecks(issues, grid, ['phone', 'monitor']);
    check('report: page checks give one entry per check kind, whatever the model merged', pc.length === 2 && pc[0].kind === 'clipped-text' && pc[1].kind === 'control-without-name');
    const cn = pc[1];
    check('report: a page check lists its sizes once, narrowest first, and counts screens and flags', same(cn.sizes, ['phone', 'monitor']) && cn.screens.length === 2 && cn.flags === 4 && cn.hidden === 2);
    check('report: a page check points only at a flag that can be seen', cn.rep.marks.length === 1 && same(cn.rep.marks[0].box, { x: 40, y: 60, w: 30, h: 30 }) && cn.rep.viewport.w === 500);
    check('report: a page check whose flags are all outside the window says so', pc[0].rep.offscreen === true && pc[0].rep.marks.length === 0);
  }

  // ---- a build on a tiny hand-made run folder ----
  const dir = path.join(tmp, 'report-test'); fs.rmSync(dir, { recursive: true, force: true });
  const put = (rel, data) => { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof data === 'string' || Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1)); };
  const W = 1000, H = 600, id = n => `p1__small-laptop__r${n}`, article = 'https://example.test/hc/articles/12-Turn-on-AI', search = 'https://example.test/hc/search?query=ai';
  put('inputs/task.yaml', 'task:\n  id: t\n  goal: Find how to turn on AI for the company\n');
  put('inputs/persona-p1.yaml', 'persona:\n  id: p1\n  role: Office manager at a small company\n');
  put('results.json', [1, 2, 3, 4].map(n => ({ pid: 'p1', size: 'small-laptop', r: n, outcome: n === 4 ? 'error' : 'finished', final_url: n === 4 ? undefined : n === 3 ? search : article, steps: 3 })));
  const step = (n, extra) => ({ step: n, url: '/', shot: `steps/0${n}.png`, viewport: { w: W, h: H }, probe: { looking_for: 'a search box', expects: 'a list', confidence: 4, confusion: 'none' }, action: 'click', intention: `Click thing ${n}`, result: 'click on "x"', changed: true, ...extra });
  put(`runs/${id(1)}/steps.json`, [
    step(1, { probe: { looking_for: 'a search box', expects: 'a list', confidence: 3, confusion: 'slight' }, intention: 'Click the Search box', result: 'click on "Search"', target: { name: 'Search', tag: 'input', role: 'searchbox', type: 'search', box: { x: 150, y: 80, w: 300, h: 40 }, frame: null } }),
    step(2, { intention: 'Click the first suggestion', result: 'could not click "Turn on AI" (locator.click: Timeout 5000ms exceeded)', target: { name: 'Turn on AI', tag: 'a', role: 'link', type: null, box: { x: 200, y: 300, w: 120, h: 30 }, frame: null } }),
    step(3, { action: 'done', intention: 'Done', result: '' }),
  ]);
  for (const n of [1, 2, 3]) put(`runs/${id(n)}/run.json`, { final_url: n === 3 ? search : article, final_title: n === 3 ? 'Search results' : 'The article', final_shot: 'steps/final.png', window: { w: W, h: H }, dpr: 1, outcome: 'finished' });
  for (const n of [1, 2, 3]) put(`runs/${id(1)}/steps/0${n}.png`, png(W, H, n));
  for (const n of [1, 2, 3]) put(`runs/${id(n)}/steps/final.png`, png(W, H, 10 + n));
  put('sweep/home__small-laptop__z1.png', png(W, H, 99));
  put('sweep/size-grid.json', [{ screen: 'home', url: '/', size: 'small-laptop', zoom: 1, viewport: { w: W, h: H }, shot: 'home__small-laptop__z1.png', dismissed: [], text: 'x'.repeat(400), controlNames: ['a', 'b', 'c', 'd'], flags: [
    { kind: 'control-without-name', detail: 'button "" at (-304,123)', box: { x: -304, y: 123, w: 107, h: 18 } },
    { kind: 'control-without-name', detail: 'button "" at (100,50)', box: { x: 100, y: 50, w: 80, h: 20 } },
    { kind: 'small-touch-target', detail: '"Skip" is 20x18px', box: { x: -48, y: 18, w: 32, h: 32 } },
    { kind: 'clipped-text', detail: '"Long name" is cut', offscreen: true }] }]);
  const cp = { type: 'unexplained-term', why: 'x', question_for_people: 'q?', screen: 'home', size: 'small-laptop', shot: 'sweep/home__small-laptop__z1.png', where: 'card' };
  put('copy.json', [{ ...cp, text: 'Contact Center and Sell', box: { x: 300, y: 200, w: 150, h: 24 } }, { ...cp, text: 'Hidden term', box: { x: -300, y: 10, w: 100, h: 20 } }, { ...cp, text: 'Unlocated term' }]);
  const issue = (title, evidence, extra = {}) => ({ title, what: 'What happens.', why: 'It may matter.', question_for_people: 'Where would you look?', problem: 'confusion', theme: 'wayfinding', alternative_explanations: [], tool_limit_suspected: false, evidence, screenshot_from: evidence[0], ...extra });
  put('issues.json', { issues: [
    issue('TASKISSUE search box', ['T1', 'C1']),
    issue('TOOLISSUE click timed out', ['T2'], { tool_limit_suspected: true }),
    issue('PAGEISSUE names', ['S1']),
    issue('PAGEISSUE rest', ['S2', 'S3']),
    issue('TASKISSUE hidden term', ['C2'], { theme: 'wording' }),
    issue('TASKISSUE unlocated term', ['C3'], { theme: 'wording' }),
  ], dropped: [] });
  put('outcome.json', { goal: 'Find how to turn on AI for the company', groups: [
    { key: 'a', final_url: article, final_title: 'The article', count: 2, runs: [id(1), id(2)], met: 'partly', why: 'Covers offices more than the company.', shot: `runs/${id(1)}/steps/final.png` },
    { key: 'b', final_url: search, final_title: 'Search results', count: 1, runs: [id(3)], met: 'no', why: 'Only a list of results.', shot: `runs/${id(3)}/steps/final.png` }], by_run: {} });

  const r1 = await run('report.mjs', [dir, '--reuse', '--no-open']);
  const html = fs.existsSync(path.join(dir, 'report.html')) ? fs.readFileSync(path.join(dir, 'report.html'), 'utf8') : '';
  check('report: builds from a hand-made run folder' + (r1.c ? ': ' + r1.o.slice(-300) : ''), r1.c === 0 && html.length > 1000);
  const at = s => html.indexOf(s);
  const ids = ['id="outcome"', 'id="issues"', 'id="tool"', 'id="pagechecks"', 'id="people"', 'id="screens"', 'id="appendix"'].map(at);
  check('report: sections come in the agreed order (outcome, task issues, probably the tool, page checks, personas, screens, appendix)', ids.every(n => n > 0) && ids.every((n, k) => !k || n > ids[k - 1]));
  const part = (a, b) => html.slice(at(`id="${a}"`), at(`id="${b}"`));
  check('report: the tool issue sits under "Probably the tool", not among the task issues', part('tool', 'pagechecks').includes('TOOLISSUE') && !part('issues', 'tool').includes('TOOLISSUE'));
  check('report: task issues are in the task section and page checks are not issues', part('issues', 'tool').includes('TASKISSUE search box') && !html.includes('PAGEISSUE') && part('pagechecks', 'people').includes('id="check-2"') && !part('pagechecks', 'people').includes('id="check-3"'));
  check('report: the outcome section says where the runs ended, in counts', /3 runs completed; 2 ended on “The article”, 1 on “Search results”\. 1 more run ended with a tool error/.test(part('outcome', 'issues')));
  check('report: the verdicts say they were judged by a model and not verified', /Partly<\/span> <span class="dim">judged by a model, not verified/.test(html));
  check('report: no percentages or rates appear in the outcome section', !/\d\s*%/.test(part('outcome', 'issues').replace(/style="[^"]*"/g, '')));
  const boxes = [...html.matchAll(/data-box="(-?[\d.]+),(-?[\d.]+),([\d.]+),([\d.]+)"/g)].map(m => m.slice(1).map(Number));
  check('report: boxes are drawn on the screenshots', boxes.length >= 4);
  check('report: no highlight lies outside the window (no x=-304, x=-48 or x=-300)', boxes.every(([x, y, w, h]) => x >= 0 && y >= 0 && x + w <= W && y + h <= H));
  const crops = [...html.matchAll(/data-frame="([\d.]+),([\d.]+)" data-crop="([\d.]+),([\d.]+),([\d.]+),([\d.]+)"/g)].map(m => m.slice(1).map(Number));
  check('report: crops are made, and every crop lies inside its screenshot', crops.length >= 3 && crops.every(([fw, fh, x, y, w, h]) => x >= 0 && y >= 0 && x + w <= fw + 0.01 && y + h <= fh + 0.01 && w >= Math.min(320, fw) - 0.01 && h >= Math.min(200, fh) - 0.01));
  check('report: the control the persona tried to click is named on the crop', /Tried to click: Turn on AI/.test(html) && /Typed in: Search|Clicked: Search/.test(html));
  check('report: a finding whose control is outside the window says "Not visible in this screenshot"', (html.match(/Not visible in this screenshot/g) || []).length >= 2);
  check('report: a finding with no control says "No single control to point at" and quotes the text', /No single control to point at\. Quoted text: “Unlocated term”/.test(html));
  check('report: a sequence issue shows the steps with what the persona intended and what happened', /Step 2: Click the first suggestion → timed out/.test(html) && /One run, step by step/.test(html));
  check('report: pictures are shrunk and embedded once each (under 2 MB, JPEG)', html.length < 2e6 && /data:image\/jpeg;base64/.test(html) && new Set([...html.matchAll(/--i(\d+):url\(/g)].map(m => m[1])).size === (html.match(/--i\d+:url\(/g) || []).length);
  check('report: the appendix shows the size of the file', /This file \(\d+(\.\d)? (MB|KB)\)/.test(html));
  check('report: sizes of a page check are listed once', (html.match(/at: Small laptop/g) || []).length === 3);

  // the same folder without outcome.json: the table is built from the runs and says it is not judged
  fs.rmSync(path.join(dir, 'outcome.json'));
  const r2 = await run('report.mjs', [dir, '--reuse', '--no-open']);
  const h2 = fs.readFileSync(path.join(dir, 'report.html'), 'utf8');
  check('report: without outcome.json the end pages come from the runs and are marked "Not judged"' + (r2.c ? ': ' + r2.o.slice(-200) : ''), r2.c === 0 && /Not judged/.test(h2) && !/judged by a model, not verified<\/span>/.test(h2) && /3 runs completed; 2 ended on “The article”/.test(h2) && /sw outcome/.test(h2));

  // an empty folder still gives a readable report
  const empty = path.join(tmp, 'report-test-empty'); fs.rmSync(empty, { recursive: true, force: true }); fs.mkdirSync(empty, { recursive: true });
  const r3 = await run('report.mjs', [empty, '--no-model', '--no-open']);
  const h3 = fs.existsSync(path.join(empty, 'report.html')) ? fs.readFileSync(path.join(empty, 'report.html'), 'utf8') : '';
  check('report: an empty run folder builds a report with no sections it cannot fill' + (r3.c ? ': ' + r3.o.slice(-200) : ''), r3.c === 0 && /No task issues were flagged/.test(h3) && !h3.includes('id="outcome"') && !h3.includes('id="tool"') && !h3.includes('id="pagechecks"'));
  fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(empty, { recursive: true, force: true });
}
