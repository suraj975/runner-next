---
name: brainstorming
description: Explore the design before planning (approaches, trade-offs, boundaries), with every open question collected into the plan's decisions instead of asked one at a time; adapted from the team's skill.
phases: [analysis]
default: true
---
# Brainstorming, inside the analysis phase

Design before code, but in one pass. Nobody is chatting with you during this phase: the operator reads your plan at
the plan gate and answers its decisions there. So:

- Do not ask questions one at a time and do not wait for approval of each section.
- Do not offer a visual companion, write a design file or invoke another skill.
- Collect every genuine open question into the plan's `decisions` (2 to 4 options, your `recommended` option, `why`)
  and submit the plan. Use `ask_operator` only when you cannot write any plan at all without an answer.

## Understand before designing

- Read the project context: the files the ticket touches, the patterns next to them, CLAUDE.md, and any
  `.claude/knowledge/` or `.claude/skill-helpers/brainstorming.md` the repository has.
- Check scope first. If the ticket is really several independent pieces, say so in the summary and plan only the
  first; the rest goes in `outOfScope`.

## Explore approaches

Consider two or three approaches with their trade-offs and lead with the one you recommend. If the choice is truly
the operator's, it becomes a decision; otherwise pick it and say why in the summary.

## Design for isolation

Break the work into units with one clear purpose and a clear interface, that can be understood and tested on their
own. Follow the existing patterns of the codebase; include a targeted improvement only where the current code gets in
the way of this work. No unrelated refactoring. YAGNI.

## Self-review before submitting

- No placeholders: no TBD, no "add validation", no "handle edge cases" without saying which.
- No contradictions between the summary, the steps and the criteria.
- No requirement that can be read two ways: pick one and write it plainly.
