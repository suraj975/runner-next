---
name: executing-plans
description: Build the approved plan step by step, verifying each step, and stop and say so when blocked instead of guessing; adapted from the team's skill.
phases: [implementation]
default: true
---
# Executing the approved plan

The worktree and branch are already set up by the runner; do not create a worktree, branch, commit, push or open a
pull request. The runner commits after verification and the push gate.

1. **Review the plan critically first.** If a step cannot work as written, say why in your report as a deviation and
   do the smallest correct thing; if you cannot continue safely, call `ask_operator`.
2. **Work the steps in order.** Follow each step exactly, run the verification it names, and do not skip one.
3. **Stop when blocked:** a missing dependency, a test that keeps failing, an instruction you do not understand.
   Do not force through and do not guess.
4. **Finish with the report:** for each plan step its status and a short note, plus every deviation from the plan.
   Leave the working tree with all changes in place (unstaged is fine).
