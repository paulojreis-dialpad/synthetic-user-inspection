// Model-free tests for the outcome judge (grouping, success check, judge cap, outcome.json shape) and the walkthrough-size cap.
// The judge is stubbed with SUI_FAKE_JUDGE; nothing here calls a model or a browser.
import YAML from 'yaml';

export default async function ({ check, run, here, tmp, fs, path }) {
  const oc = await import(path.join(here, 'outcome.mjs'));
  const wl = await import(path.join(here, 'wizard-lib.mjs'));
  const ART = 'https://help.example.com/hc/en-us/articles/123-Turn-on-AI-for-Offices';

  // ---- grouping ----
  check('outcome: query, hash and trailing slash are not part of the page', oc.normaliseUrl('https://Help.Example.com/a/b/?q=1#x') === 'https://help.example.com/a/b' && oc.normaliseUrl('https://example.com/') === 'https://example.com/' && oc.normaliseUrl('') === '');
  const r = (id, url, text, size = 'laptop') => ({ id, url, text, size });
  const art = 'Turn on AI for Offices. Admins enable it at company, office and shared line level in Admin Settings, then configure training and live transcripts.';
  const g1 = oc.groupRuns([r('a', ART + '#one', art), r('b', ART + '?q=1#two', art), r('c', ART, art), r('d', 'https://help.example.com/hc/en-us/search?q=ai', 'Search results for ai. 12 results.')]);
  check('outcome: runs that differ only by query or hash share a group, biggest group first', g1.length === 2 && g1[0].runs.length === 3 && g1[1].runs.length === 1 && g1[0].key === ART);
  const g2 = oc.groupRuns([r('a', 'https://app.example.com/#/inbox', 'Inbox: 3 unread messages from Alex, Sam and Priya today'), r('b', 'https://app.example.com/#/settings', 'Settings: profile, notifications, billing and security options for your account')]);
  check('outcome: a hash is kept when it is the only way to tell the pages apart (page text differs)', g2.length === 2 && g2.every(g => /#\/(inbox|settings)$/.test(g.key)));
  check('outcome: with no text to compare, a route-style hash separates pages and a plain anchor does not',
    oc.groupRuns([{ id: 'a', url: 'https://x.example.com/#/a' }, { id: 'b', url: 'https://x.example.com/#/b' }]).length === 2 && oc.groupRuns([{ id: 'a', url: 'https://x.example.com/p#intro' }, { id: 'b', url: 'https://x.example.com/p#usage' }]).length === 1);
  check('outcome: a phone and a laptop on one article with different anchors are still one group', oc.groupRuns([r('a', ART + '#x', art, 'phone'), r('b', ART + '#y', art + ' Extra navigation text only the laptop shows.', 'laptop')]).length === 1);
  check('outcome: a title is made from the address when the run has none', oc.titleFromUrl(ART) === 'Turn on AI for Offices' && oc.titleFromUrl('https://help.example.com/hc/en-us/search') === 'Search');

  const sentence = 'The page appears to give three company-wide steps and shows the toggle in a screenshot.', long = sentence + ' It also notes that the Office step must be done first, before any individual user can be configured at all in the account.';
  check('outcome: a long "why" is cut at a full sentence when there is one, else with an ellipsis, never over 200 characters', oc.shorten(long, 100) === sentence && oc.shorten('word '.repeat(80), 50).length <= 50 && oc.shorten('word '.repeat(80), 50).endsWith('…') && oc.shorten('short', 200) === 'short');

  // ---- walkthrough size cap ----
  const pick = wl.pickWalkSizes;
  check('size cap: up to 3 sizes are all walked', JSON.stringify(pick(['small-laptop', 'phone'])) === '["small-laptop","phone"]' && pick(['phone', 'tablet', 'monitor']).length === 3);
  check('size cap: all 9 presets walk the smallest, the middle one and the largest', JSON.stringify(pick(wl.sizeNames())) === '["phone","laptop","large-monitor"]');
  check('size cap: 4 sizes walk 3, in the order chosen', JSON.stringify(pick(['phone', 'tablet', 'monitor', 'half-window'])) === '["phone","tablet","monitor"]');
  check('size cap: a duplicate size is not counted twice', pick(['phone', 'phone', 'monitor']).length === 2);

  // ---- build writes walk sizes and size-check sizes ----
  const answers = sizes => ({ link: { url: 'https://example.com/app' }, flow: { goal: 'Find where to turn on a feature for the whole company' }, who: { role: 'Office manager at a 40-person company', frequency: 'A few times a year' }, context: { why: 'A new hire starts Monday' }, environment: { sizes }, review: { runs: '3', save_persona: 'no' } });
  const build = async (name, sizes, extra = []) => {
    const af = path.join(tmp, `${name}.yaml`), out = path.join(tmp, name);
    fs.writeFileSync(af, YAML.stringify(answers(sizes)));
    const b = await run('build.mjs', [af, '--out', out, ...extra]);
    let j = {}; try { j = JSON.parse(b.o.slice(b.o.indexOf('{'))); } catch {}
    let t = {}; try { t = YAML.parse(fs.readFileSync(path.join(out, 'test.yaml'), 'utf8')).test; } catch {}
    return { j, t };
  };
  const all = wl.sizeNames();
  const b1 = await build('outcome-build-9', all), b2 = await build('outcome-build-9-all', all, ['--all-sizes-walk']), b3 = await build('outcome-build-2', ['small-laptop', 'phone']);
  check('build: 9 sizes give walkthroughs at 3 and the size check at all 9', b1.t.sizes?.length === 3 && b1.t.sweep_sizes?.length === 9 && b1.j.walkthrough_sizes?.length === 3 && b1.j.size_check_sizes?.length === 9 && b1.j.scope_capped === true);
  check('build: the estimate counts the walkthrough sizes (3 repeats x 3 sizes)', b1.j.runs === 9 && /3 sizes|walkthroughs run at 3/.test(b1.j.note || ''));
  check('build: --all-sizes-walk walks every size', b2.t.sizes?.length === 9 && b2.j.runs === 27 && b2.j.scope_capped === false);
  check('build: 2 sizes are left alone', b3.t.sizes?.length === 2 && b3.t.sweep_sizes?.length === 2 && b3.j.runs === 6 && b3.j.scope_capped === false);

  // ---- outcome.json with the judge stubbed ----
  const mkRun = (name, task, runs) => {
    const dir = path.join(tmp, name); fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true });
    if (task) fs.writeFileSync(path.join(dir, 'inputs/task.yaml'), JSON.stringify({ task }));
    const results = runs.map(x => { const id = `${x.pid || 'p1'}__${x.size || 'laptop'}__r${x.r || 1}`; fs.mkdirSync(path.join(dir, 'runs', id, 'steps'), { recursive: true });
      const rj = { outcome: x.outcome || 'finished', ...(x.url ? { final_url: x.url, final_page_text: x.text ?? art } : {}), ...(x.title ? { final_title: x.title } : {}) };
      fs.writeFileSync(path.join(dir, 'runs', id, 'run.json'), JSON.stringify(rj)); if (x.png) fs.writeFileSync(path.join(dir, 'runs', id, 'steps', x.png), 'png');
      return { pid: x.pid || 'p1', size: x.size || 'laptop', r: x.r || 1, outcome: rj.outcome, id }; });
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results.map(({ id, ...x }) => x)));
    return { dir, ids: results.map(x => x.id) };
  };
  const task = { id: 't', goal: 'Find instructions for turning on AI for the whole company.' };
  const fake = async (v, f) => { const old = process.env.SUI_FAKE_JUDGE; process.env.SUI_FAKE_JUDGE = v; try { return await f(); } finally { if (old === undefined) delete process.env.SUI_FAKE_JUDGE; else process.env.SUI_FAKE_JUDGE = old; } };

  const m1 = mkRun('outcome-run-1', task, [
    { r: 1, url: ART + '#a', title: 'Turn on AI for Offices', png: 'final.png' }, { r: 2, url: ART + '?x=1' }, { r: 3, size: 'phone', url: ART },
    { pid: 'p2', r: 1, url: 'https://help.example.com/hc/en-us/search?q=ai', text: 'Search results', outcome: 'gave_up' }, { pid: 'p2', r: 2, url: 'https://help.example.com/hc/en-us/search?q=ai2', text: 'Search results' },
    { pid: 'p3', r: 1, outcome: 'error' }]);
  const o1 = await fake('yes', () => oc.buildOutcome(m1.dir, {}));
  const onDisk = JSON.parse(fs.readFileSync(path.join(m1.dir, 'outcome.json'), 'utf8'));
  check('outcome.json: goal, two groups with count, runs, met, why and shot, in the documented shape', onDisk.goal === task.goal && onDisk.groups.length === 2 && onDisk.groups.every(g => g.key && g.final_url === g.key && 'final_title' in g && g.count === g.runs.length && ['yes', 'partly', 'no', 'unknown'].includes(g.met) && typeof g.why === 'string' && 'shot' in g));
  check('outcome.json: the biggest group first, titled from run.json when present, from the address otherwise', onDisk.groups[0].count === 3 && onDisk.groups[0].final_title === 'Turn on AI for Offices' && onDisk.groups[1].final_title === 'Search');
  check('outcome.json: the group shot is the final screenshot when one was saved, null when the run has no screenshot', onDisk.groups[0].shot === `runs/${m1.ids[0]}/steps/final.png` && onDisk.groups[1].shot === null);
  check('outcome.json: by_run has every run; an errored run has no group and met "unknown"', Object.keys(onDisk.by_run).length === 6 && onDisk.by_run[m1.ids[5]].group === null && onDisk.by_run[m1.ids[5]].met === 'unknown' && onDisk.by_run[m1.ids[0]].group === onDisk.groups[0].key && onDisk.by_run[m1.ids[0]].met === 'yes');
  check('outcome: the summary line counts completed runs and names the groups', oc.outcomeLine(o1) === 'Outcome: 3 of 5 runs ended on Turn on AI for Offices (met: yes); 2 on Search (met: yes) (1 run ended in an error and is not counted)');
  check('outcome: judging uses one call per group, not per run', onDisk.judge.groups_judged === 2);

  // the success check decides runs that ended success or false_finish
  const sc = { ...task, success_check: { textIncludes: 'shared line' } };
  const m2 = mkRun('outcome-run-2', sc, [{ r: 1, url: ART, outcome: 'success' }, { r: 2, url: ART, outcome: 'false_finish' }, { r: 3, url: ART, outcome: 'finished' }]);
  const o2 = await fake('partly', () => oc.buildOutcome(m2.dir, {}));
  check('success check: success is yes and false_finish is no, said in why; the other run goes to the judge', o2.by_run[m2.ids[0]].met === 'yes' && /success check/.test(o2.by_run[m2.ids[0]].why) && o2.by_run[m2.ids[1]].met === 'no' && /success check/.test(o2.by_run[m2.ids[1]].why) && o2.by_run[m2.ids[2]].met === 'partly');
  check('success check: a group whose runs disagree is "partly"', o2.groups.length === 1 && o2.groups[0].met === 'partly');
  const m2b = mkRun('outcome-run-2b', sc, [{ r: 1, url: ART, outcome: 'success' }, { r: 2, url: ART, outcome: 'success' }]);
  const o2b = await oc.buildOutcome(m2b.dir, {});
  check('success check: a group the check fully decides needs no model and no fake judge', o2b.groups[0].met === 'yes' && o2b.judge.groups_judged === 0);

  // the cost guard
  const many = mkRun('outcome-run-3', task, Array.from({ length: 10 }, (_, i) => ({ r: i + 1, url: `https://help.example.com/page-${i + 1}`, text: `Page number ${i + 1} text` })));
  const o3 = await fake('no', () => oc.buildOutcome(many.dir, {}));
  check('judge cap: at most 8 groups are judged; the rest are "unknown" with why "not judged"', o3.groups.length === 10 && o3.groups.filter(g => g.met === 'no').length === oc.MAX_JUDGED && o3.groups.filter(g => g.met === 'unknown' && g.why === 'not judged').length === 2);

  // no judge, no model, no goal, old run folders
  const o4 = await oc.buildOutcome(m1.dir, { noJudge: true });
  check('--no-judge: groups are still listed, every group is "unknown"', o4.groups.length === 2 && o4.groups.every(g => g.met === 'unknown' && /--no-judge/.test(g.why)) && o4.cost_usd === 0);
  const oldSp = process.env.SUI_PROVIDER; process.env.SUI_PROVIDER = 'sui-no-such-command';
  const o5 = await oc.buildOutcome(m1.dir, {}).finally(() => { if (oldSp === undefined) delete process.env.SUI_PROVIDER; else process.env.SUI_PROVIDER = oldSp; });
  check('no model command: outcome.json is written with met "unknown"', o5.groups.length === 2 && o5.groups.every(g => g.met === 'unknown') && /no model command/.test(o5.judge.note || ''));
  const m6 = mkRun('outcome-run-6', null, [{ r: 1, url: ART }]);
  const o6 = await fake('yes', () => oc.buildOutcome(m6.dir, {}));
  check('a run folder from an older version (no task, no final title, no screenshots) still works', o6.goal === null && o6.groups.length === 1 && o6.groups[0].met === 'unknown' && o6.groups[0].final_title === 'Turn on AI for Offices');
  const m7 = mkRun('outcome-run-7', task, [{ r: 1, outcome: 'budget' }]);
  const o7 = await fake('yes', () => oc.buildOutcome(m7.dir, {}));
  check('a run with no recorded end page is listed, not judged', o7.groups.length === 1 && o7.groups[0].final_url === null && o7.groups[0].met === 'unknown');

  // the command
  const cli = await run('outcome.mjs', [m1.dir, '--no-judge']);
  check('sw outcome prints the one-line summary and writes outcome.json', cli.c === 0 && /^Outcome: 3 of 5 runs ended on Turn on AI for Offices \(met: unknown\)/m.test(cli.o) && fs.existsSync(path.join(m1.dir, 'outcome.json')));
}
