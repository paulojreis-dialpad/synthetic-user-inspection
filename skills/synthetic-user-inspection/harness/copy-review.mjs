// A model reads the screens' wording, with no persona. Its findings are hypotheses for real users to check. Returns jargon, vague buttons, dead-end errors, inconsistent terms.
// Every quoted text is then looked up in the captured text of the screen it was cited on: where it is not, it is moved to a screen where it is, or dropped and listed.
// copy.json is { findings: [...], dropped: [...] }; readCopy() also reads the older plain list.
import fs from 'node:fs';
import path from 'node:path';
import { ask } from './providers.mjs';

const SCHEMA = { type: 'object', additionalProperties: false, properties: { findings: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
  text: { type: 'string', description: 'the exact words on screen' }, where: { type: 'string' },
  type: { enum: ['jargon', 'unexplained-term', 'vague-button', 'dead-end-error', 'inconsistent-term', 'idiom-or-metaphor', 'other'] },
  why: { type: 'string' }, question_for_people: { type: 'string' } }, required: ['text', 'where', 'type', 'why', 'question_for_people'] } } }, required: ['findings'] };

// Where on the screen is this quoted text? Matches the quote (case, spacing and punctuation ignored) against the visible text lines
// of the cell (textRects: [{t, x, y, w, h}], CSS px) and returns the box of the best match, or null. A quote that runs over
// several lines gets the box around the neighbouring lines that belong to it.
const norm = t => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const overlap = (q, t) => {   // length of the longest run of characters the two share
  if (!q || !t) return 0; if (t.includes(q)) return q.length; if (q.includes(t)) return t.length;
  let best = 0, prev = new Array(t.length + 1).fill(0);
  for (let i = 1; i <= q.length; i++) { const cur = new Array(t.length + 1).fill(0); for (let j = 1; j <= t.length; j++) if (q[i - 1] === t[j - 1]) { cur[j] = prev[j - 1] + 1; if (cur[j] > best) best = cur[j]; } prev = cur; }
  return best;
};
export function findTextBox(quote, textRects) {
  const q = norm(quote); if (q.length < 2 || !Array.isArray(textRects)) return null;
  const lines = textRects.map(r => ({ r, n: norm(r?.t) })).filter(l => l.n && ['x', 'y', 'w', 'h'].every(k => Number.isFinite(l.r[k])));
  let best = null, bestScore = 0;
  lines.forEach((l, i) => {
    const score = overlap(q, l.n);
    // the longest overlap wins; among equals, the line with the least other text, then the first one
    if (score > bestScore || (score === bestScore && best !== null && score > 0 && l.n.length < lines[best].n.length)) { best = i; bestScore = score; }
  });
  if (best === null) return null;
  let lo = best, hi = best, covered = bestScore;
  if (!lines[best].n.includes(q)) {   // the quote runs past this line: take the neighbouring lines that are part of it
    while (lo > 0 && lines[lo - 1].n.length >= 3 && q.includes(lines[lo - 1].n)) { lo--; covered += lines[lo].n.length; }
    while (hi < lines.length - 1 && lines[hi + 1].n.length >= 3 && q.includes(lines[hi + 1].n)) { hi++; covered += lines[hi].n.length; }
  }
  // too little in common to call it the same text
  if (covered < Math.min(q.length, 4) || covered < q.length * 0.5) return null;
  const rs = lines.slice(lo, hi + 1).map(l => l.r), x0 = Math.min(...rs.map(r => r.x)), y0 = Math.min(...rs.map(r => r.y));
  return { x: x0, y: y0, w: Math.max(...rs.map(r => r.x + r.w)) - x0, h: Math.max(...rs.map(r => r.y + r.h)) - y0 };
}

// Is the quoted text really on this screen? Looks in the page text and in the visible text lines (case, spacing and punctuation ignored, whole words).
export function quoteIn(quote, cell) {
  const q = norm(quote); if (q.length < 2) return false;
  const has = h => { const n = norm(h); return n ? (' ' + n + ' ').includes(' ' + q + ' ') : false; };
  const rects = Array.isArray(cell?.textRects) ? cell.textRects : [];
  return has(cell?.text) || rects.some(r => has(r?.t)) || has(rects.map(r => r?.t ?? '').join(' '));
}
// Where a quote belongs: the cell it was cited on if its text is there, else the first other cell where it is (same window size first), else null.
export function cellForQuote(quote, cell, pool) {
  if (quoteIn(quote, cell)) return cell;
  const others = (pool || []).filter(c => c !== cell && !c.error && c.text);
  return others.filter(c => c.size === cell?.size).find(c => quoteIn(quote, c)) || others.find(c => quoteIn(quote, c)) || null;
}
// What a run folder holds in copy.json: { findings, dropped }, whether it was written as a list (older versions) or as an object.
export function readCopy(runDir) {
  let j = null; try { j = JSON.parse(fs.readFileSync(path.join(runDir, 'copy.json'), 'utf8')); } catch {}
  if (Array.isArray(j)) return { findings: j, dropped: [] };
  return { findings: Array.isArray(j?.findings) ? j.findings : [], dropped: Array.isArray(j?.dropped) ? j.dropped : [] };
}
// Check the findings the model made for one screen. Returns { kept, dropped }; a moved finding carries the screen it was moved from.
export function checkQuotes(findings, cell, pool) {
  const kept = [], dropped = [];
  for (const f of findings || []) {
    const home = cellForQuote(f.text, cell, pool);
    if (!home) { dropped.push({ text: f.text, where: f.where, type: f.type, screen: cell.screen, size: cell.size, reason: 'the quoted words are not in the text of any captured screen' }); continue; }
    const box = findTextBox(f.text, home.textRects);
    kept.push({ ...f, screen: home.screen, size: home.size, shot: 'sweep/' + home.shot, ...(box ? { box } : {}), ...(home === cell ? {} : { moved_from: cell.screen }) });
  }
  return { kept, dropped };
}

export async function copyReview(runDir, { provider, model, unknown = [], max = 4, askFn = ask }) {
  const grid = JSON.parse(fs.readFileSync(path.join(runDir, 'sweep/size-grid.json'), 'utf8'));
  const prefer = grid.find(c => c.size === 'small-laptop')?.size || grid[0]?.size;
  const cells = []; const seen = new Set();
  for (const c of grid.filter(c => c.size === prefer && !c.error && c.text)) if (!seen.has(c.screen)) { seen.add(c.screen); cells.push(c); }
  const all = [], dropped = [];
  for (const c of cells.slice(0, max)) {
    const r = await askFn({ provider, model, cwd: runDir, schema: SCHEMA, images: ['sweep/' + c.shot],
      system: 'You review the wording of one screen of a web app for a designer. You are not role-playing a persona. Find wording that a first-time visitor could misread or not understand. Report only words that are really on the screen.',
      prompt: `Look at the screenshot and the page text below. List up to 8 wording problems: jargon or acronyms, terms used without explanation, vague buttons (for example "Continue" or "Submit" with no object), error messages with no way forward, the same thing called two different names, idioms, metaphors or internal product names. Quote the words verbatim, exactly as they appear in the screenshot (same spelling, capitalisation and punctuation, nothing paraphrased or shortened in the middle). For each, write one short reason and one open question a researcher could ask real users to check it, for example "Where would you look first to ...?". Write the reason as a hypothesis ("may be misread"), not a fact. If the wording is fine, return an empty list; do not invent problems.${unknown.length ? `\n\nThe intended persona is described as not recognising these words, so flag them if they appear without explanation: ${unknown.join('; ')}.` : ''}\n\nPAGE TEXT:\n"""\n${c.text}\n"""\nCONTROL NAMES: ${c.controlNames.join(' | ')}` });
    const k = checkQuotes(r.data.findings, c, grid);
    all.push(...k.kept); dropped.push(...k.dropped);
  }
  fs.writeFileSync(path.join(runDir, 'copy.json'), JSON.stringify({ findings: all, dropped }, null, 1));
  all.dropped = dropped;
  return all;
}
