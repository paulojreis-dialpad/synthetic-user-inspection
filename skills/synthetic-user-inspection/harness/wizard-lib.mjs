// Shared by check, build and personas: loads the wizard, answers and the saved-persona library.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { ROOT, presets } from './lib.mjs';
import { SUI_HOME } from './env.mjs';

export const wizard = YAML.parse(fs.readFileSync(path.join(ROOT, 'wizard.yaml'), 'utf8'));
export const PERSONA_DIR = path.join(SUI_HOME, 'personas');
export const NO_CHECK = 'No automatic check: the persona decides when done';
export const readAnswers = f => YAML.parse(fs.readFileSync(f, 'utf8')) || {};

export function savedPersonas() {
  try { return fs.readdirSync(PERSONA_DIR).filter(f => /\.ya?ml$/.test(f)).map(f => ({ id: f.replace(/\.ya?ml$/, ''), ...YAML.parse(fs.readFileSync(path.join(PERSONA_DIR, f), 'utf8')) })); } catch { return []; }
}
// Answers with the saved persona (if chosen) and defaults filled in. Returns a new object. `saved` replaces the saved-persona library (tests).
export function resolve(a, saved = null) {
  const r = JSON.parse(JSON.stringify(a || {}));
  const sp = r.who?.saved_persona && (saved ?? savedPersonas()).find(p => p.id === r.who.saved_persona);
  if (sp) { r.who = { ...sp.who, ...r.who }; r.knows = { ...r.knows, known: r.knows?.known ?? sp.known }; r._persona = { evidence: sp.evidence, sources: sp.sources, unknown_hints: sp.unknown_hints, note: sp.note }; }
  for (const step of wizard.steps) for (const f of step.fields) {
    if (f.default !== undefined && (r[step.id] ?? {})[f.id] === undefined) { r[step.id] = r[step.id] || {}; r[step.id][f.id] = f.default; }
  }
  for (const step of wizard.steps) r[step.id] = r[step.id] || {};   // a section nobody answered (the fast path) is empty, not missing
  return r;
}
export const patienceToDeadEnds = s => Number((String(s).match(/(\d+)/) || [, 3])[1]);
export const sizeNames = () => Object.keys(presets.presets);

// Walkthroughs are slow and sizes barely change a content task, so when more than MAX_WALK_SIZES sizes are chosen the walkthroughs run
// at three of them: the smallest, the largest (by width) and the one closest to the middle of the preset order. The model-free size
// check still covers every chosen size. Returns the walkthrough sizes in the order they were chosen.
export const MAX_WALK_SIZES = 3;
export function pickWalkSizes(sizes) {
  const list = [...new Set(sizes || [])];
  if (list.length <= MAX_WALK_SIZES) return list;
  const order = sizeNames(), mid = (order.length - 1) / 2;
  const width = n => presets.presets[n]?.width ?? 0, idx = n => { const i = order.indexOf(n); return i < 0 ? Infinity : i; };
  const byWidth = [...list].sort((a, b) => width(a) - width(b) || idx(a) - idx(b));
  const picked = new Set([byWidth[0], byWidth[byWidth.length - 1]]);
  const middle = list.filter(n => !picked.has(n)).sort((a, b) => Math.abs(idx(a) - mid) - Math.abs(idx(b) - mid) || idx(a) - idx(b))[0];
  picked.add(middle);
  return list.filter(n => picked.has(n));
}

// How long a set of walkthroughs takes: about 1 to 3 minutes each (more for long tasks), several at a time, plus about a minute for the size check.
export function estimate(runs, parallel = 1) {
  const rounds = Math.ceil(runs / Math.max(1, parallel)), lo = Math.max(1, Math.round(rounds * 1 + 1)), hi = Math.round(rounds * 3 + 2);
  return { lo, hi, text: runs ? (lo === hi ? `about ${lo} minutes` : `about ${lo} to ${hi} minutes`) : 'about a minute' };
}

// ---- persona sanity warnings (pure; they warn, they never block) ----
const sameText = t => String(t ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const hasItems = v => Array.isArray(v) ? v.length > 0 : v && typeof v === 'object' ? Object.keys(v).length > 0 : !!String(v ?? '').trim();
export const EMPTY_KNOWLEDGE = 'has no known, unknown or confused items, so the model fills those gaps with its own assumptions';

// One answers file: an explicit role that replaces a saved persona's role, and a persona with nothing in known, unknown and confused.
// knowsAsked false (the interview has not reached what the persona knows yet) leaves out the empty-knowledge warning.
export function personaWarnings(raw, saved = null, { knowsAsked = true } = {}) {
  const out = [], lib = saved ?? savedPersonas(), r = resolve(raw, lib);
  const sp = raw?.who?.saved_persona && lib.find(p => p.id === raw.who.saved_persona), role = String(raw?.who?.role ?? '').trim();
  if (sp && role && sameText(role) !== sameText(sp.who?.role)) out.push(`The role you wrote ("${role}") replaces the role of the saved persona "${sp.id}" ("${sp.who?.role ?? 'none'}"): this is no longer that saved persona, so its research does not apply.`);
  if (knowsAsked && !hasItems(r.knows?.known) && !hasItems(r.knows?.unknown) && !hasItems(r.knows?.wrong_ideas)) out.push(`This persona ${EMPTY_KNOWLEDGE}.`);
  return out;
}

// Several personas in one test. personas: [{ id, role, known, unknown, confused }] (as in the persona files).
// Returns { warnings, distinct_roles, personas: n }. Personas whose role text is the same are one persona repeated.
export function batchPersonaWarnings(personas) {
  const list = (personas || []).filter(Boolean), warnings = [], byRole = new Map();
  for (const p of list) { const k = sameText(p.role); if (!byRole.has(k)) byRole.set(k, []); byRole.get(k).push(p); }
  for (const [k, group] of byRole) if (k && group.length > 1) warnings.push(`These ${group.length} personas have the same role text: they are one persona repeated (${group.map(p => p.id).join(', ')}).`);
  for (const p of list) if (!hasItems(p.known) && !hasItems(p.unknown) && !hasItems(p.confused)) warnings.push(`Persona "${p.id}" ${EMPTY_KNOWLEDGE}.`);
  return { warnings, distinct_roles: byRole.size, personas: list.length };
}
// A persona file's content ({ persona: {...} }) in the shape batchPersonaWarnings reads.
export const personaFromFile = (doc, fallbackId) => { const p = doc?.persona || {}; return { id: String(p.id || fallbackId), role: p.role, known: p.knowledge?.known, unknown: p.knowledge?.unknown, confused: p.knowledge?.confused }; };
