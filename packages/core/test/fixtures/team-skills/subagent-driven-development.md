---
name: subagent-driven-development
description: For a plan of independent steps, give each step to a fresh helper with exact context, then check its work against the step before moving on; only when the job's Subagents switch is on; adapted from the team's skill.
phases: [implementation]
default: false
---
# Subagent-driven development

Use this only when the job allows subagents (the `Agent` tool is available). Helpers run under the same sandbox and
tool rules as you. Neither you nor a helper commits, pushes or creates branches: the runner commits after the gates.

## Per plan step

1. **Brief a fresh helper** with exactly what it needs: the step, the files, the criteria it serves, the commands to
   run, the conventions that apply. Not the whole conversation.
2. **Answer its questions** before it builds, if it has any.
3. **It implements test first** (red, green, refactor) and reports what it changed and the test results.
4. **Check its work against the step:** did it build exactly the step, nothing missing and nothing extra? If not,
   send it back with the gaps.
5. **Then check quality:** names, duplication, tests that prove behaviour. Send it back for real problems only.
6. Move to the next step only when both checks pass.

Run independent steps in parallel only when they touch different files. Steps that touch the same files run one
after another.

Your report covers every plan step with its status and note, and every deviation.
