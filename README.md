# synthetic-user-inspection

An agent skill and command-line tool that walks through a web app as a synthetic persona (a language model role-playing a described person), checks how the screens look at real window sizes, and reads the copy for jargon. It hands back one HTML report with a prioritised list of hypotheses.

It is a cheap, best-effort hypothesis generator, not research. A synthetic persona is not a user and says nothing about what real users do, say or understand. Real users must confirm every hypothesis, and every report says so. Its output is never what users said or did: no scores, no pass or fail, no rates or "% of users".

Works with Claude Code and Codex (any agent that can run a shell command and read files). The tool does all browsing and model calls itself, using your own `claude` or `codex` command, so there are no API keys.

## Quick start

One sentence with a link and a goal is enough: "Use the synthetic-user-inspection skill on <url> to find out whether a new admin can <goal>". The agent drafts a persona, asks only what is missing, shows the plan with an estimate, and waits for your go.

A visible browser window may open (human checks, sign-in) and may open and close while it runs, which can get in the way of your work. The agent tells you before it does.

## What you get

- `sw sizes <url>`: the page at phone, tablet, laptop and monitor sizes with layout flags. No model, takes seconds.
- `sw copy <url>`: a model reads the wording and lists jargon, vague buttons and dead-end errors.
- The wizard: your agent asks, one step at a time, for the link, the flow, who the persona is, what it knows and doesn't, where it uses the app and its situation. Then it runs the walkthroughs, the size check and the wording review, and builds `report.html`.

The report has a short "what this can't tell you" box, every screen at every size with the flagged areas outlined, the issues most important first (persona did not complete the task, repeated, may cause confusion, cosmetic), a question to check each issue with real users, and an appendix.

## Install

You need Node 20+ (or let setup fetch one), Chrome or Edge (or let setup download Chromium), and the `claude` or `codex` command signed in.

```sh
npx skills@latest add paulojreis-dialpad/synthetic-user-inspection
```

It asks which agents and whether to install for this project or everywhere. Or be explicit: `-a claude-code -a codex` picks the agents, `-g` installs for every project. This uses the open [`skills`](https://github.com/vercel-labs/skills) installer; the repository is private, so it needs git or `gh` access to it. The installer sends anonymous usage data unless you set `DISABLE_TELEMETRY=1`.

In Claude Code you can also install it as a plugin:

```
/plugin marketplace add paulojreis-dialpad/synthetic-user-inspection
/plugin install synthetic-user-inspection@synthetic-user-inspection
```

Restart your agent after installing. The first time you use the skill, dependencies install themselves (Playwright and a YAML reader, about 20 MB). The agent also runs `bin/sw setup` for the Node and browser checks, and that asks before downloading anything big. To do it yourself, run `bin/sw setup` and then `bin/sw doctor --live` from the installed folder, for example `.claude/skills/synthetic-user-inspection/` or `.agents/skills/synthetic-user-inspection/`. The dependencies live in `~/.synthetic-user-inspection/deps` (or `$SUI_HOME/deps`), outside the skill folder, so updating the skill leaves them alone and the installed folder stays unmodified.

Without npm, clone the repository and link the skill yourself:

```sh
git clone https://github.com/paulojreis-dialpad/synthetic-user-inspection
cd synthetic-user-inspection/skills/synthetic-user-inspection
bin/sw setup
bin/sw install-skill --project DIR   # one project (recommended); or --global for every project
```

Run data (reports, saved personas, browser profiles) goes in `~/.synthetic-user-inspection`; set `SUI_HOME` to use another folder. `bin/sw --help` lists every command, and every command takes `--help`.

Then ask your agent to "inspect this flow with a synthetic persona who is new to it" or "check how this page looks on a laptop", or run a short path yourself:

```sh
bin/sw sizes https://example.com
bin/sw copy https://example.com
```

## How it works

A walkthrough is a loop owned by code: a synthetic persona (a language model) sees only a screenshot and the text visible in it, a second call picks the control it described, and code clicks, counts steps and dead ends, and checks success. The persona's "doesn't know X" is an instruction, not something hidden from the model, so hypotheses that depend on unfamiliar words are weaker. A review pass merges duplicates and drops findings the screenshots don't support.

Safety: read-only by default. Blocked click names (sign in, buy, delete, send) stop the persona from acting on a site. Links to other sites are followed by default; web pages only, never `file:` or the local network unless the adapter lists that host by name. Adapters can narrow this with `allowedHosts`. Cookie banners and pop-ups are cleared before screens are looked at. A human check (captcha) is never bypassed and the tool never hides that the browser is automated: a run that meets one opens a visible window and waits for you.

## Saved personas

The wizard can save a persona for reuse (`~/.synthetic-user-inspection/personas/<id>.yaml`). A saved persona can also be written from research: add `evidence` (what each trait is based on, tagged `[INTERVIEW]`, `[DATA]` or `[ASSUMPTION]`), `sources` (study names) and `unknown_hints` (words real users like this often misread). The wizard offers those words first and the report's appendix shows the evidence. Keep personas built from internal research out of this repository.

## Status

Early (v0.1). Tested end to end on the local fixture in `fixtures/flights/` (a flight-search mock with ten planted defects) and on a few public sites. Not yet tried with real designers on real flows, and never checked against real users. See `docs/PLAN.md` for the plan and what was verified, and `docs/NOTES.md` for decisions.

Known gaps: Windows is untested; keyboard-only and screen-reader checks are not built; the persona's knowledge limits are prompt-only; the quality of the hypotheses has not been calibrated against real studies.

## Develop

```sh
cd skills/synthetic-user-inspection/harness && npm ci && node selftest.mjs   # size check against the fixture, no model needed
```

Layout: everything the agent needs is in `skills/synthetic-user-inspection/`: `SKILL.md` and `AGENTS.md` (instructions), `wizard.yaml` (the questions), `bin/sw` (entry point), `harness/` (the tool), `presets/` (window sizes), `adapters/` (per-app settings), `fixtures/` (test app), `report-outline.md`. Plan and notes are in `docs/`.

## Licence

None yet: all rights reserved.
