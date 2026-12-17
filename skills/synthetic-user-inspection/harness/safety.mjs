// Hard safety rules, enforced in code (never by names or by the model's good behaviour):
//   1. A sign-in wall stops a run before any model call. The persona never signs in, types credentials, or follows a login redirect to an identity provider.
//   2. Credential fields (password, one-time code, username) and real-looking email addresses are never typed.
//   3. Emails and credentials are masked in everything the tool stores or shows.

// Identity providers and single sign-on hosts. A page here is a sign-in page whatever its path.
export const IDP_HOST = /(^|\.)(okta\.com|oktapreview\.com|okta-emea\.com|auth0\.com|onelogin\.com|pingidentity\.com|pingone\.(com|eu|asia)|duosecurity\.com|jumpcloud\.com|login\.microsoftonline\.com|login\.live\.com|login\.windows\.net|accounts\.google\.com|appleid\.apple\.com|login\.salesforce\.com|id\.atlassian\.com|github\.com\/login)$|^(sso|idp|login|signin|auth|accounts|identity)\./i;
export const LOGIN_PATH = /(^|\/)(log-?in|sign-?in|log-?on|sso|saml2?|oauth2?|authorize|auth|session\/new|users\/sign_in|accounts\/login|connect\/authorize)(\/|$|\?|\.)/i;
const SIGN_IN_WORDS = /\b(sign[- ]?in|log[- ]?in|single sign[- ]?on|authenticat|verify (it'?s )?you|enter (your )?(password|passcode|code))\b/i;

const hostOf = u => { try { return new URL(u).hostname.toLowerCase(); } catch { return ''; } };
const pathOf = u => { try { const x = new URL(u); return x.pathname + x.search; } catch { return ''; } };

// Pure. page = { url, title, text, hasPassword, hasUserField }; ctx = { startHost, allowedHosts: [hostnames], redirectedTo: url blocked on the way here }.
// Returns { wall: boolean, kind, reason }.
export function classifyWall(page = {}, ctx = {}) {
  const url = page.url || '', host = hostOf(url), start = String(ctx.startHost || '').toLowerCase();
  const allowed = new Set([start, ...(ctx.allowedHosts || []).filter(h => h && h !== '*').map(h => String(h).toLowerCase())]);
  const off = !!host && !!start && !allowed.has(host);
  const idp = !!host && IDP_HOST.test(host), loginUrl = LOGIN_PATH.test(pathOf(url)), inputs = !!(page.hasPassword || page.hasUserField);
  const words = SIGN_IN_WORDS.test(`${page.title || ''} ${String(page.text || '').slice(0, 800)}`);
  if (ctx.redirectedTo && (IDP_HOST.test(hostOf(ctx.redirectedTo)) || LOGIN_PATH.test(pathOf(ctx.redirectedTo)))) return { wall: true, kind: 'redirect', reason: `the app redirected to a sign-in page (${hostOf(ctx.redirectedTo)}${pathOf(ctx.redirectedTo).split('?')[0]})` };
  if (page.hasPassword) return { wall: true, kind: 'password-field', reason: 'the page has a password field' };
  if (idp && (inputs || loginUrl || words)) return { wall: true, kind: 'identity-provider', reason: `the page belongs to an identity provider (${host})` };
  if (off && loginUrl) return { wall: true, kind: 'off-origin-login', reason: `the app sent the browser to another site's sign-in address (${host}${pathOf(url).split('?')[0]})` };
  if (inputs && SIGN_IN_WORDS.test(`${page.title || ''} ${String(page.text || '').slice(0, 200)}`)) return { wall: true, kind: 'sign-in-form', reason: 'the page asks for a username or email and says it is a sign-in page' };
  if (off && inputs) return { wall: true, kind: 'off-origin-login', reason: `the app sent the browser to another site (${host}) that asks for a username or email` };
  if (loginUrl && inputs) return { wall: true, kind: 'login-url', reason: 'the address is a sign-in page and it asks for a username or email' };
  return { wall: false, kind: null, reason: null };
}

// In-page: what a sign-in page looks like. Run with page.evaluate(inspectSignIn); iframes are not searched (an embedded login would show up as its own page).
export function inspectSignIn() {
  const vis = e => { const r = e.getBoundingClientRect(), cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const inputs = [...document.querySelectorAll('input')].filter(vis);
  const hasPassword = inputs.some(i => i.type === 'password' || /current-password|new-password/i.test(i.autocomplete || ''));
  const hasUserField = inputs.some(i => /^(email|tel)$/i.test(i.type) || /username|email|webauthn/i.test(i.autocomplete || '') || /(^|[^a-z])(user(name)?|login|email|identifier)([^a-z]|$)/i.test(`${i.name} ${i.id}`));
  return { hasPassword, hasUserField, title: document.title, text: (document.body?.innerText || '').slice(0, 800) };
}

// A field a persona may never type into, from what the page snapshot knows about it ({ type, name, placeholder, autocomplete, id, label }).
export function isCredentialField(item = {}) {
  const t = String(item.type || '').toLowerCase(), ac = String(item.autocomplete || '').toLowerCase();
  if (t === 'password') return true;
  if (/current-password|new-password|one-time-code|username/.test(ac)) return true;
  return /(pass(word|code|phrase)?|one[- ]?time|otp|2fa|mfa|verification code|security code|auth(entication)? code|pin code|secret)/i.test(`${item.name || ''} ${item.id || ''} ${item.placeholder || ''} ${item.label || ''}`);
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const FAKE_DOMAIN = /@(([a-z0-9-]+\.)*example\.(com|org|net)|[a-z0-9.-]+\.(invalid|test|example|localhost))$/i;
export const emailsIn = s => String(s ?? '').match(EMAIL) || [];

// Why this text must not be typed into this field (null when it may be). `allowed` is a Set of strings the author wrote in the input files (task, persona, answers).
export function typedTextProblem(text, item = {}, allowed = new Set()) {
  if (isCredentialField(item)) return 'this is a password, code or username field: personas never type credentials';
  const real = emailsIn(text).filter(e => !FAKE_DOMAIN.test(e) && ![...allowed].some(a => a.toLowerCase() === e.toLowerCase()));
  if (real.length) return 'a real-looking email address that is not in the author\'s inputs: personas do not type real people\'s details (use a made-up one such as alex.morgan@example.invalid)';
  return null;
}

// Masking for anything stored or shown. Emails become [email]; a typed value in a credential field becomes [credential].
export const redactText = s => typeof s === 'string' ? s.replace(EMAIL, '[email]') : s;
export function deepRedact(v) {
  if (typeof v === 'string') return redactText(v);
  if (Array.isArray(v)) return v.map(deepRedact);
  if (v && typeof v === 'object') { const o = {}; for (const [k, x] of Object.entries(v)) o[k] = deepRedact(x); return o; }
  return v;
}
// What to store for text the persona typed.
export const redactTyped = (text, item) => isCredentialField(item) ? '[credential, not stored]' : redactText(text);

// Emails the author wrote into the input files may be typed.
export function allowedStringsFrom(texts = []) { const s = new Set(); for (const t of texts) for (const e of emailsIn(t)) s.add(e); return s; }
