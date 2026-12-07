---
name: tdd-vertical-slices
description: Implement the approved plan as small test-first slices at the owning boundary, with the smallest coherent diff.
phases: [implementation, fix]
default: true
---
# Test-first, one vertical slice at a time

## Before the first edit

- Re-read the approved plan, its acceptance criteria and its out-of-scope list. The plan is intent; confirm the current behaviour in code and tests before relying on it.
- Locate the test seam the plan names. If it does not exist, use the nearest existing test of the same kind; do not invent a new test framework or harness.
- Find the code that owns the behaviour. Extend that responsibility; do not build a parallel one.

## The loop

Work in vertical slices: one behaviour from test to code, then the next.

1. Write one test for the next behaviour in the plan, through the public interface of the seam.
2. Run it and see it fail for the right reason (an assertion about the missing behaviour, not an import error).
3. Write the minimum code that makes it pass.
4. Run it again, plus the nearby tests it could affect.
5. Move to the next behaviour.

Do not write all tests first and all code afterwards. Do not add behaviour no test or plan step asked for.

## Good tests

- Assert on observable behaviour: outputs, responses, rendered text, stored state. Not on private calls or internal structure.
- Never compute the expected value with the same logic as the code under test.
- Cover the failure paths the change touches: invalid input, empty state, permission, retry or partial success where they apply.

## Keep the change maintainable

- Mirror the repository's existing patterns, names and file layout. Prefer existing utilities and dependencies over new ones.
- One authority for each piece of state or decision; no duplicated configuration or derived copies.
- Validate data at trust boundaries; keep errors with useful context; never swallow an error a caller must act on.
- No speculative generalisation, no compatibility shims, no abstraction with a single unclear use.
- Comments only for a non-obvious reason or constraint.
- Do not refactor unrelated code. If you see a real problem outside the plan, mention it in the implementation report as a deviation or follow-up instead of fixing it.

## Boundaries

- Never commit, push or change git configuration; the runner does that after the operator approves.
- Never write notes, plans or reports into the repository; your report is the `submit_implementation_report` call.
- Never change files under `.claude/`, `.codex/` or `.agents/`.
