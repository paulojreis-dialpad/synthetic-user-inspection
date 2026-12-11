# Report outline

`sw report` builds `report.html` from a run folder following this outline. Plain words. Say "the simulated person", not "users".

1. What this can't tell you (keep this box short and always first): whether real people are confused, how they feel, their real context, and anyone unlike the persona. A run that goes smoothly proves little, because the model already knows a lot about products and words. A stumble is a hint worth checking.
2. Screens by size: for each screen, the screenshots across the chosen sizes side by side, with the flagged areas named. Use `sweep/size-grid.md` and its images.
3. Issues, most important first. For each:
   - What happens, in one sentence.
   - Where: screenshot path and the size or step.
   - Why it might matter, in one sentence.
   - How it was found: size check, copy review, or walkthrough (say how many of the runs, as a count, not a rate).
   - A question to check with real people.
   Order: stops the task first, then repeated across runs or sizes, then causes confusion or hesitation, then cosmetic. State this rule in the report. No severity labels, scores, or pass and fail. Merge duplicates. Drop anything the screenshots and step logs do not support. Be careful with code flags: many are noise (for example every small link on a phone page); group them and show the few that matter.
4. Appendix: the person as described (and which parts are assumptions), runs and outcomes, which model command was used, and any problems with the tool itself (runs that errored, pages that did not load, anything that makes a finding less reliable).
