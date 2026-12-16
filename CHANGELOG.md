# Changelog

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
