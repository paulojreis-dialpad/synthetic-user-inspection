# Synthetic user inspection: MVP plan

Draft v3.1, 2026-12-11, trimmed to what the MVP needs.

## What it is

A skill that runs a synthetic persona (a language model role-playing a described person) through a task on a web app, checks the screens at common window sizes, and reads the copy. It hands back a prioritised list of hypotheses for a designer to check with real users. It is best-effort, not research, and never replaces testing with real users; every report says so.

## Agent-agnostic by design

Everything that matters lives in a command-line tool, `sw`, that any agent with a shell can run. The skill text is plain instructions that any agent can follow.

- The tool does all model calls itself (synthetic persona, control picker, copy review, review pass) through a provider layer, so the host agent needs no image support and no subagents. The synthetic persona never runs inside the host agent.
- Providers in the MVP: the `claude` command and the `codex` command, each using the author's own plan (no API keys).
- The host agent's job: run the wizard, call `sw`, show the report. Targets for the MVP: Claude Code and one other agent we can test (Codex is the likely second).
- Skill folder: `SKILL.md` in the common agent-skill format, an `AGENTS.md` that points to it, and a README for people with no agent at all. 
- Claude app and other hosts without a shell: later, as an MCP wrapper over the same tool.

## Setup and browser handling (in the MVP)

`sw setup` and `sw doctor` make the first run work and explain failures in plain words.
- Checks Node; if missing, offers to fetch a portable copy into `~/.synthetic-user-inspection` (checksum verified).
- Installs dependencies. Finds Chrome or Edge and uses it; otherwise offers to download a browser, with the size and the reason.
- Launches a test page and takes a screenshot to prove it works.
- Detects which model command works (claude, codex) and says what to install or sign in to if none does.
- Per target URL: reachable? certificate or proxy error? sign-in needed? bot check shown? For a sign-in or a human check it opens a visible window with a saved profile so the person running the skill does it, then continues. It never hides that the browser is automated and never tries to pass a check itself.

## The wizard

The agent asks one step per message, with a progress line ("Step 3 of 7"), 2 to 4 options plus free text, a sensible default, "skip" and "back". Steps and questions are defined once in `wizard.yaml`, so every agent asks the same things. After each answer the agent writes the answers file and runs `sw check`, which returns what is missing or thin and the next question.

1. Link. Paste the URL. The tool scans it (reachable, sign-in, human check, main screens, terms found) and says what it found.
2. Flow to test. The task in the persona's words, where it starts, what "done" looks like (the tool proposes one from the scan). One flow for the MVP.
3. Who the persona is. Job or role, how often they do this, experience with this kind of tool or product, how they behave (skims or reads, patience, what they avoid). Pick a saved persona, or build one.
4. What the persona knows and doesn't. Terms from the scan, a few at a time: knows it, has a wrong idea, never seen it. General knowledge of the domain. For a wrong idea, what they think it means.
5. Where the persona uses it (environment). Device and screen sizes (presets, small laptop and phone by default), browser, keyboard only or zoomed, noise or interruptions.
6. Context. Why the persona is doing this now and how much time it has. Anything else (who is involved, what they tried before) is optional.
7. Review and run. Summary of the persona and test, which checks to include (sizes, copy, walkthrough), 3 runs, go.

Saved personas are reused; a returning author can jump to step 2 with a persona chosen.

## Entry points

- Wizard (default): the steps above.
- `sizes <url>`: screens at chosen sizes with layout flags. No model. Skips the wizard.
- `copy <url>`: a model reads the screens and lists jargon, vague buttons, dead-end errors and unexplained terms.

## How a run works

A synthetic persona sees a screenshot and visible text and answers short per-screen questions; a second call picks the control; code clicks, counts steps and dead ends and checks success. Basic limits: blocked click names (also applied to Enter), step and dead-end budgets; links may go to any web site (default `allowedHosts: ["*"]`) but never to `file:` or the local network unless the adapter names the host. A human check is never bypassed. A review pass merges duplicates and drops issues the screenshots and trace don't support.

## Report

One HTML page, in this order:
1. What this can't tell you (fixed short box).
2. Screens by size: contact sheet with flagged areas.
3. Issues (hypotheses), most important first. Each: what, where (screenshot), why it might matter, how it was found (size check, copy review, walkthrough), and a question to check with real users. Order rule stated in the report: persona did not complete the task, then repeated across personas, runs or sizes, then may cause confusion, then cosmetic. No scores, no pass or fail, no rates.
4. Appendix: persona and answers, runs, model commands used, problems with the tool itself.

## Build order

1. DONE 2026-12-11: `sw setup`, `sw doctor` and the per-URL checks, including the visible-window path for sign-in and human checks. Results under "Verified" below.
2. DONE 2026-12-11: provider layer (claude command and codex command, both tested end to end on the fixture) and the harness fixes: page settling, control lookup just before acting, phone emulation, new tabs, success check after each action, persona text limited to what the screenshot shows, Enter checked against blocked names, shadow DOM and pointer-cursor controls, dialogs logged.
3. DONE 2026-12-11: `wizard.yaml`, `sw scan`, `sw check`, `sw build`, `sw personas`, neutral `SKILL.md` and `AGENTS.md`. Driven end to end by Claude Code and by Codex with scripted answers (both produced the same valid test files); a real back-and-forth conversation with a person is still to be tried.
4. DONE 2026-12-11: `sw sizes`, `sw copy`, `sw report` (single HTML file: caveat box, contact sheet with flagged boxes, issues in the stated order, appendix) and the review pass. Tested on the fixture: 9 of the 10 seeded defects reported on the first full run, the tenth (search button below the fold on a small laptop) after the review prompt was told not to drop such findings.
5. Trial with two or three designers; fix what they hit.

## Later, not in the MVP

Plugin wrapper for Claude Code, a no-persona control run, API-key providers (for CI and people with neither agent), different commands for persona and review, MCP wrapper and Claude app support (open: how it calls a model), desktop extension, more agents, single executables, automated leak probes, formal calibration against real studies, several flows or personas per test.

## Light sanity checks

- The local fixture has 10 seeded defects; the report should surface the applicable ones. Add a few decoys.
- Compare the first real report with what a designer already knows about that flow, and note what it missed and got wrong.
- Run the same wizard and test through Claude Code and Codex; note where the results differ.

## Verified in step 1 (2026-12-11, on this machine)

- Playwright drives the installed Chrome without any browser download. It also launches its bundled Chromium and WebKit when present. With WebKit missing, tablet and big-phone presets fall back to Chromium with mobile emulation (tested in a clean home folder).
- A portable Node can be fetched and checksum-verified on macOS (tested from an empty environment with no Node). Windows still needs a manual Node install or a PowerShell script (not built).
- `claude -p` with `Read(./**)` in don't-ask mode refuses `../file` and absolute paths outside its folder. Isolation of the persona call holds.
- Codex: `codex exec` accepts an image (`-i`), returns valid JSON against a schema (`--output-schema`, `-o`), answered a screenshot question correctly in about 5 seconds. It hangs unless stdin is closed. It is signed in through ChatGPT (a plan, no key). It is installed under nvm and not on PATH, so lookup has to search there.
- Codex reads `AGENTS.md` and loads skills from both `.codex/skills/` and `.agents/skills/` in a project, and runs them when asked. So one skill folder can be linked into `.claude/skills`, `.agents/skills` and `.codex/skills`.
- The Claude desktop app bundles its own macOS `claude` command under its data folder (`Application Support/Claude/claude-code/<version>/.../claude.app/Contents/MacOS/claude`). It runs. `sw doctor` now finds it, so desktop-app users need no separate install.
- Still unverified: Codex app login sharing with the command line, corporate proxies and certificates, saved-profile sign-in persistence on a real sign-in site, Windows.
