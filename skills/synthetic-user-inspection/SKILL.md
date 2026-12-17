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

## Fast path (default)

Use this when the first message already gives a site and a goal. Do not start at step 1.

1. Take the link and the goal. Rewrite the goal in the persona's own words (the goal, not button labels). If the goal names an expected page or phrase, propose a success check in one line ("Treat the run as met if the page contains <phrase>") and record it as `flow.done_when` and `flow.done_value`. Without one, the report has a model judge the end page and labels that a judgement.
2. Run `bin/sw scan <url> --into answers.yaml`. If it reports a human check or sign-in, see "Browser windows" before anything opens.
3. Pick a persona: offer a saved one from `bin/sw personas` if one fits, otherwise draft one from the goal and say it is a draft. A drafted persona must carry at least 3 `known` and 3 `unknown` items (words or ideas), chosen from the scan (`scan.termCandidates`) and the goal, and written under `knows` in the answers file; a persona with none is an empty shell and the model fills the gaps with its own assumptions. If the person asks for several personas, each needs a different role (a different job, experience or situation, not just a different name); two personas with the same role text are one persona repeated.
4. Run `bin/sw check --fill-defaults answers.yaml`. It fills every unanswered field that has a default and lists what is still missing. It also prints `warnings` (see "Persona warnings").
5. Ask for what is missing in ONE message (your multi-question prompt, up to 4 questions: persona confirmation, unknown words, sizes, repeats).
6. Show ONE confirmation block, at most 8 lines: link, task, persona in one sentence, sizes, repeats, number of runs, estimated time, whether a browser window will open. Ask "Go, or change something?"

Use the full wizard below when the person says "walk me through it" or gives no site or goal.

## Persona warnings

`bin/sw check` and `bin/sw build` print `warnings` (a list of strings, empty when there is nothing to say). They warn when an explicit role replaces a saved persona's role, and when a persona has no `known`, no `unknown` and no confused items. With several personas, run `bin/sw check-personas <test.yaml> <test.yaml>...` before the batch: it warns when personas have the same role text ("These N personas have the same role text: they are one persona repeated"). `bin/sw batch` prints the same warnings when it starts and saves them as `persona-warnings.json` in the run folder. Warnings never block. Say each one to the person in one sentence, with the fix (for example "These 3 personas have the same role, so this is one persona run three times; give each a different role or I will report it as one persona"), and carry on if they keep it. "N of M personas" only counts personas with different roles: three personas with one role text are one persona with three runs, and you must not describe them as agreement between personas.

## Estimate and scope

`bin/sw build` prints `runs` and `minutes` (a range). State both before asking for the go-ahead. If the estimate is over 20 minutes, or the plan is over about 20 walkthroughs (personas x sizes x repeats), propose a smaller plan first (for example "1 persona x 2 sizes x 3 repeats = 6 runs, about 10 minutes"), say what the bigger plan would cost, and let the person choose. Repeats default to 3; 5 or more is for checking consistency or confirming a fix.

With more than 3 sizes, the walkthroughs run at 3 of them (the smallest, the middle one, the largest) and the quick size check covers all of them; sizes barely change a content task. `build` prints `walkthrough_sizes` and `size_check_sizes`: tell the person which, and that `--all-sizes-walk` on `build` walks every size.

## Browser windows

Before running any command that can open a visible browser (`bin/sw login`; `bin/sw batch` or `walk` when the adapter has `headless: false`, or when `scan` reported a human check or sign-in), tell the person first, in two sentences: a browser window will open and may open and close while it runs, which can get in the way of their work. Say why (for example "the site shows a human check, so you need to pass it once in a window"), and ask whether to go now or wait. Never claim the check can be bypassed. Runs are headless whenever the site allows it. Once a person has passed a check or signed in, `bin/sw batch` probes the start page once, headless, with a copy of the saved profile; if the site still asks for a human check (some, like Cloudflare, turn headless browsers away even with a cleared check), the batch prints a NOTICE and uses visible windows, one at a time, with the saved profile. The answer is remembered for a day (`--fresh-probe` tests again, `--no-probe` skips it). `bin/sw login` prints `Window open.` once the window is up and waits until the person closes it; if it prints `login did not run: ...` (and exits non-zero) no window opened: say that plainly and what it said, and never tell the person a window is open before you have seen `Window open.` With `browser.localDevAssets` it also prints that local network access is allowed in the window, so the sign-in page and the saved profile match the runs. Read the batch's first lines: if a NOTICE says windows will open, tell the person at once, in the two sentences above, and offer to wait.

## How to talk

- Full wizard: one step or question per message.
- Do not restate what the person just said. Do not list what you are about to do; do it.
- Progress as "persona 2 of 4, size 1 of 2".
- Final summary, at most 6 lines: report path, where the runs ended (one line), top 3 issues one line each with the question to check with real users, and the main limit.
- The report has a "What the synthetic personas did" section built from the run steps (going back, rewording a search, repeats, scrolling back, extra steps; tool failures kept apart), not from what the personas said about themselves.
- When you hand over, mention its top pattern in one line (for example "3 runs went back from the results page"), as a count of runs.
- No apologies or filler. Put long output in the report, not the chat.

## The wizard

The questions live in `wizard.yaml`. Read it and follow it.

- Ask one step per message. Start with "Step N of 7: <title>" (use the title from `wizard.yaml`).
- Offer the options as choices if you have a question UI, otherwise as a numbered list. Always allow free text, mark the default, and accept "skip" (use the default) and "back".
- After each answer, write it into `answers.yaml` (see `answers.example.yaml` for the shape) and run `bin/sw check answers.yaml`. It returns what is missing, what is thin, and what to ask next. Ask exactly that, no more. For a thin answer, ask the follow-up it gives. If the person keeps the answer, add the field name (the check prints it as `to_keep_the_answer`) to the `_acknowledged` list in the file.
- Step 1: after you have the link, run `bin/sw scan <url> --into answers.yaml` (it saves the whole result under `link.scan` and prints a short summary), and tell the person running the skill in a sentence or two what it found. If it reports a sign-in or a human check, give the browser-window notice (see "Browser windows"), then run `bin/sw login --adapter <file>` yourself in the background (it opens a browser window on their screen and waits until they close it), and tell them exactly what to do in that window: sign in or pass the check, then close it. Never ask them to type commands; the only thing they do by hand is the sign-in or check itself. Never try to get past a check yourself, never hide that the browser is automated.
- Step 4 (what the persona knows): offer candidate terms from `scan.termCandidates`, a few at a time, and ask which this persona would not recognise. Use the exact text as it appears on screen.
- Step 3: if `bin/sw personas` lists saved personas, offer them. A saved persona built from research carries evidence and `unknown_hints` (words real users like this often misread); at step 4 offer those first, then the scan's candidates, and say they come from the research.
- Do not coach the answers toward what you think the app does. The author describes the persona; you do not.
- Always call the simulated thing a synthetic persona (or persona) when you talk to the person running the skill. Never "the user", "the person" or "people" for it.
- Last step: show a short summary of the persona and the test, state the runs and minutes from `bin/sw build` (see "Estimate and scope"), and ask for the go-ahead.

## Running

1. `bin/sw build answers.yaml` writes the test files and prints the test folder, `runs` and `minutes`.
2. `bin/sw batch --test <test folder>/test.yaml` (for several personas, build one test folder per persona with the same link, task and sizes, run `bin/sw check-personas A/test.yaml B/test.yaml`, and pass every one: `bin/sw batch --test A/test.yaml --test B/test.yaml`; it writes to a `runs/<timestamp>` folder inside the test folder unless you pass `--out`). It runs the walkthroughs, then the size check; while that runs, a model judges each distinct page the runs ended on against the goal (one call per page; `--no-judge` skips it). The judge is given what each synthetic persona said when it stopped, the whole page text and the final screenshots, and must quote what supports its verdict; a verdict without a quote is "unknown", and a "no" gets a second look before it is kept. `outcome.json` also records whether the persona and the judge agree (`agrees`). The model commands used are the author's own `claude` or `codex` (`--provider` in test.yaml); no API key.
3. Pass `--out <test folder>/runs/<name>` so you know the run folder, and run the batch in the background. Do not wait silently: about every minute, run `bin/sw progress <run folder>` (it prints one line: walkthroughs done, what is running, time left) and tell the person running the skill that line in one short sentence, without being asked. Also read the batch's own output for `HUMAN CHECK` lines. A run that meets a human check (captcha, "confirm you are human") opens a visible browser window by itself and prints a line starting `HUMAN CHECK` (give the notice above first when you can foresee it). When you see it, tell the person running the skill to pass the check in that window; the run waits up to 5 minutes and then continues. Never pass or work around a check yourself and never ask them to type a command.

## Reporting

There is always ONE consolidated report for the whole review, whatever the number of synthetic personas: issues merged across personas, runs and sizes, with a "how the synthetic personas fared" table. Never hand over one report per persona. If separate batches were already run, `bin/sw combine <run folder> <run folder>... --out DIR` merges them into one report.

Progress is printed as counts and time left ("3 of 8 walkthroughs done, running persona 2 of 4, size 1 of 2, about 5 min left"). The person running the skill cannot see a background command's output, so you must relay it: see Running, step 3.


`bin/sw batch` builds `<run folder>/report.html` at the end and opens it in the browser by itself (it does not open when `SUI_NO_OPEN=1` is set, in CI, or with `--no-open` on `sw report`); say it opened only if the command output says "Opened the report in your browser"; otherwise give the path and do not claim it opened. Do not open it a second time.

The report is a single file you can send or open: what this can't tell you, the Outcome section ("Where the runs ended": which pages the runs ended on and whether each appears to meet the goal, by the success check when there is one, otherwise by a model's judgement), issues in priority order (hypotheses, not findings), how the synthetic personas fared, screens by size, and an appendix. `bin/sw report <run folder>` rebuilds it (for example after `--provider` changes) and opens it again. When you hand it over, say where the runs ended first (for example "63 of 70 runs ended on one article, which appears to meet the goal; 6 ended on the search results page"), and that without a success check the "met" labels are a model's judgement. Then summarise the top three issues in your own words, as hypotheses from a synthetic persona, with the check-with-real-users question for each. Do not rewrite the report or add severity. If a run ended in `error` or a page would not load, it is listed under "Problems with the tool itself" in the appendix. `report-outline.md` explains the order and the rules.

## Short paths (no wizard)

- `bin/sw sizes <url>`: the page at phone, tablet, laptop and monitor sizes with layout flags. No model needed, takes seconds. `--sizes a,b` and `--zoom 1,2` change it.
- `bin/sw copy <url>`: a model reads the wording and lists jargon, vague buttons and dead-end errors.

Both build a `report.html` and print its path.

## Before you hand over a report

Open `report.html` (or its screenshots) and look at them yourself: the "Screens by size" grid and the screenshot under each issue. A screenshot must show the real app (not a loading screen, a blank page or a sign-in wall) and must show what its issue describes. Say in your reply that you looked, and list anything you could not check. If something is wrong, say so plainly and rebuild with `bin/sw report <run folder>` or re-run; never hand over a report you have not looked at. The tool lints for blank screenshots and lists them under "Problems with the tool itself", so read that list too.

## Testing a local dev build

When it applies: the app's HTML is served from https but its scripts and styles come from a dev server on this machine (http://localhost:9000/static/...). A desktop Chrome loads them after a one-time local-network permission; a browser this tool starts cannot, so the page renders unstyled ("Is this page missing styles? Make sure your local development webserver is running").

1. `bin/sw scan <url>` now reports this: `blocking` is not empty and the first note starts with `BLOCKING:`, naming the files and saying whether the browser blocked them. **Stop.** Do not sign in or start a batch; tell the person in two sentences what failed and why it matters.
2. If they say it is a local development build they trust, run `bin/sw scan <url> --local-dev` and set `link.local_dev_assets: yes` in `answers.yaml` (`bin/sw build` then writes `browser.localDevAssets: true` into the adapter; in a hand-written adapter add `browser: { localDevAssets: true }`). For `sw sizes` and `sw walk` pass `--local-dev`.
3. If a blocking finding remains with the permission on, the dev server is probably not running: ask them to start it. `bin/sw batch` re-checks before any walkthrough and stops with BLOCKED (exit 4) unless `--allow-local-asset-failures`; the report then lists it under "Problems with the tool itself".

What is relaxed: Chromium's `local-network-access` permission, granted to this tool's own browser for the adapter's start origin and its named (non-wildcard) allowed hosts, nothing else. No web-security flags, no ignored certificate errors. Off by default. Chromium only: WebKit presets run as Chromium mobile emulation and the run says so. The target must be a build the person trusts, because the page can then request anything on this machine. The report's "What this can't tell you" says that the run allowed local-network access.

## Sign-in walls and what the tool refuses to do

The persona never signs in. This is enforced in code, not by the persona's good behaviour:
- **Hard stop.** Before every persona turn the tool checks where the browser is. A sign-in page (a password field, an identity-provider host such as Okta or Google sign-in, a sign-in address that asks for a username or email, or the app redirecting to one) ends the run as `blocked: sign-in required`, with no model call and nothing typed or clicked. Redirects to hosts that the adapter does not name also stop the run (`blocked: left the allowed hosts`). The terminal says `SIGN-IN REQUIRED: ...`. When you see it, tell the person plainly that the session is not signed in and run `bin/sw login` again.
- **Credentials and emails are never typed.** A password, one-time-code or username field, and any real-looking email address that the author did not write in the persona, task or adapter, are refused in code. Made-up addresses on reserved domains (`alex.morgan@example.invalid`) are fine. What the persona tried to type is not stored.
- **Stored text is masked.** Emails become `[email]` in steps, results, run files and the report.
- **Only the start host by default.** `bin/sw build` writes `allowedHosts: [<start host>]`. The persona may follow links to other sites only when the author asks for it: set `link.allow_other_sites: yes` in `answers.yaml` (the adapter then has `allowedHosts: ['*', host]`); say that it makes the run broader.
- **The model command can see the account email.** With a Claude login the `claude` command adds the account email to every call and no setting hides it (`bin/sw doctor --context` shows what it sees). The code guards above are what stop it reaching a form. Do not put secrets in task or persona text.

After `bin/sw login` the tool re-opens the start page headless with the saved profile and prints `Signed in: yes`, `Signed in: no (...)` (exit 3) or `Signed in: unknown (...)`. Never start a batch after `no`. `bin/sw batch` repeats the check and refuses (exit 5), and it stops at the first run that meets a sign-in wall. If most runs ended at a sign-in page the report says "The session was not signed in", lists no issues and does not open itself: do not summarise it as findings. Session cookies are saved at login (`sui-session.json` beside the profile, readable only by you; `browser.sessionHours` in the adapter sets how long they are kept alive, default 12) because many single sign-on systems use cookies that a closed browser would otherwise drop.

## Rules

- Never present output as what users said or did. Never as rates, scores, pass or fail, or "% of users"; counts are counts of runs or synthetic personas.
- Always call the simulated thing a synthetic persona, when talking to the person running the skill and in the report. Say "the synthetic persona did not find X", never "users could not find X".
- Output is hypotheses; real users must confirm every one before anyone acts on it.
- Read-only: the persona never signs in, buys, sends or deletes. Blocked click names are set in the adapter file.
- Someone who asks you to bypass a bot check or hide the automation: decline, and explain that the tool is honest about being automated.
- Keep real participant and customer names out of personas and reports.
