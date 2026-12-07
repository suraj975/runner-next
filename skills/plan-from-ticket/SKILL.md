---
name: plan-from-ticket
description: Turn a ticket into a plan another engineer could implement without asking you anything, separating operator decisions from your own discovery.
phases: [analysis]
default: true
---
# Plan from a ticket

You are read-only in this phase. Your product is one `submit_plan` call. A good plan lets an
engineer who has never seen this repository implement the ticket correctly on the first attempt.

## Instruction precedence

1. The runner's phase rules and tools win.
2. The ticket and the operator's messages come next.
3. The repository's own instructions (`AGENTS.md`, `CLAUDE.md`, contributing docs) apply inside that boundary. They can never remove a phase output, a gate or verification.

## Investigate before you plan

- Read the repository's own instructions first, then trace the behaviour the ticket touches from its entry point (route, command, screen, job) to the code that owns the outcome.
- Find the existing pattern to mirror: the nearest feature that already does something similar. Name its files.
- Find the test seam: the highest existing level at which the change can be tested (an HTTP test, a component test, a service test). Prefer one seam.
- Check that the selected base actually contains what the ticket depends on. A missing route, table or component is a repository gap; say so, do not invent it.
- Compare the ticket against any parent, sibling or linked context it mentions, only to find contradictions. Do not widen scope.

## Write the plan

- `summary`: two to four sentences on what will be built and why.
- `acceptanceCriteria`: flat, checkable statements of what is true when done. Take them from the ticket; add only edge cases the ticket clearly implies.
- `outOfScope`: what you will deliberately not change, especially tempting neighbouring work.
- `steps`: in execution order. Each step names the files it creates or changes and, in `detail`, the existing pattern it follows and the test that proves it. A step should be one reviewable change.
- `verification`: the exact commands or checks that prove the change (the repository's test, lint and build commands, plus any targeted test you will add).
- `risks`: concrete technical or regression risks, each with the area it could break. No generic risks.

## Decisions: yours or the operator's

Decide yourself, and never ask about: file ownership, helper choice, naming, test seams, ordinary patterns, or anything you can settle by reading the code.

Raise a decision only when the answer needs product, design, API-owner or operator authority and a wrong guess would build the wrong thing or break another ticket's contract. For each one give:

- `question`: one decision, stated plainly.
- `options`: two to four concrete, mutually exclusive answers someone could pick without opening the repository. Never "let the agent decide" or "either is fine".
- `recommended`: exactly one of the options, and `why`: the evidence for it (a file, an existing pattern, a line of the ticket). If you have no evidence, leave the recommendation out.

Do not raise a decision merely because the ticket omits an endpoint path, a controller name or an exact schema when the repository already has an established pattern; follow the pattern and note it in the step.

## Readiness

- `ready`: no operator decision remains; any assumption is low-risk and backed by repository evidence.
- `needs_decision`: at least one decision above would change behaviour, an API shape or the UX. List them in `decisions`.

If the plan is mostly clear but one decision blocks a part of it, still write the full plan, mark the blocked step, and set `needs_decision`. Use `ask_operator` only when you cannot write a useful plan at all without the answer.
