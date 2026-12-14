import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
const depsDir = path.resolve((process.env.SUI_HOME || path.join(os.homedir(), '.synthetic-user-inspection')).replace(/^~(?=$|\/)/, os.homedir()), 'deps');
const fallbackParent = pathToFileURL(path.join(depsDir, 'index.mjs')).href;
export async function resolve(specifier, context, nextResolve) {
  try { return await nextResolve(specifier, context); }
  catch (e) {
    if (e?.code === 'ERR_MODULE_NOT_FOUND' && /^[a-z@]/i.test(specifier) && !specifier.startsWith('node:')) return nextResolve(specifier, { ...context, parentURL: fallbackParent });
    throw e;
  }
}
