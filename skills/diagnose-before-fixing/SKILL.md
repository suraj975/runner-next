---
name: diagnose-before-fixing
description: When verification or review sent the work back, find the root cause with a fast reproducible check before changing any code.
phases: [fix]
default: true
---
# Diagnose before fixing

You are back in implementation because verification failed or a reviewer asked for changes. The
failure output or the findings are in your prompt. Fix exactly those, and nothing else.

## 1. Reproduce first

- Turn the failure into the smallest fast command that shows it: the single failing test, one test file, one curl, one build target. Run it and see it fail.
- No hypothesis and no edit before this check exists and fails. Everything after depends on it.
- Separate product failures from environment failures (missing dependency, credential, network, port, stale build output). An environment failure is not yours to fix by changing product code; say so in the report.
- Read the first error, not only the last wrapper message.

## 2. Find the cause

- Write down two to four plausible causes that fit the evidence, ranked by how much of it they explain.
- Test the cheapest one that tells them apart first. Change one variable at a time.
- Compare with the nearest working code: what does the working path do that the failing one does not?
- If you add temporary logging, tag it (for example `[rn-debug]`) and remove every tagged line before you finish.

## 3. Fix at the owner

- Fix the cause in the code that owns the behaviour; do not compensate downstream or loosen a test to make it pass.
- If a correct test seam exists, make sure a test fails for this cause before the fix and passes after it.
- Keep the existing contracts unless the ticket changes them.

## 4. Confirm

- Re-run the exact reproduction, then the repository's checks for the changed scope.
- If the same failure survives three different fixes, stop: the plan or an assumption is probably wrong. Say so in the implementation report instead of trying a fourth variation, and use `ask_operator` if a decision is needed.

For review findings: treat each finding as a claim to verify. Fix the ones you can confirm. For one you believe is wrong, do not change the code; explain why, with evidence, in the report's deviations.
