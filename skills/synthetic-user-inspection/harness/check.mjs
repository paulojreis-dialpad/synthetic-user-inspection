// sw check ANSWERS.yaml [--text]
// Says what is missing, what is thin, and what to ask next. The agent runs this after every answer.
import { wizard, readAnswers, resolve, NO_CHECK, sizeNames, personaWarnings } from './wizard-lib.mjs';

const argv = process.argv.slice(2), file = argv.find(a => !a.startsWith('--'));
const asText = process.argv.includes('--text');
if (!file) { console.error('usage: sw check ANSWERS.yaml'); process.exit(2); }
let raw = readAnswers(file);
const filled = [];
if (process.argv.includes('--fill-defaults')) {   // fast path: every unanswered field that has a default gets it; the check below then lists what is really missing
  for (const step of wizard.steps) for (const f of step.fields) {
    if (f.default === undefined) continue;
    const cur = (raw[step.id] || {})[f.id]; if (!(cur === undefined || cur === null || cur === '' || (Array.isArray(cur) && !cur.length))) continue;
    if (f.id === 'done_value' || (f.id === 'role' && raw.who?.saved_persona)) continue;
    raw[step.id] = { ...(raw[step.id] || {}), [f.id]: f.default }; filled.push(`${step.id}.${f.id}`);
  }
  if (filled.length) { const { default: YAML } = await import('yaml'); (await import('node:fs')).writeFileSync(file, YAML.stringify(raw, { lineWidth: 0 })); }
}
const a = resolve(raw), ack = new Set(raw._acknowledged || []);
const total = wizard.steps.length;
const missing = [], thin = [];
const miss = (step, f, why) => missing.push({ step, field: f.id, ask: f.ask, kind: f.kind, options: f.options, default: f.default, hint: f.hint, why });
const wc = s => String(s || '').trim().split(/\s+/).filter(Boolean).length;
const get = (s, k) => (a[s] || {})[k];

for (const step of wizard.steps) for (const f of step.fields) {
  const v = get(step.id, f.id), empty = v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
  let required = !!f.required;
  if (f.id === 'done_value') required = get('flow', 'done_when') !== NO_CHECK;
  if (f.id === 'role' && raw.who?.saved_persona) required = false;
  if (required && empty) miss(step.id, f, 'required');
}
// shape checks
const url = get('link', 'url'); if (url && !/^https?:\/\/[^\s]+\.[^\s]+|^https?:\/\/(localhost|127\.0\.0\.1)/.test(url)) missing.push({ step: 'link', field: 'url', ask: 'That does not look like a web address. Paste the full link, starting with http:// or https://', why: 'invalid' });
const sizes = get('environment', 'sizes') || []; const bad = sizes.filter(s => !sizeNames().includes(s));
if (bad.length) missing.push({ step: 'environment', field: 'sizes', ask: `Unknown size preset: ${bad.join(', ')}. Choose from: ${sizeNames().join(', ')}`, why: 'invalid' });

// thin answers: each has a targeted follow-up. Skipped once the author keeps the answer (field id in _acknowledged).
const add = (step, field, problem, followup) => { if (!ack.has(field)) thin.push({ step, field, problem, followup, to_keep_the_answer: `add "${field}" to the _acknowledged list in the answers file` }); };
const role = get('who', 'role'); if (role) {
  if (wc(role) < 4) add('who', 'role', `"${role}" is very short`, 'Add what they do and the situation they work in, for example the kind of company and how this task fits their day.');
  else if (/^(a |an )?(busy|non[- ]?technical|not (very )?(tech|technical)|average|typical|normal|regular|casual) (user|person|admin|employee)s?\.?$/i.test(role.trim())) add('who', 'role', 'a trait, not a persona', 'What does that look like in practice? What would they do differently on this screen because of it?');
}
const goal = get('flow', 'goal'); if (goal) {
  if (wc(goal) < 5) add('flow', 'goal', 'the goal is very short', 'Say what they want to get done and why, in their own words.');
  const names = (raw.link?.scan?.controlNames || []).filter(n => n && n.length > 3 && goal.toLowerCase().includes(n.toLowerCase()));
  if (names.length) add('flow', 'goal', `it names on-screen labels (${names.slice(0, 3).map(n => `"${n}"`).join(', ')}), which hands the persona the answer`, 'Rewrite the goal without those words, as what the persona wants rather than where they click.');
}
const unknown = get('knows', 'unknown') || [];
if (!unknown.length) add('knows', 'unknown', 'no unfamiliar words listed, so copy findings will be weak', 'Offer 3 or 4 candidate terms from the scan and ask which ones this persona would not recognise.' + (a._persona?.unknown_hints?.length ? ` This saved persona comes from research: also offer the terms people like them often misread or don't know: ${a._persona.unknown_hints.join('; ')}.` : ''));
const freq = get('who', 'frequency'), exp = get('who', 'experience');
if ((freq === 'Daily' && exp === 'New to this kind of tool') || (freq === 'First time' && exp === 'Expert')) add('who', 'experience', `"${freq}" and "${exp}" pull in opposite directions`, 'Which is closer to the truth?');
for (const t of unknown) if (!ack.has('unknown-' + t) && raw.link?.scan?.visibleText && !raw.link.scan.visibleText.toLowerCase().includes(String(t).toLowerCase()) && !raw.link.scan.controlNames?.some(n => n.toLowerCase().includes(String(t).toLowerCase())))
  thin.push({ step: 'knows', field: 'unknown-' + t, problem: `"${t}" was not found on the start screen`, followup: 'Is it on a later screen, or spelled differently? Keep it if it appears later in the flow.', to_keep_the_answer: `add "unknown-${t}" to the _acknowledged list in the answers file` });

// where to go next
const idx = id => wizard.steps.findIndex(s => s.id === id);
const firstMissing = missing.slice().sort((x, y) => idx(x.step) - idx(y.step))[0], firstThin = thin.slice().sort((x, y) => idx(x.step) - idx(y.step))[0];
let next = null;   // earliest step that needs attention, whether something is missing or thin
if (firstMissing && (!firstThin || idx(firstMissing.step) <= idx(firstThin.step))) next = { step: firstMissing.step, reason: 'missing', fields: missing.filter(m => m.step === firstMissing.step) };
else if (firstThin) next = { step: firstThin.step, reason: 'thin', followups: thin.filter(t => t.step === firstThin.step) };
else { const s = wizard.steps.find(s => !raw[s.id]); if (s) next = { step: s.id, reason: 'not asked yet', fields: s.fields.map(f => ({ field: f.id, ask: f.ask, kind: f.kind, options: f.options, default: f.default, hint: f.hint })) }; }
const ready = !missing.length && !thin.length && wizard.steps.every(s => raw[s.id] || s.id === 'review');
const warnings = personaWarnings(raw, null, { knowsAsked: raw.knows !== undefined || !!raw.review });
const out = { ...(filled.length ? { filled_defaults: filled } : {}), warnings, ready_to_build: ready && !!raw.review, ready_for_review: ready, progress: next ? `Step ${idx(next.step) + 1} of ${total}` : `Step ${total} of ${total}`, next, missing, thin, steps_answered: wizard.steps.filter(s => raw[s.id]).map(s => s.id) };
if (asText) { console.log(out.ready_to_build ? 'Ready to build.' : out.progress); for (const w of warnings) console.log(`warning  ${w}`); for (const m of missing) console.log(`missing  [${m.step}] ${m.ask}`); for (const t of thin) console.log(`thin     [${t.step}] ${t.problem}\n         ask: ${t.followup}`); if (next && !missing.length && !thin.length) console.log(`next     ${next.step}`); }
else console.log(JSON.stringify(out, null, 2));
process.exit(0);
