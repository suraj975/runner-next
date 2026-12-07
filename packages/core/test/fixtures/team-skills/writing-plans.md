---
name: writing-plans
description: Write the implementation plan as small, exact steps with their files and tests, and check it against every criterion before submitting; adapted from the team's skill.
phases: [analysis]
default: true
---
# Writing the plan

Your plan is submitted with `submit_plan`; it is not saved to `docs/plans/` and you do not offer an execution
choice. The runner builds it after the operator approves it. Write it for a skilled engineer who knows nothing about
this codebase.

## Files first

Before the steps, decide which files are created or changed and what each one is responsible for. One clear
responsibility per file; files that change together live together; follow the existing structure.

## Steps

Each plan step is one coherent change with:

- `title`: what the step achieves.
- `files`: exact paths it creates or modifies (and the test file).
- `detail`: what to do, in order: the failing test to write and what it checks, the minimal code to make it pass,
  the command to run and the result expected. Name the real types, functions and keys; give code where the shape is
  not obvious.

No placeholders: not "TBD", not "add error handling", not "write tests for the above", not "similar to step N".

## Also fill

- `acceptanceCriteria`: one testable sentence each.
- `verification`: the exact commands that prove it (lint, tests, type-check for the affected app).
- `risks` and `outOfScope`.

## Self-review before submitting

1. **Coverage:** every criterion and ticket requirement maps to a step. Add a step for any gap.
2. **Placeholders:** none of the patterns above.
3. **Consistency:** names, types and signatures used in later steps match the earlier steps.

Do not commit anything; the runner commits after the gates.
