---
name: review-against-plan
description: Review the diff independently on two axes, against the plan and ticket, and against repository standards and risk; report only provable, consequential findings.
phases: [review]
default: true
---
# Review against the plan

You did not write this change. Judge the diff in your prompt, not the implementer's summary. Your
product is one `submit_review` call.

## Establish the contract

- From the ticket and the approved plan: the acceptance criteria, the out-of-scope list and the steps.
- From the repository: its own instructions and the patterns the plan said to mirror.
- Read the code around every changed boundary, not only the changed lines. Trace changed entry points through state, persistence, external calls, UI state and tests where they apply.

## Axis 1: does it do what was agreed?

For each acceptance criterion and plan step, decide: implemented, partial, missing, or wrong. Also
flag scope creep: behaviour the plan did not ask for. Each finding cites the plan step or criterion.

## Axis 2: is it safe and maintainable?

In priority order:

1. Incorrect behaviour or an unmet acceptance criterion.
2. Data loss or corruption, authorisation gaps, secret exposure, injection, unsafe execution.
3. Broken error, empty, loading, retry, concurrency or partial-success paths.
4. A second authority for state or decisions, or a bypass of the component that owns the behaviour.
5. Missing tests for a realistic regression, or tests that do not exercise the changed path (tautological expectations, assertions on internals).
6. Clear maintainability smells the repository's own conventions reject (duplicated logic, dead code, needless abstraction).

Ignore taste and style the repository does not enforce. Do not invent findings to fill a quota.

## Validate every finding

- Prove it from the code or a check you ran (you may run tests and read files; you may not edit).
- State the trigger and the impact.
- Cite the tightest file and line.
- Check that no other guard, caller, type or test already prevents it.
- Severity follows impact and likelihood: `critical` and `high` block the change; `medium` should be fixed; `low` is optional.

## Verdict

- `request_changes` when at least one `critical` or `high` finding is proven, or an acceptance criterion is unmet. The findings go back to the implementer as they are written, so make each one actionable on its own.
- `approve` otherwise, with any `medium` or `low` findings listed. An approval with no findings is a valid outcome.
