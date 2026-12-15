// A model reads the screens' wording, with no persona. Its findings are hypotheses for real users to check. Returns jargon, vague buttons, dead-end errors, inconsistent terms.
import fs from 'node:fs';
import path from 'node:path';
import { ask } from './providers.mjs';

const SCHEMA = { type: 'object', additionalProperties: false, properties: { findings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
  text: { type: 'string', description: 'the exact words on screen' }, where: { type: 'string' },
  type: { enum: ['jargon', 'unexplained-term', 'vague-button', 'dead-end-error', 'inconsistent-term', 'idiom-or-metaphor', 'other'] },
  why: { type: 'string' }, question_for_people: { type: 'string' } }, required: ['text', 'where', 'type', 'why', 'question_for_people'] } } }, required: ['findings'] };

export async function copyReview(runDir, { provider, model, unknown = [], max = 4 }) {
  const grid = JSON.parse(fs.readFileSync(path.join(runDir, 'sweep/size-grid.json'), 'utf8'));
  const prefer = grid.find(c => c.size === 'small-laptop')?.size || grid[0]?.size;
  const cells = []; const seen = new Set();
  for (const c of grid.filter(c => c.size === prefer && !c.error && c.text)) if (!seen.has(c.screen)) { seen.add(c.screen); cells.push(c); }
  const all = [];
  for (const c of cells.slice(0, max)) {
    const r = await ask({ provider, model, cwd: runDir, schema: SCHEMA, images: ['sweep/' + c.shot],
      system: 'You review the wording of one screen of a web app for a designer. You are not role-playing a persona. Find wording that a first-time visitor could misread or not understand. Report only words that are really on the screen.',
      prompt: `Look at the screenshot and the page text below. List up to 8 wording problems: jargon or acronyms, terms used without explanation, vague buttons (for example "Continue" or "Submit" with no object), error messages with no way forward, the same thing called two different names, idioms, metaphors or internal product names. Quote the exact words. For each, write one short reason and one open question a researcher could ask real users to check it, for example "Where would you look first to ...?". Write the reason as a hypothesis ("may be misread"), not a fact. If the wording is fine, return an empty list; do not invent problems.${unknown.length ? `\n\nThe intended persona is described as not recognising these words, so flag them if they appear without explanation: ${unknown.join('; ')}.` : ''}\n\nPAGE TEXT:\n"""\n${c.text}\n"""\nCONTROL NAMES: ${c.controlNames.join(' | ')}` });
    for (const f of r.data.findings || []) all.push({ ...f, screen: c.screen, size: c.size, shot: 'sweep/' + c.shot });
  }
  fs.writeFileSync(path.join(runDir, 'copy.json'), JSON.stringify(all, null, 1));
  return all;
}
