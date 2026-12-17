// Model-free tests for: the outcome judge's evidence rules (quotes, second look, persona claims, agrees), persona warnings, step timing.
// The judge is stubbed with SUI_FAKE_JUDGE (JSON { first, second }); the walk uses a stub `claude` command. Nothing here calls a model.
import os from 'node:os';
import YAML from 'yaml';
import { spawn } from 'node:child_process';

export default async function ({ check, run, here, fixture, tmp, fs, path }) {
  const oc = await import(path.join(here, 'outcome.mjs'));
  const wl = await import(path.join(here, 'wizard-lib.mjs'));

  // ---- quotes ----
  const page = 'Search results\nTo turn on Dialpad AI for your Company:\n• Ensure you’re a Company Admin.\nGo to Dialpad Admin Settings → Company Settings.\n358 results for "turn on AI for my company"';
  check('quote: found regardless of case and spacing', oc.quoteInText('TO TURN ON dialpad AI   for your company', page));
  check('quote: curly and straight apostrophes match', oc.quoteInText("Ensure you're a Company Admin", page) && oc.quoteInText('358 results for “turn on AI for my company”', page));
  check('quote: "…" skips text in order, and not out of order', oc.quoteInText('Go to Dialpad Admin Settings … Company Settings', page) && !oc.quoteInText('Company Settings ... Go to Dialpad Admin Settings', page));
  check('quote: text that is not on the page, an empty quote and a very short one are not found', !oc.quoteInText('Toggle on Allow AI to be used company-wide', page) && !oc.quoteInText('', page) && !oc.quoteInText('AI', page) && !oc.quoteInText('anything long enough here', ''));
  check('quote: any one of several page texts will do', oc.quoteInText('only on the second page text', ['first text', 'there is only on the second page text here']));

  // ---- agrees ----
  const A = oc.agreesLogic;
  check('agrees: satisfied + yes and gave up + no agree', A('satisfied', 'yes') === 'yes' && A('unsatisfied', 'no') === 'yes');
  check('agrees: satisfied + no and gave up + yes disagree', A('satisfied', 'no') === 'no' && A('unsatisfied', 'yes') === 'no');
  check('agrees: partly, unknown or no statement are "unknown"', A('satisfied', 'partly') === 'unknown' && A('satisfied', 'unknown') === 'unknown' && A(null, 'yes') === 'unknown' && A('unsatisfied', 'partly') === 'unknown');
  check('agrees: a group disagrees when any run does, agrees when some do and none disagree', oc.agreesGroup(['yes', 'no', 'unknown']) === 'no' && oc.agreesGroup(['yes', 'unknown']) === 'yes' && oc.agreesGroup(['unknown']) === 'unknown' && oc.agreesGroup([]) === 'unknown');

  // ---- what the persona said ----
  const doneStep = { step: 4, action: 'done', intention: 'Stop; the Quick answer box lists the steps.', probe: { looking_for: 'Steps for the whole company', expects: 'The Quick answer box already gives the steps.' }, memory_note: 'Searched twice; the box has what I need.' };
  const st = oc.personaStated([{ step: 1, action: 'type' }, doneStep]);
  check('persona said: a final "done" step gives the claim, what it looked for and its notes', st.stance === 'satisfied' && /Quick answer box lists the steps/.test(st.text) && /already gives the steps/.test(st.text) && st.looking_for === 'Steps for the whole company' && /Searched twice/.test(st.note));
  check('persona said: "give_up" is unsatisfied; any other last step, or no steps, says nothing', oc.personaStated([{ step: 1, action: 'give_up', intention: 'Nothing fits.' }]).stance === 'unsatisfied' && oc.personaStated([{ step: 1, action: 'click' }]) === null && oc.personaStated([]) === null && oc.personaStated(undefined) === null);

  // ---- settling the judge's looks ----
  const R = oc.resolveLook, S = oc.settleLooks;
  const look = (met, quote, quote_source = 'page_text', extra = {}) => ({ met, why: 'Because.', quote, quote_source, ...extra });
  check('verdict: an empty quote means "unknown", whatever the verdict', ['yes', 'partly', 'no'].every(m => { const r = R(look(m, '  '), [page]); return r.met === 'unknown' && r.why === oc.NO_EVIDENCE; }));
  check('verdict: a "no" whose quoted text is not on the page becomes "unknown" with why "the judge could not point to evidence"', (() => { const r = R(look('no', 'This page only lists search results and nothing else'), [page]); return r.met === 'unknown' && r.why === 'the judge could not point to evidence' && r.quote_verified === false; })());
  check('verdict: a quote that is on the page keeps its verdict and is marked verified', (() => { const r = R(look('no', '358 results for "turn on AI for my company"'), [page]); return r.met === 'no' && r.quote_verified === true; })());
  check('verdict: a screenshot quote cannot be checked against the text and is kept (verified is null)', (() => { const r = R(look('yes', 'A Quick answer box at the top lists three steps', 'screenshot'), [page]); return r.met === 'yes' && r.quote_verified === null && r.quote_source === 'screenshot'; })());
  check('verdict: a "yes" with a text quote that is not on the page is kept but marked not verified', (() => { const r = R(look('yes', 'Toggle on Allow AI to be used company-wide'), [page]); return r.met === 'yes' && r.quote_verified === false; })());
  const noFound = look('no', '358 results for "turn on AI for my company"');
  check('second look: a "no" is kept only after a second look that also says "no" and lists nothing', (() => { const r = S({ first: noFound, second: look('no', '358 results for "turn on AI for my company"', 'page_text', { places: [] }), texts: [page] }); return r.met === 'no' && r.looks === 2 && !r.places.length; })());
  check('second look: a second look that finds a place with steps overrides the "no"; the first verdict stays on record', (() => { const r = S({ first: noFound, second: look('yes', 'A Quick answer box at the top lists three steps', 'screenshot', { places: [{ where: 'top of the page', says: 'Toggle on Allow AI', gives_steps: true }, { where: 'footer', says: 'Contact us', gives_steps: false }] }), texts: [page] }); return r.met === 'yes' && r.looks === 2 && r.places.length === 1 && r.judge_first.met === 'no' && /Quick answer/.test(r.quote); })());
  check('second look: "no" that lists a place with steps is "unknown"', S({ first: noFound, second: look('no', '358 results for "turn on AI for my company"', 'page_text', { places: [{ where: 'top', says: 'Toggle on Allow AI', gives_steps: true }] }), texts: [page] }).met === 'unknown');
  check('second look: when it did not finish, "no" is not kept', (() => { const r = S({ first: noFound, second: null, secondFailed: true, texts: [page] }); return r.met === 'unknown' && /did not finish/.test(r.why) && r.looks === 1; })());
  check('second look: a first look that is not "no" needs no second look', S({ first: look('yes', 'A box lists the steps', 'screenshot'), texts: [page] }).looks === 1);
  check('second look: a "no" with no evidence goes straight to "unknown" without a second look', (() => { const r = S({ first: look('no', 'This quote is not anywhere in the page text'), second: look('yes', 'x'.repeat(20), 'screenshot'), texts: [page] }); return r.met === 'unknown' && r.looks === 1; })());

  // ---- what the judge receives ----
  const long = 'Intro. ' + 'Filler sentence about the help centre. '.repeat(380) + 'LAST-LINE-OF-THE-PAGE', many = oc.FINAL_TEXT_CAP;
  const g = { key: 'https://help.example.com/search', title: 'Search results', shots: ['runs/a/steps/final.png', 'runs/b/steps/final.png'], texts: [{ label: 'a, laptop', text: long }],
    runs: [{ id: 'a', said: { stance: 'satisfied', text: 'Stop; the Quick answer box lists the steps.', looking_for: 'Steps for the whole company', note: '' } }, { id: 'b', said: { stance: 'satisfied', text: 'The answer box at the top is enough.', looking_for: '', note: 'Opened nothing else.' } }, { id: 'c', said: null }] };
  const pr = oc.buildJudgePrompt({ goal: 'Find the steps.', persona: 'Office manager', g });
  check('judge prompt: it carries the persona\'s stated reason for every run in the group and what it looked for', /Quick answer box lists the steps/.test(pr) && /answer box at the top is enough/.test(pr) && /Steps for the whole company/.test(pr) && /Opened nothing else/.test(pr) && /2 runs on this page/.test(pr));
  check('judge prompt: the full page text goes in (well past the old 2,500 characters)', long.length > 14000 && pr.includes('Filler sentence about the help centre.') && pr.includes(long.slice(0, 11000)) && !pr.includes('LAST-LINE-OF-THE-PAGE') && pr.includes(long.slice(0, many).slice(-50)) && many === 12000);
  check('judge prompt: both screenshots are named, and a quote is asked for', /2 screenshots/.test(pr) && /runs\/b\/steps\/final\.png/.test(pr) && /Never leave it empty/.test(pr) && /screenshot is the first thing to check|Look at the screenshot first/.test(pr));
  const pr2 = oc.buildJudgePrompt({ goal: 'Find the steps.', persona: '', g, retry: true, firstWhy: 'Only a list of results.' });
  check('judge prompt: the second look asks for every place that gives steps and repeats the first reason', /EVERY place/.test(pr2) && /Only a list of results/.test(pr2) && /gives_steps/.test(pr2));
  check('judge prompt: with no statement from the persona it says so', /own reason for stopping was not saved/.test(oc.buildJudgePrompt({ goal: 'g', g: { ...g, runs: [{ id: 'z', said: null }] } })));

  // ---- outcome.json with the judge stubbed ----
  const SEARCH = 'https://help.example.com/hc/en-us/search?query=turn+on+ai';
  const body = 'Skip to main content\nSearch results\n358 results for "turn on AI for my company"\nTurn on Dialpad AI for Offices & Shared Lines\n' + 'More result snippets. '.repeat(250);
  const task = { id: 't', goal: 'Find instructions for turning on AI for the whole company.' };
  const mk = (name, runs, withTask = true) => {
    const dir = path.join(tmp, name); fs.mkdirSync(path.join(dir, 'inputs'), { recursive: true });
    if (withTask) fs.writeFileSync(path.join(dir, 'inputs/task.yaml'), JSON.stringify({ task }));
    const results = runs.map(x => {
      const id = `${x.pid}__${x.size || 'laptop'}__r${x.r || 1}`, d = path.join(dir, 'runs', id); fs.mkdirSync(path.join(d, 'steps'), { recursive: true });
      fs.writeFileSync(path.join(d, 'run.json'), JSON.stringify({ outcome: x.outcome || 'finished', final_url: SEARCH, final_title: 'Search results', final_page_text: x.text ?? body }));
      fs.writeFileSync(path.join(d, 'steps/final.png'), 'png');
      if (x.steps) fs.writeFileSync(path.join(d, 'steps.json'), JSON.stringify(x.steps));
      return { pid: x.pid, size: x.size || 'laptop', r: x.r || 1, outcome: x.outcome || 'finished', id };
    });
    fs.writeFileSync(path.join(dir, 'results.json'), JSON.stringify(results.map(({ id, ...x }) => x)));
    return { dir, ids: results.map(x => x.id) };
  };
  const fake = async (v, f) => { const old = process.env.SUI_FAKE_JUDGE; process.env.SUI_FAKE_JUDGE = typeof v === 'string' ? v : JSON.stringify(v); try { return await f(); } finally { if (old === undefined) delete process.env.SUI_FAKE_JUDGE; else process.env.SUI_FAKE_JUDGE = old; } };
  const doneRun = (pid, intention, extra = {}) => ({ pid, steps: [{ step: 1, action: 'type', intention: 'type a search' }, { step: 2, action: 'done', intention, probe: { looking_for: 'Instructions to turn on AI for the whole company', expects: 'The Quick answer lists the steps.' }, ...extra }] });
  const read = dir => JSON.parse(fs.readFileSync(path.join(dir, 'outcome.json'), 'utf8'));

  // the case from the review: two runs stopped on a results page whose Quick answer box is in the screenshot but not in the page text
  const J1 = { first: look('no', '358 results for "turn on AI for my company"'), second: look('yes', 'A Quick answer box at the top lists three steps ending "Toggle on Allow AI to be used company-wide"', 'screenshot', { places: [{ where: 'box at the top of the page', says: 'Toggle on Allow AI to be used company-wide', gives_steps: true }] }) };
  const m1 = mk('judge-run-1', [doneRun('p1', 'Stop; the Quick answer box at the top lists the steps.'), { ...doneRun('p2', 'Stop. The Quick answer lists the steps.'), size: 'phone' }]);
  const o1 = await fake(J1, () => oc.buildOutcome(m1.dir, {}));
  const d1 = read(m1.dir), g1 = d1.groups[0];
  check('outcome.json: a first "no" that the second look overturns ends as "yes", with the quote, its source, the places and the first verdict', g1.met === 'yes' && g1.looks === 2 && g1.quote_source === 'screenshot' && /Quick answer box/.test(g1.quote) && g1.places.length === 1 && g1.judge_first.met === 'no' && d1.judge.second_looks === 1);
  check('outcome.json: persona_said lists {run, text} for every run that said it was done', Array.isArray(g1.persona_said) && g1.persona_said.length === 2 && g1.persona_said.every(x => m1.ids.includes(x.run) && /Quick answer/.test(x.text)) && g1.persona_gave_up.length === 0);
  check('outcome.json: by_run has the persona\'s words as a string, its stance and agrees', d1.by_run[m1.ids[0]].persona_said.includes('Quick answer box at the top') && d1.by_run[m1.ids[0]].persona_stance === 'satisfied' && d1.by_run[m1.ids[0]].agrees === 'yes' && g1.agrees === 'yes');
  check('outcome.json: both final screenshots are listed for the group', g1.shots.length === 2 && g1.shots[0] === g1.shot && g1.shots.every(x => /steps\/final\.png$/.test(x)));

  // the judge stays at "no" and the persona said it was done: they disagree, both on record
  const J2 = { first: look('no', '358 results for "turn on AI for my company"'), second: look('no', '358 results for "turn on AI for my company"', 'page_text', { places: [] }) };
  const m2 = mk('judge-run-2', [doneRun('p1', 'Stop; the page has what I need.')]);
  const d2 = (await fake(J2, () => oc.buildOutcome(m2.dir, {})), read(m2.dir)), g2 = d2.groups[0];
  check('agrees: persona done + judge "no" (kept after a second look) is agrees "no", and both are on record', g2.met === 'no' && g2.looks === 2 && g2.agrees === 'no' && g2.persona_said.length === 1 && d2.by_run[m2.ids[0]].agrees === 'no' && g2.quote.length > 0 && g2.quote_verified === true);

  // a "no" whose quote is not on the page is not kept
  const m3 = mk('judge-run-3', [doneRun('p1', 'Stop; the page has what I need.')]);
  const d3 = (await fake({ first: look('no', 'This page does not mention any steps at all') }, () => oc.buildOutcome(m3.dir, {})), read(m3.dir)), g3 = d3.groups[0];
  check('outcome.json: a "no" with a quote that is not on the page is "unknown" (why: the judge could not point to evidence), agrees "unknown", one look', g3.met === 'unknown' && g3.why === 'the judge could not point to evidence' && g3.looks === 1 && g3.agrees === 'unknown' && g3.quote_verified === false);

  // an empty quote
  const m4 = mk('judge-run-4', [doneRun('p1', 'Stop.')]);
  const g4 = (await fake({ first: look('yes', '') }, () => oc.buildOutcome(m4.dir, {}))).groups[0];
  check('outcome.json: an empty quote makes the verdict "unknown"', g4.met === 'unknown' && g4.quote === '' && g4.agrees === 'unknown');

  // a second look that failed
  const m5 = mk('judge-run-5', [doneRun('p1', 'Stop.')]);
  const g5 = (await fake({ first: look('no', '358 results for "turn on AI for my company"'), second: null }, () => oc.buildOutcome(m5.dir, {}))).groups[0];
  check('outcome.json: when the second look fails, "no" is not kept', g5.met === 'unknown' && /did not finish/.test(g5.why));

  // the persona gave up and the judge says the page does satisfy the goal
  const m6 = mk('judge-run-6', [{ pid: 'p1', steps: [{ step: 1, action: 'give_up', intention: 'Nothing here fits.' }], outcome: 'gave_up' }]);
  const g6 = (await fake('yes', () => oc.buildOutcome(m6.dir, {}))).groups[0];
  check('agrees: persona gave up + judge "yes" is agrees "no"; the give-up is kept apart from persona_said', g6.agrees === 'no' && g6.persona_said.length === 0 && g6.persona_gave_up.length === 1 && /Nothing here fits/.test(g6.persona_gave_up[0].text));

  // old run folders: no steps.json, no memory note
  const m7 = mk('judge-run-7', [{ pid: 'p1' }]);
  const o7 = await fake('partly', () => oc.buildOutcome(m7.dir, {})), g7 = o7.groups[0];
  check('an older run folder (no steps.json) still works: no persona statement, agrees "unknown", verdict kept', g7.met === 'partly' && g7.persona_said.length === 0 && g7.agrees === 'unknown' && o7.by_run[m7.ids[0]].persona_said === null);
  const m8 = mk('judge-run-8', [doneRun('p1', 'Stop.')]);
  const o8 = await oc.buildOutcome(m8.dir, { noJudge: true }), g8 = o8.groups[0];
  check('--no-judge: the persona\'s claim is still recorded, the verdict and quote are empty', g8.met === 'unknown' && g8.quote === '' && g8.persona_said.length === 1 && g8.agrees === 'unknown' && g8.looks === 0);
  // the success check still decides runs it can decide, and still yields agrees
  const mk9 = mk('judge-run-9', [{ ...doneRun('p1', 'Stop.'), outcome: 'false_finish' }, { ...doneRun('p2', 'Stop.'), outcome: 'success' }]);
  fs.writeFileSync(path.join(mk9.dir, 'inputs/task.yaml'), JSON.stringify({ task: { ...task, success_check: { textIncludes: 'shared line' } } }));
  const o9 = await oc.buildOutcome(mk9.dir, {});
  check('success check: a false finish is agrees "no", a success is agrees "yes", and the group has no judge quote', o9.by_run[mk9.ids[0]].agrees === 'no' && o9.by_run[mk9.ids[1]].agrees === 'yes' && o9.groups[0].agrees === 'no' && o9.groups[0].quote === '' && o9.judge.groups_judged === 0);

  // ---- persona warnings ----
  const saved = [{ id: 'office-manager', who: { role: 'Office manager at a 40-person company', frequency: 'Weekly' }, known: ['departments'] }];
  const raw = (who, knows) => ({ who, ...(knows ? { knows } : {}), flow: { goal: 'Find a thing to do on my own' } });
  const pw = (r, o) => wl.personaWarnings(r, saved, o);
  check('warning (a): a role written over a saved persona\'s role is said', pw(raw({ saved_persona: 'office-manager', role: 'Enterprise IT admin' }, { unknown: ['x'] })).some(w => /replaces the role of the saved persona "office-manager"/.test(w)));
  check('warning (a): the same role as the saved persona, or no role at all, is not', pw(raw({ saved_persona: 'office-manager', role: ' office manager at a 40-person  company' })).every(w => !/replaces the role/.test(w)) && pw(raw({ saved_persona: 'office-manager' })).every(w => !/replaces the role/.test(w)) && pw(raw({ role: 'Anyone at all' })).every(w => !/replaces the role/.test(w)));
  check('warning (c): no known, unknown or confused items is said; one item of any kind is not', pw(raw({ role: 'A role' }, {})).some(w => /no known, unknown or confused/.test(w)) && pw(raw({ role: 'A role' }, { unknown: ['SIP trunk'] })).length === 0 && pw(raw({ role: 'A role' }, { wrong_ideas: { Office: 'a building' } })).length === 0 && pw(raw({ role: 'A role' }, { known: ['email'] })).length === 0);
  check('warning (c): known items that come from the saved persona count; before the knows step is asked it is left out', pw(raw({ saved_persona: 'office-manager' })).length === 0 && pw(raw({ role: 'A role' }), { knowsAsked: false }).length === 0);
  const P = (id, role, known = [], unknown = [], confused = {}) => ({ id, role, known, unknown, confused });
  const bw = wl.batchPersonaWarnings([P('a', 'Office manager at a 40-person company', ['x']), P('b', 'office manager  at a 40-person company', ['x']), P('c', 'Office manager at a 40-person company', ['x'])]);
  check('warning (b): three personas with the same role text give ONE line "These 3 personas have the same role text: they are one persona repeated"', bw.warnings.length === 1 && /^These 3 personas have the same role text: they are one persona repeated/.test(bw.warnings[0]) && bw.distinct_roles === 1 && bw.personas === 3);
  const bw2 = wl.batchPersonaWarnings([P('a', 'Office manager', ['x']), P('b', 'Contact center supervisor', ['y']), P('c', 'IT admin', [], ['z'])]);
  check('warning (b): personas with different roles give none, and the number of different roles', bw2.warnings.length === 0 && bw2.distinct_roles === 3);
  check('warning (c): a persona file with nothing in known, unknown and confused is named', wl.batchPersonaWarnings([P('a', 'Office manager'), P('b', 'IT admin', ['x'])]).warnings.some(w => /^Persona "a" has no known, unknown or confused/.test(w)));

  // the commands: check, build and check-personas
  const af = path.join(tmp, 'judge-answers.yaml');
  fs.writeFileSync(af, YAML.stringify({ link: { url: 'https://example.com/app' }, flow: { goal: 'Find where to turn on a feature for the whole company' }, who: { role: 'Office manager at a 40-person company', frequency: 'A few times a year' }, knows: {}, context: { why: 'A new hire starts Monday' }, environment: { sizes: ['small-laptop'] }, review: { runs: '1', save_persona: 'no' } }));
  const ck = JSON.parse((await run('check.mjs', [af])).o);
  check('sw check prints "warnings" (an array of strings)', Array.isArray(ck.warnings) && ck.warnings.length === 1 && /no known, unknown or confused/.test(ck.warnings[0]));
  const ckt = await run('check.mjs', [af, '--text']);
  check('sw check --text prints the warning on its own line', /^warning  This persona has no known/m.test(ckt.o));
  const bd = path.join(tmp, 'judge-build'), bj = (b => JSON.parse(b.o.slice(b.o.indexOf('{'))))(await run('build.mjs', [af, '--out', bd]));
  check('sw build prints "warnings" too', Array.isArray(bj.warnings) && bj.warnings.length === 1);
  fs.writeFileSync(af, YAML.stringify({ ...YAML.parse(fs.readFileSync(af, 'utf8')), knows: { unknown: ['SIP trunk'], known: ['email'] } }));
  check('sw check prints an empty "warnings" array when there is nothing to say', JSON.parse((await run('check.mjs', [af])).o).warnings.length === 0);

  const td = path.join(tmp, 'judge-personas'); fs.mkdirSync(td, { recursive: true });
  const same = id => ({ persona: { id, role: 'Office manager at a 40-person company', knowledge: { known: [], unknown: [], confused: {} } } });
  const tests = ['one', 'two', 'three'].map(id => { fs.writeFileSync(path.join(td, `${id}.yaml`), YAML.stringify(same(id))); fs.writeFileSync(path.join(td, `test-${id}.yaml`), YAML.stringify({ test: { personas: [`${id}.yaml`] } })); return path.join(td, `test-${id}.yaml`); });
  const cp = await run('check-personas.mjs', tests);
  check('sw check-personas prints the same-role line for three tests with one role', cp.c === 0 && /^warning  These 3 personas have the same role text: they are one persona repeated \(one, two, three\)/m.test(cp.o) && /Persona "one" has no known/.test(cp.o));
  const cpj = JSON.parse((await run('check-personas.mjs', [...tests, '--json'])).o);
  check('sw check-personas --json gives the warnings and the number of different roles', cpj.distinct_roles === 1 && cpj.personas === 3 && cpj.warnings.length === 4);
  fs.writeFileSync(path.join(td, 'two.yaml'), YAML.stringify({ persona: { id: 'two', role: 'Contact center supervisor', knowledge: { known: ['queues'], unknown: ['SIP'] } } }));
  check('sw check-personas is quiet about personas that differ', /^No persona warnings/.test((await run('check-personas.mjs', [tests[1]])).o));

  // ---- step timing: a real walk with a stub model command (no model is called) ----
  const stubDir = path.join(tmp, 'judge-stub'), runDir = path.join(tmp, 'judge-walk'), srvDir = path.join(tmp, 'judge-site');
  fs.mkdirSync(stubDir, { recursive: true }); fs.mkdirSync(srvDir, { recursive: true });
  fs.writeFileSync(path.join(srvDir, 'long.html'), `<html><body><h1>Long page</h1>${Array.from({ length: 150 }, (_, i) => `<p>Paragraph ${i + 1}: the quick brown fox jumps over the lazy dog again and again.</p>`).join('')}<p>THE-END-OF-THE-PAGE</p></body></html>`);
  const count = path.join(stubDir, 'count');
  fs.writeFileSync(path.join(stubDir, 'claude'), `#!/bin/sh
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo $n > "${count}"
if [ "$n" -ge 2 ]; then a=done; else a=scroll_down; fi
cat > /dev/null
printf '{"is_error":false,"total_cost_usd":0,"usage":{"input_tokens":1,"output_tokens":1},"structured_output":{"looking_for":"the end","expects":"the page","confidence":3,"confusion":"none","if_wrong":"stop","action":"%s","intention":"stop here, the page has it","memory_note":"stub"}}' "$a"
`, { mode: 0o755 });
  const pf = path.join(runDir, 'p.yaml'), tf = path.join(runDir, 't.yaml'); fs.mkdirSync(runDir, { recursive: true });
  fs.writeFileSync(pf, YAML.stringify({ persona: { id: 'stub', role: 'A tester', context: { situation: 'testing' }, knowledge: {}, tendencies: {}, limits: { dead_ends: 3 } } }));
  fs.writeFileSync(tf, YAML.stringify({ task: { id: 'stub', goal: 'Read the long page to the end', start: { url: '/long.html' }, budget: { max_steps: 4 } } }));
  const srv = spawn(process.execPath, [path.join(here, 'serve.mjs'), srvDir, '0'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const site = await new Promise(r => srv.stdout.once('data', d => r(String(d).trim())));
  const oldPath = process.env.PATH, oldProv = process.env.SUI_PROVIDER; process.env.PATH = stubDir + path.delimiter + oldPath; process.env.SUI_PROVIDER = 'claude';
  let w;
  try { w = await run('walk.mjs', ['--persona', pf, '--task', tf, '--size', 'small-laptop', '--out', path.join(runDir, 'out'), '--base', site]); }
  finally { process.env.PATH = oldPath; if (oldProv === undefined) delete process.env.SUI_PROVIDER; else process.env.SUI_PROVIDER = oldProv; srv.kill(); }
  let rj = {}, sj = []; try { rj = JSON.parse(fs.readFileSync(path.join(runDir, 'out/run.json'), 'utf8')); sj = JSON.parse(fs.readFileSync(path.join(runDir, 'out/steps.json'), 'utf8')); } catch {}
  check('walk: the stub run finished with the "done" step (' + (rj.outcome || String(w?.o).slice(-120)) + ')', rj.outcome === 'finished' && sj.length === 2 && sj[1].action === 'done');
  check('walk: every step records ms (a whole number) and run.json has duration_ms covering them', sj.length === 2 && sj.every(s => Number.isInteger(s.ms) && s.ms >= 0) && Number.isInteger(rj.duration_ms) && rj.duration_ms >= sj.reduce((a, s) => a + s.ms, 0));
  check('walk: the final page text is kept past the old 2,500 characters, up to 12,000', typeof rj.final_page_text === 'string' && rj.final_page_text.length > 6000 && rj.final_page_text.length <= 12000 && rj.final_page_text.startsWith('Long page'));
  check('walk: the step with "done" keeps the persona\'s memory note for the judge', sj[1]?.memory_note === 'stub' && oc.personaStated(sj)?.stance === 'satisfied');
}
