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
// Answers with the saved persona (if chosen) and defaults filled in. Returns a new object.
export function resolve(a) {
  const r = JSON.parse(JSON.stringify(a || {}));
  const sp = r.who?.saved_persona && savedPersonas().find(p => p.id === r.who.saved_persona);
  if (sp) { r.who = { ...sp.who, ...r.who }; r.knows = { ...r.knows, known: r.knows?.known ?? sp.known }; r._persona = { evidence: sp.evidence, sources: sp.sources, unknown_hints: sp.unknown_hints, note: sp.note }; }
  for (const step of wizard.steps) for (const f of step.fields) {
    if (f.default !== undefined && (r[step.id] ?? {})[f.id] === undefined) { r[step.id] = r[step.id] || {}; r[step.id][f.id] = f.default; }
  }
  return r;
}
export const patienceToDeadEnds = s => Number((String(s).match(/(\d+)/) || [, 3])[1]);
export const sizeNames = () => Object.keys(presets.presets);
