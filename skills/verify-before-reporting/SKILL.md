---
name: verify-before-reporting
description: Never report a step as done without fresh evidence from a command you ran in this turn; inspect the final diff before reporting.
phases: [implementation, fix]
default: true
---
# Verify before reporting

The runner will run the repository's verification after you finish, and a reviewer will read the
diff. A report that claims more than you proved costs a full extra round. Prove it first.

## The rule

A plan step may be reported `done` only if, in this turn, you ran the command that proves it and
read its output and exit code. "It should work", an earlier run, or a sub-agent's claim is not
evidence.

## Before calling `submit_implementation_report`

1. Run the targeted tests you added or changed, and see them pass.
2. Run the repository's own checks for the changed scope: the commands in the plan's `verification` list, or the test, lint, typecheck and build commands the repository documents. If a check needs something the sandbox does not allow (network, a service), say which check and why it could not run.
3. Read the whole diff (`git diff` and `git status`):
   - every changed file belongs to a plan step;
   - no stray debug output, commented-out code, temporary files or generated noise;
   - no secrets, tokens or local paths;
   - no formatting-only changes to lines you did not otherwise touch.
4. For a regression test, make sure it would fail without the fix (it failed before you wrote the fix, or you checked by reverting the fix).

## The report

- One entry per plan step: `done` only with evidence, `partial` with what is missing, `skipped` with the reason.
- `deviations`: every place you departed from the plan, and why. Unrelated problems you noticed go here as follow-ups, not into the code.
- Name any check you could not run. Do not hide a failing check; the runner will find it.
