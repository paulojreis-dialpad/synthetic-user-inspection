// The hard safety rules: sign-in walls, credential fields, real emails, masking.
import { pathToFileURL } from 'node:url';
export default async function ({ check, here, path }) {
  const s = await import(pathToFileURL(path.join(here, 'safety.mjs')).href);
  const ctx = { startHost: 'app.example.com', allowedHosts: ['app.example.com'] };
  const w = (page, c = ctx) => s.classifyWall({ title: '', text: '', ...page }, c);
  check('safety: a page with a password field is a sign-in wall', w({ url: 'https://app.example.com/app', hasPassword: true }).wall === true);
  check('safety: an identity provider page (Okta) is a sign-in wall even without a form', w({ url: 'https://dialpad.okta.com/app/x/sso/saml', title: 'Dialpad - Sign In' }).wall === true);
  check('safety: Google sign-in is a sign-in wall', w({ url: 'https://accounts.google.com/v3/signin/identifier', hasUserField: true }).wall === true);
  check('safety: a redirect to an identity provider that was blocked on the way is a sign-in wall', w({ url: 'about:blank' }, { ...ctx, redirectedTo: 'https://dialpad.okta.com/sso/saml' }).kind === 'redirect');
  check('safety: a login URL that asks for a username or email is a sign-in wall', w({ url: 'https://app.example.com/login', hasUserField: true }).wall === true);
  check('safety: another site that asks for an email is a sign-in wall', w({ url: 'https://other.example.org/x', hasUserField: true }).kind === 'off-origin-login');
  check('safety: an ordinary app page is not a wall', w({ url: 'https://app.example.com/app/history', title: 'Inbox', text: 'Inbox Contacts Settings' }).wall === false);
  check('safety: a public page with a "Log in" link and no form is not a wall', w({ url: 'https://app.example.com/', title: 'Welcome', text: 'Log in  Sign up  Pricing' }).wall === false);
  check('safety: a login-looking path with no input is not a wall by itself', w({ url: 'https://app.example.com/login-help', text: 'How to reset' }).wall === false);

  check('safety: password, one-time code and username fields are credential fields', s.isCredentialField({ type: 'password' }) && s.isCredentialField({ type: 'text', autocomplete: 'one-time-code' }) && s.isCredentialField({ type: 'text', autocomplete: 'username' }) && s.isCredentialField({ name: 'passcode' }) && s.isCredentialField({ placeholder: 'Verification code' }));
  check('safety: a search box and a plain text field are not', !s.isCredentialField({ type: 'text', name: 'q', placeholder: 'Search' }) && !s.isCredentialField({ type: 'text', name: 'company' }));
  const allowed = s.allowedStringsFrom(['contact: jo@corp.test please']);
  check('safety: a password is never typed, whatever the text', s.typedTextProblem('hunter2', { type: 'password' }, allowed) !== null);
  check('safety: a real-looking email is never typed unless the author wrote it in the inputs', s.typedTextProblem('someone@dialpad.com', { type: 'text' }, allowed) !== null && s.typedTextProblem('jo@corp.test', { type: 'text' }, allowed) === null);
  check('safety: a made-up email on a reserved domain may be typed', s.typedTextProblem('alex.morgan@example.invalid', { type: 'email' }, allowed) === null && s.typedTextProblem('a@b.example.com', { type: 'email' }, allowed) === null);
  check('safety: an ordinary search is not a problem', s.typedTextProblem('turn on AI for company', { type: 'text', name: 'q' }, allowed) === null);
  check('safety: emails are masked in strings and nested data', s.redactText('write to paulo.reis@dialpad.com now') === 'write to [email] now' && JSON.stringify(s.deepRedact({ a: ['x@y.com'], b: { c: 'ok' } })) === '{"a":["[email]"],"b":{"c":"ok"}}');
  check('safety: text typed into a credential field is stored as a placeholder, not the value', s.redactTyped('password123', { type: 'password' }) === '[credential, not stored]' && s.redactTyped('hello a@b.com', { type: 'text' }) === 'hello [email]');
}
