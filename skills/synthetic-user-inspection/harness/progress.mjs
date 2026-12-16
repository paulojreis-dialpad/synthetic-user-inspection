// sw progress RUN_FOLDER: one line saying how far a running batch is (reads progress.txt that `sw batch` keeps up to date).
import fs from 'node:fs'; import path from 'node:path';
const dir = path.resolve(process.argv[2] || '.');
try { process.stdout.write(fs.readFileSync(path.join(dir, 'progress.txt'), 'utf8')); } catch { console.log('No progress file in ' + dir + ' (the batch has not started, or this is not a run folder).'); process.exit(1); }
