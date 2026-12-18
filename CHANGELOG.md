# Changelog

## 0.6.3

Fix: the 0.6.2 manifest still said 0.6.1; 0.6.3 has the right version. Use 0.6.3.

## 0.6.1

Fix: a walk could stay alive for many minutes after the persona finished (found when the last action opened a microphone test in headless Chromium), so no report was produced.
- Every step after the persona stops (snapshot, local-assets summary, final text, title, screenshot) now has a time limit and falls back to what it has.
- `run.json` and `steps.json` are written before the browser closes; closing gets 10 s, then the browser is killed and the walk exits.
- A walk stopped by SIGTERM or SIGINT writes a `run.json` saying so (exit 143 or 130) instead of leaving nothing.

## 0.6.0

Safety fix: a run on a signed-in app whose profile was not signed in typed credentials into the company SSO.
- A sign-in page now stops a run before any model call (`blocked: sign-in required`); a landing page off the allowed hosts stops it too.
- The tool never types into password or code fields, or any field on a sign-in page, and never types an email the author did not give. Typed text in credential fields is not stored; emails are masked in steps, results and the report.
- Only the start host is allowed by default. `allowedHosts: ['*']` needs `allow_other_sites: yes` in the wizard.
- `sw login` re-opens the start URL headless and prints `Signed in: yes/no/unknown` (exit 3 on no). `sw batch` runs the same check and refuses to start when it fails, and stops early when runs hit a sign-in page (exit 5).
- Session cookies are lost when the browser profile closes; `sw login` now saves them to `sui-session.json` (mode 0600, `browser.sessionHours`, default 12) and restores them. SSO bound to the device cannot be fixed this way.
- When more than half the runs end on a sign-in page, the report shows a "not signed in" banner, lists no issues, makes no model calls and does not open itself.
- The model command still sees the signed-in account email; no setting hides it. `sw doctor --context` warns about it.

## 0.5.2

Fix: `sw login` did nothing, silently and with exit 0, when the skill was started through a symlink (the main block compared a symlinked path with a real one); it now compares real paths, `bin/sw` resolves symlinks, and a login that cannot run says why and exits non-zero. `sw login` now also grants the local-network permission when the adapter has `browser.localDevAssets`.

## 0.5.1

Local dev builds: `sw scan`, `walk`, `sizes` and `batch` notice files that fail to load from this machine (localhost) and say so in plain words (scan notes and `blocking`, the report's problems list, and a BLOCKED stop before any walkthrough). New opt-in `browser.localDevAssets: true` (or `--local-dev`) grants Chromium's local-network-access permission to the tool's own browser for the start origin only; off by default, Chromium only, and stamped in the report's limits box. The "missing styles" message alone no longer blocks when files from this machine loaded.

## 0.5.0

Headless as often as we can: a saved profile now runs headless by default (it used to default to a visible window); `sw batch` probes the site once with a copy of the profile and switches to visible windows, one at a time, only when the site turns headless away (remembered for a day; `--fresh-probe`, `--no-probe`); the human-check fallback window now reuses the saved profile. New: behavioural signals (`signals.json`, a report section and derived issues from what the runs did).

## Unreleased

- Report: a "What the synthetic personas did" section built from the run steps (going back, repeats, rewording a search, scrolling back, extra steps, tool failures kept apart), patterns shared by 2+ runs with a step strip, and issues derived from them; also written to `signals.json`.

## 0.4.0

The report says only what the data supports.
- Outcome: the judge sees the persona's own reason for stopping, the full page text and the screenshots, must quote its evidence, and the report shows when the persona and the judge disagree. Runs that reach the goal on a different page (for example from a summary box) get their own issue.
- Counts: every issue count is derived from the run steps with strict term rules and cross-checked against an independent count (differences are listed in the appendix); tool issues count failed steps, page checks carry no run counts, a scroll claim counts only runs that scrolled.
- Personas: identical personas are said to be one persona repeated; `sw check`/`sw build` warn about role overrides and personas with no knowledge items.
- Report: persona ids shown, a path summary with steps to goal and time, sections for task issues, probably the tool, wording review of other pages (collapsed) and page checks (collapsed, de-duplicated), the models and profile used, and the goal wording's overlap with page headings.
- Page checks: names with visible text are not flagged, only really cut text is, skip links are ignored, windows clamped by the screen are detected and not captured twice.
- Copy review quotes are checked against the page they are attached to.

## 0.3.2

Fix: a walkthrough no longer crashes when the page it reads is mid-navigation and has no body yet (5 of 12 runs on a help site, in visible-window mode). A crashed walkthrough now saves its error message in run.json.

## 0.3.1

Report: highlight labels stay inside the crop, the legend says when a numbered mark is outside the crop, and tool-suspected findings no longer carry a theme tag. The wrapped-text test no longer depends on the machine's fonts (CI fix).

## 0.3.0

The report opens in the browser when it is built (off with SUI_NO_OPEN=1 or --no-open). `sw batch` keeps a one-line progress file with time left and `sw progress <run folder>` prints it; the skill tells the agent to relay it every minute.

Outcome: `sw outcome <run folder>` groups the runs by the page they ended on and has a model judge each page against the goal (met yes, partly or no, labelled a judgement; a success check decides when the task has one); `batch` runs it while the size check runs. With more than 3 sizes, walkthroughs run at 3 of them and the size check at all (`build --all-sizes-walk` walks every size).

Fast path for a first message with a site and a goal, estimate and smaller default scope, browser-window notice, shorter messages, repeats default 3.

## 0.2.0

Wording: output now speaks of synthetic personas, never of people or users, and says plainly that real users must confirm every hypothesis.
Repeats: the wizard asks how many repeats per person and size (default 5); the report shows "N claimed done, M gave up (K repeats)" and flags repeats that disagreed.
The simulated person can now drag sliders, hover and press keys; scrolls act on the open dialog and report what moved; control state (checked, disabled) is shown; the control picker also sees the screenshot.
Screenshots: the tool waits for the app to load (including a splash hiding the app) before photographing, keeps no screenshot of a page that stays empty, checks that each issue's screenshot shows it, and lists blank screenshots as tool problems.
Issues: "stops the task" is demoted when a tool limit may be the cause; each issue lists other explanations; counts come from code; runs that begin the same way count as one cause.
Report redesigned (Dialpad look, issues first, screens by size after); `sw report --reuse` rebuilds from saved issues. `sw login` exits when its window closes. `batch` supports a per-run `reset` command and `--concurrency`.
One consolidated report for several people: `sw batch --test A --test B` runs them together, `sw combine` merges batches run separately. The report shows who got through and how many people hit each issue. Progress lines read "persona 2 of 4, size 3 of 5". `batch --concurrency N` runs in parallel, each worker with its own copy of the saved browser profile.

Dependencies install into `$SUI_HOME/deps` instead of the skill folder, so `npx skills list` shows the skill unmodified and updates keep them. Fixed paths with spaces (`batch`, `sizes`, `copy`).

## 0.1.1

Skill moved to `skills/synthetic-user-inspection/` so `npx skills add` and the Claude Code plugin work. First-run fixes: safe `install-skill`, `--help` everywhere, `SUI_HOME` created, `scan --into`, default run folder, Codex sandbox check, batch progress, tool-side stops kept out of the issue list.

## 0.1.0

First version. Setup and doctor, wizard (scan, check, build), walkthroughs with the claude and codex commands, size check, wording review, HTML report, pop-up clearing, human-check hand-over to a visible window.
