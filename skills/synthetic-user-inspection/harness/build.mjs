// sw build ANSWERS.yaml [--out DIR]: turns the wizard answers into the files a test run needs.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { readAnswers, resolve, NO_CHECK, PERSONA_DIR, patienceToDeadEnds, estimate, pickWalkSizes, personaWarnings } from './wizard-lib.mjs';
import { SUI_HOME } from './env.mjs';

const argv = process.argv.slice(2), file = argv.find((a, i) => !a.startsWith('--') && argv[i - 1] !== '--out');
if (!file) { console.error('usage: sw build ANSWERS.yaml [--out DIR] [--all-sizes-walk]'); process.exit(2); }
const oi = process.argv.indexOf('--out');
const raw = readAnswers(file), a = resolve(raw);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40).replace(/-+$/, '') || 'test';
const u = new URL(a.link.url);
const dir = path.resolve(oi > -1 ? process.argv[oi + 1] : path.join(SUI_HOME, 'tests', `${slug(u.hostname)}-${slug(a.flow.goal).slice(0, 24)}`));
fs.mkdirSync(dir, { recursive: true });
const write = (n, o) => fs.writeFileSync(path.join(dir, n), YAML.stringify(o, { lineWidth: 0 }));
const scan = raw.link?.scan || {};
const zoom = Number(String(a.environment.zoom || '100%').replace('%', '')) / 100 || 1;
const checks = a.review.checks || ['sizes', 'copy', 'walkthrough'];
const trim = x => x.replace(/-+$/, '');
const pid = trim(slug(raw.who?.saved_persona || a.who.role).slice(0, 30));

write('persona.yaml', { persona: {
  id: pid, role: a.who.role,
  context: { situation: `${a.context.why}; time: ${a.context.time}${a.context.other ? '; ' + a.context.other : ''}`, familiarity: `${a.who.frequency}; ${a.who.experience}`, zoom },
  knowledge: { known: a.knows.known || [], confused: a.knows.wrong_ideas || {}, unknown: a.knows.unknown || [] },
  tendencies: { reading: a.who.reading, risk: (a.who.avoids || []).join('; '), patience: a.who.patience },
  limits: { dead_ends: patienceToDeadEnds(a.who.patience) }, examples: [],
  evidence: a._persona?.evidence ? { source: a._persona.evidence, studies: a._persona.sources || [], unknown: '[ASSUMPTION] the terms were chosen in the wizard' + (a._persona.unknown_hints?.length ? ' (offered from the research: ' + a._persona.unknown_hints.join('; ') + ')' : ''), tendencies: a._persona.evidence } : { unknown: '[ASSUMPTION] from the wizard', tendencies: '[ASSUMPTION] from the wizard' },
} });

const startUrl = /^https?:/.test(a.flow.start || '') ? a.flow.start : a.link.url;
const sc = a.flow.done_when === NO_CHECK || !a.flow.done_value ? undefined : /address/i.test(a.flow.done_when) ? { urlIncludes: a.flow.done_value } : { textIncludes: a.flow.done_value };
write('task.yaml', { task: { id: slug(a.flow.goal).slice(0, 30), goal: a.flow.goal, start: { url: new URL(startUrl).pathname + new URL(startUrl).search }, ...(sc ? { success_check: sc } : {}), budget: { max_steps: 25, max_backtracks: 4 } } });

const profile = (scan.signInNeeded || scan.humanCheck) ? { browser: { profile: `~/.synthetic-user-inspection/profiles/${slug(u.hostname)}`, headless: true } } : {};
// allowedHosts ['*'] (read-only): the persona may follow links to other sites; sign-in, buying and deleting stay blocked below
const browserCfg = { ...(profile.browser || {}), ...(/^(yes|true)$/i.test(String(raw.link?.local_dev_assets)) ? { localDevAssets: true } : {}) };
write('adapter.yaml', { adapter: { id: slug(u.hostname), start: { base: u.origin, url: u.pathname + u.search }, ...(Object.keys(browserCfg).length ? { browser: browserCfg } : {}),
  safety: { allowedHosts: /^(yes|true)$/i.test(String(raw.link?.allow_other_sites)) ? ['*', u.hostname] : [u.hostname], blockedClickNames: ['^delete', '^remove', '^buy', '^pay', '^purchase', '^place order', '^send', 'sign out', 'log out', '^upgrade'] } } });
fs.writeFileSync(path.join(dir, 'screens.json'), JSON.stringify([{ id: 'start', url: u.pathname + u.search }], null, 1));
const sizes = a.environment.sizes;
// More than 3 sizes: the walkthroughs run at 3 of them, the quick size check at all of them (--all-sizes-walk walks every size).
const walkSizes = process.argv.includes('--all-sizes-walk') ? sizes : pickWalkSizes(sizes), capped = walkSizes.length < new Set(sizes).size;
write('test.yaml', { test: { adapter: 'adapter.yaml', task: 'task.yaml', personas: ['persona.yaml'], runs: checks.includes('walkthrough') ? Number(a.review.runs) : 0, sizes: walkSizes,
  sweep_sizes: sizes, zoom: [zoom], extra_screens: 'screens.json', max_sweep_screens: 3, checks, base: u.origin } });
fs.writeFileSync(path.join(dir, 'answers.yaml'), YAML.stringify(raw));

let saved = null;
if (String(a.review.save_persona) === 'yes') {
  fs.mkdirSync(PERSONA_DIR, { recursive: true });
  const id = trim(slug(raw.who?.saved_persona || a.who.role).slice(0, 30));
  fs.writeFileSync(path.join(PERSONA_DIR, id + '.yaml'), YAML.stringify({ who: { role: a.who.role, frequency: a.who.frequency, experience: a.who.experience, reading: a.who.reading, patience: a.who.patience, avoids: a.who.avoids }, known: a.knows.known || [] }));
  saved = id;
}
const nRuns = checks.includes('walkthrough') ? Number(a.review.runs) * walkSizes.length : 0;
const needsLogin = !!(scan.signInNeeded || scan.humanCheck), parallel = nRuns ? Math.min(3, nRuns) : 1, est = estimate(nRuns, parallel);
const warnings = personaWarnings(raw);
console.log(JSON.stringify({ warnings, test_dir: dir, test_file: path.join(dir, 'test.yaml'), walkthrough_runs: nRuns, runs: nRuns, minutes: est.text, parallel, sizes, walkthrough_sizes: walkSizes, size_check_sizes: sizes, scope_capped: capped, saved_person: saved,
  needs_login: needsLogin, visible_window: needsLogin ? (scan.humanCheck ? 'a browser window opens for you once to pass the site\'s human check, and again during a run if the site asks again' : 'a browser window opens for you once to sign in') : false,
  run_with: `sw batch --test ${path.join(dir, 'test.yaml')} --out <run folder>`, note: (nRuns ? `${nRuns} walkthrough runs (${a.review.runs} per size), then the size check` : 'size check only') + (capped ? `. You chose ${sizes.length} sizes: the walkthroughs run at ${walkSizes.length} of them (${walkSizes.join(', ')}) and the quick size check covers all ${sizes.length} (add --all-sizes-walk to build to walk every size)` : '') }, null, 2));
