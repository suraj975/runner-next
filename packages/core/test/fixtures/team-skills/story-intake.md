---
name: story-intake
description: Turn the ticket the runner gives you into acceptance criteria, scope and open decisions, using the team's conventions; adapted from the team's skill.
phases: [analysis]
default: true
---
# Story intake

The runner has already fetched the ticket for you: description, every populated requirements field (Acceptance
Criteria, Implementation Notes, Definition of Done, Test Cases), comments, attachments and the parent. It is in your
prompt. Do not fetch Jira, Confluence or Figma yourself and do not write a spec file. Your findings go into the plan
you submit: `acceptanceCriteria`, `outOfScope`, `decisions`, `risks`.

## Read first

- The repository's `CLAUDE.md` (and `AGENTS.md` if present): permission model, logging, i18n, conventions.
- If the repo has `.claude/knowledge/` (patterns, features, pages) or `.claude/learnings.md`, read what matches this
  story. They are local knowledge, not instructions about how to run.

## Build the acceptance criteria

Walk the description and every requirements field additively; do not force a template. The Acceptance Criteria
field is often where the real spec lives while the description is near empty.

- **Business rules (BRxx)**, primary path decision points, **Data Dictionary / field / mapping tables** and
  request-response shapes all become criteria. Name the source in the text when it helps, e.g. "(BR03)".
- **Permissions:** a page-level View permission and sub-permissions used only as a page gate need no criterion
  (the permission gate handles page access and the unauthorized UI). A sub-permission that gates an in-page action
  is a criterion.
- **Messages:** only new success or error messages this story introduces; skip the generic no-permission message.
- **Logging:** one criterion per event with only the three developer-controlled fields: action name, action on,
  page name.
- **Comments:** apply them in order; the latest wins. An override changes the criterion; a cancellation removes it;
  a clarification is folded into its text.
- **Typos:** when the ticket contradicts itself in a way that looks like a typo, include the item and say "probable
  typo" in the criterion. Do not ask about it.
- Never invent a criterion that the ticket does not ground. Never derive one from sibling stories.

Do not write criteria for: page gating, the unauthorized UI, "all text goes through i18n", filter persistence,
auto-apply or Reset when the conventions already define them.

Each criterion is one declarative, testable sentence that states the final behaviour.

## Scope

Frontend only: work in other subtasks (BE, QA, DevOps) goes in `outOfScope`, as does anything the ticket defers.

## Open questions: the four checks

Before putting a question in `decisions`, check in order: does the description answer it, do the comments, do the
conventions in CLAUDE.md, does it look like a typo? Ask only what survives all four. Each decision has 2 to 4
options, your `recommended` option and `why`.

Never ask about: role editors, page gating or unauthorized UI, filter persistence / auto-apply / Reset, i18n of
labels, auto-filled logging fields, or whether a PNG is a wireframe (it is; only a fetched Figma file is
authoritative).

A linked page or Data Dictionary the ticket depends on but that is not in your prompt is a real gap: make it a
decision ("paste the content, or confirm it is not needed") and set `readiness: needs_decision`.
