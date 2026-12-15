# synthetic-user-inspection

Walk through a web app as a synthetic persona (a language model role-playing a description), check screens at real window sizes, read the copy for jargon. Output is hypotheses, not research; real users must confirm every one.

If asked to inspect a flow, check wording or labels, or see how a page looks on a laptop or phone: read `SKILL.md` in this folder and follow it. The tool is `bin/sw` (run `bin/sw` for its commands). Questions to ask the person running the skill are in `wizard.yaml`, one step per message.
