# Changelog

## Unreleased

Dependencies install into `$SUI_HOME/deps` instead of the skill folder, so `npx skills list` shows the skill unmodified and updates keep them. Fixed paths with spaces (`batch`, `sizes`, `copy`).

## 0.1.1

Skill moved to `skills/synthetic-user-inspection/` so `npx skills add` and the Claude Code plugin work. First-run fixes: safe `install-skill`, `--help` everywhere, `SUI_HOME` created, `scan --into`, default run folder, Codex sandbox check, batch progress, tool-side stops kept out of the issue list.

## 0.1.0

First version. Setup and doctor, wizard (scan, check, build), walkthroughs with the claude and codex commands, size check, wording review, HTML report, pop-up clearing, human-check hand-over to a visible window.
