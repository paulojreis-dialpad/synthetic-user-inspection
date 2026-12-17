// Keeps a sign-in across browser restarts.
// A session cookie (no Expires) is dropped when a persistent browser context closes, so a profile that was signed in through `sw login`
// opened later, headless, is signed out. The fix: `sw login` writes the cookies it sees while its window is open to <profile>/sui-session.json,
// and every browser the tool starts on that profile puts them back, giving session cookies a finite expiry so they now persist in the profile.
import fs from 'node:fs'; import path from 'node:path';

export const SESSION_FILE = 'sui-session.json';
export const DEFAULT_SESSION_HOURS = 12;
const expand = p => String(p || '').replace(/^~/, process.env.HOME);
export const sessionFile = profileDir => path.join(expand(profileDir), SESSION_FILE);
// browser.sessionHours: how long a restored session cookie lives. Anything that is not a positive number means the default.
export const sessionHours = h => { const n = Number(h); return Number.isFinite(n) && n > 0 ? n : DEFAULT_SESSION_HOURS; };

// What the window holds right now. Cookies only: storageState() may open a helper tab to read other sites' local storage, which would flash in a visible window.
export async function captureState(ctx) {
  if (typeof ctx.cookies === 'function') return { cookies: await ctx.cookies(), origins: [] };
  return await ctx.storageState();
}
// Written atomically, readable by this user only (it holds session cookies).
export function writeSession(state, profileDir) {
  const f = sessionFile(profileDir), tmp = `${f}.${process.pid}.tmp`;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  try { fs.writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 }); fs.chmodSync(tmp, 0o600); fs.renameSync(tmp, f); }
  catch (e) { try { fs.rmSync(tmp, { force: true }); } catch {} throw e; }
  return f;
}
// Call while the context is still open. Throws when the state cannot be read or written.
export async function saveSession(ctx, profileDir) {
  let state; try { state = await ctx.storageState(); } catch { state = await captureState(ctx); }
  writeSession(state, profileDir);
  return state;
}

const keyOf = c => `${c.name}\u0000${String(c.domain || '').replace(/^\./, '').toLowerCase()}\u0000${c.path || '/'}`;
// Put the saved cookies back into a freshly started persistent context. Never throws; returns how many cookies it added (0 when there is no usable file).
// A cookie the profile already holds is left alone (it may be newer); a session cookie (expires -1) gets expires = now + hours so it survives the next close.
export async function restoreSession(ctx, profileDir, { hours = DEFAULT_SESSION_HOURS } = {}) {
  try {
    const st = JSON.parse(fs.readFileSync(sessionFile(profileDir), 'utf8'));
    const now = Math.floor(Date.now() / 1000), until = now + Math.round(sessionHours(hours) * 3600);
    const have = new Set(); try { for (const c of await ctx.cookies()) have.add(keyOf(c)); } catch {}
    const todo = (Array.isArray(st?.cookies) ? st.cookies : [])
      .filter(c => c && typeof c === 'object' && c.name && typeof c.value === 'string' && (c.domain || c.url) && !have.has(keyOf(c)) && !(c.expires > 0 && c.expires <= now))
      .map(c => c.expires === -1 || !(c.expires > 0) ? { ...c, expires: until } : c);
    if (!todo.length) return 0;
    try { await ctx.addCookies(todo); return todo.length; }
    catch { let n = 0; for (const c of todo) { try { await ctx.addCookies([c]); n++; } catch {} } return n; }
  } catch { return 0; }
}

// Copy a saved profile for a throwaway browser (a profile can only be open once at a time). Leaves out locks and caches, never the saved session.
const SKIP = /(^|\/)(Singleton\w*|lockfile|Cache|Code Cache|GPUCache|Service Worker)$/;
export function copyProfile(src, dst) {
  fs.cpSync(src, dst, { recursive: true, filter: f => path.basename(f) === SESSION_FILE || !SKIP.test(f) });
}
