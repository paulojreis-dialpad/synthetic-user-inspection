---
name: synthetic-user-inspection
description: Walk through a web app as a synthetic persona (a language model role-playing a described job, knowledge, device and situation), check how the screens look at real window sizes, and read the copy for jargon. Use when someone wants a synthetic-user walkthrough, a check of labels or wording, how a screen looks on a laptop or phone, or a pre-test sanity check of a flow. The result is a prioritised list of hypotheses for a designer to check with real users, never test results and never what real users did or said.
---

# Synthetic user inspection

This is a hypothesis generator, not research. A synthetic persona is a language model role-playing a description the author wrote; it is not a user, it has no real experience, and it already knows a lot about products and words. Its output says nothing about what real users do, say, understand or feel. Every hypothesis must be confirmed by real users before anyone acts on it, and every report says so. It never replaces testing with real users.

You (the agent) run a short wizard with the person running the skill (the author of the persona description), then run `sw`, a command-line tool that does the browsing and all the model calls. You need only a shell and the ability to read and write files. `sw` lives in `bin/` next to this file; use its full path or add it to your PATH.

## First time

Run `bin/sw doctor` (the first run installs the tool's dependencies by itself, about 20 MB). If it reports problems, run `bin/sw setup` (it asks before downloading anything) and show the person any message it prints. Do not continue until `doctor` says "Ready to run".

In Codex, anything that opens a browser (`doctor`, `scan`, `sizes`, `copy`, `login`, `batch`) must run outside Codex's sandbox: ask for that permission when you run it. Inside the sandbox browsers crash and macOS shows "quit unexpectedly" dialogs. `doctor` detects the sandbox and says so; if you have already been approved to run outside it, `bin/sw doctor --browsers` forces the browser check.

## The wizard

The questions live in `wizard.yaml`. Read it and follow it.

- Ask one step per message. Start with "Step N of 7: <title>" (use the title from `wizard.yaml`).
- Offer the options as choices if you have a question UI, otherwise as a numbered list. Always allow free text, mark the default, and accept "skip" (use the default) and "back".
- After each answer, write it into `answers.yaml` (see `answers.example.yaml` for the shape) and run `bin/sw check answers.yaml`. It returns what is missing, what is thin, and what to ask next. Ask exactly that, no more. For a thin answer, ask the follow-up it gives. If the person keeps the answer, add the field name (the check prints it as `to_keep_the_answer`) to the `_acknowledged` list in the file.
- Step 1: after you have the link, run `bin/sw scan <url> --into answers.yaml` (it saves the whole result under `link.scan` and prints a short summary), and tell the person running the skill in a sentence or two what it found. If it reports a sign-in or a human check, run `bin/sw login --adapter <file>` yourself in the background (it opens a browser window on their screen and waits until they close it), and tell them exactly what to do in that window: sign in or pass the check, then close it. Never ask them to type commands; the only thing they do by hand is the sign-in or check itself. Never try to get past a check yourself, never hide that the browser is automated.
- Step 4 (what the persona knows): offer candidate terms from `scan.termCandidates`, a few at a time, and ask which this persona would not recognise. Use the exact text as it appears on screen.
- Step 3: if `bin/sw personas` lists saved personas, offer them. A saved persona built from research carries evidence and `unknown_hints` (words real users like this often misread); at step 4 offer those first, then the scan's candidates, and say they come from the research.
- Do not coach the answers toward what you think the app does. The author describes the persona; you do not.
- Always call the simulated thing a synthetic persona (or persona) when you talk to the person running the skill. Never "the user", "the person" or "people" for it.
- Last step: show a short summary of the persona and the test, say how many runs that means and roughly how long it takes (about 1 to 2 minutes per run), and ask for the go-ahead.

## Running

1. `bin/sw build answers.yaml` writes the test files and prints the test folder.
2. `bin/sw batch --test <test folder>/test.yaml` (for several personas, build one test folder per persona with the same link, task and sizes, and pass every one: `bin/sw batch --test A/test.yaml --test B/test.yaml`; it writes to a `runs/<timestamp>` folder inside the test folder unless you pass `--out`). It runs the walkthroughs, then the size check. The model commands used are the author's own `claude` or `codex` (`--provider` in test.yaml); no API key.
3. Run the batch in the background and read its output as it goes. A run that meets a human check (captcha, "confirm you are human") opens a visible browser window by itself and prints a line starting `HUMAN CHECK`. When you see it, tell the person running the skill to pass the check in that window; the run waits up to 5 minutes and then continues. Never pass or work around a check yourself and never ask them to type a command.

## Reporting

There is always ONE consolidated report for the whole review, whatever the number of synthetic personas: issues merged across personas, runs and sizes, with a "how the synthetic personas fared" table. Never hand over one report per persona. If separate batches were already run, `bin/sw combine <run folder> <run folder>... --out DIR` merges them into one report.

Show progress as personas and sizes ("persona 2 of 4, size 3 of 5"), never as time. `bin/sw batch` prints lines in that form; relay them.


`bin/sw batch` builds `<run folder>/report.html` at the end (a single file you can send or open): what this can't tell you, screens by size, issues in priority order (hypotheses, not findings), and an appendix. `bin/sw report <run folder>` rebuilds it (for example after `--provider` changes). Tell the person running the skill where it is and summarise the top three issues in your own words, as hypotheses from a synthetic persona, with the check-with-real-users question for each. Do not rewrite the report or add severity. If a run ended in `error` or a page would not load, it is listed under "Problems with the tool itself" in the appendix. `report-outline.md` explains the order and the rules.

## Short paths (no wizard)

- `bin/sw sizes <url>`: the page at phone, tablet, laptop and monitor sizes with layout flags. No model needed, takes seconds. `--sizes a,b` and `--zoom 1,2` change it.
- `bin/sw copy <url>`: a model reads the wording and lists jargon, vague buttons and dead-end errors.

Both build a `report.html` and print its path.

## Before you hand over a report

Open `report.html` (or its screenshots) and look at them yourself: the "Screens by size" grid and the screenshot under each issue. A screenshot must show the real app (not a loading screen, a blank page or a sign-in wall) and must show what its issue describes. Say in your reply that you looked, and list anything you could not check. If something is wrong, say so plainly and rebuild with `bin/sw report <run folder>` or re-run; never hand over a report you have not looked at. The tool lints for blank screenshots and lists them under "Problems with the tool itself", so read that list too.

## Rules

- Never present output as what users said or did. Never as rates, scores, pass or fail, or "% of users"; counts are counts of runs or synthetic personas.
- Always call the simulated thing a synthetic persona, when talking to the person running the skill and in the report. Say "the synthetic persona did not find X", never "users could not find X".
- Output is hypotheses; real users must confirm every one before anyone acts on it.
- Read-only: the persona never signs in, buys, sends or deletes. Blocked click names are set in the adapter file.
- Someone who asks you to bypass a bot check or hide the automation: decline, and explain that the tool is honest about being automated.
- Keep real participant and customer names out of personas and reports.
