# Design notes and decisions

- Host allow-list blocks only top-level navigation to other hosts. Blocking subresources broke a site's human-check widget (grey empty bar).
- Bot-protected sites (2026-12-10): the check widget loaded once the host rule was fixed, but the synthetic persona's press-and-hold returned "Please try again" in the automated browser. That is the bot protection working. Decision: no spoofing of automation signals; such sites are not test targets. Use fixtures and our own apps.
- Human checks (2026-12-11): a headless run that meets a check now opens a visible window at the same page (its own saved profile), prints `HUMAN CHECK`, waits up to 5 minutes for the person running the skill, then carries on. Detection uses one shared pattern list in `lib.mjs`; new wordings need adding there. Tested with a fixture page that clears only in a visible browser.
- Human checks (2026-12-10): One flight-search site showed a captcha to automated Chromium, headless or visible. Approach: never bypass; ask the person running the skill to pass it in the visible window, then continue (`walk.mjs` pauses and resumes; `sw login` for a saved profile). Re-challenges are likely.

- A flight-search site was the first idea for a test site. It showed a captcha to automated Chromium; no workaround attempted. The fixture replaces it.
- Persona and executor calls use `claude -p` with `--setting-sources ""`, no MCP and no slash commands, so the synthetic persona sees no memory or project files. Managed organization settings still apply and can't be turned off.
- Node comes from nvm, not on PATH in non-interactive shells: use `bin/sw`.
- Nonsense-word masking of unknown terms was built, used once (on a public news site) and removed on request (2026-12-10). Knowledge gaps are now prompted only, which the research says is the weak point; leak probes and the verifier have to cover it.
