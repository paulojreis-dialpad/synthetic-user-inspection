// sw check-personas TEST.yaml [TEST.yaml ...] [--json]
// Warns (never blocks) when the personas of a test are not really different: the same role text, or no known, unknown and confused items.
// Give every test file a batch will run; "N of M personas" only means something when the roles differ.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { batchPersonaWarnings, personaFromFile } from './wizard-lib.mjs';

// Reads the persona files of test files -> the same list batch.mjs checks.
export function readTestPersonas(testFiles) {
  const out = [];
  for (const tf of testFiles) {
    let t; try { t = YAML.parse(fs.readFileSync(tf, 'utf8')).test; } catch { continue; }
    for (const f of t?.personas || []) {
      const pf = path.resolve(path.dirname(tf), f);
      let doc = null; try { doc = YAML.parse(fs.readFileSync(pf, 'utf8')); } catch {}
      out.push(personaFromFile(doc, path.basename(f).replace(/\.ya?ml$/, '')));
    }
  }
  return out;
}

const isMain = process.argv[1] && (() => { try { return fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname); } catch { return false; } })();
if (isMain) {
  const files = process.argv.slice(2).filter(a => !a.startsWith('--')).map(f => path.resolve(f));
  if (!files.length || process.argv.includes('--help')) { console.error('usage: sw check-personas TEST.yaml [TEST.yaml ...] [--json]'); process.exit(files.length ? 0 : 2); }
  const r = batchPersonaWarnings(readTestPersonas(files));
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else if (r.warnings.length) for (const w of r.warnings) console.log(`warning  ${w}`);
  else console.log(`No persona warnings: ${r.personas} persona${r.personas === 1 ? '' : 's'}, ${r.distinct_roles} different role${r.distinct_roles === 1 ? '' : 's'}.`);
}
