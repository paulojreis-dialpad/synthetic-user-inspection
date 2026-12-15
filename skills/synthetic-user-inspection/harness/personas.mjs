// sw personas: list saved personas (reusable across tests).
import { savedPersonas, PERSONA_DIR } from './wizard-lib.mjs';
const list = savedPersonas();
if (process.argv.includes('--json')) console.log(JSON.stringify(list.map(p => ({ id: p.id, role: p.who?.role })), null, 1));
else if (!list.length) console.log(`No saved personas yet (they are saved to ${PERSONA_DIR} after a test).`);
else for (const p of list) console.log(`${p.id}: ${p.who?.role}${p.evidence ? '  [' + String(p.evidence).split(/[;.]/)[0].trim() + ']' : ''}`);
