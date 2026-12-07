---
name: story-review
description: Check every acceptance criterion against the code, classify how much each one matters (Critical, Major, Edge, Minor), and never pass a stated requirement that was not built; adapted from the team's skill.
phases: [review]
default: true
---
# Story review: every criterion, by severity

The runner gives you the plan's criteria, the ticket and the diff. The browser part of the team's review is the
runner's separate UI check; this review is the code part. Fill `acceptance` with one entry per criterion, in plan
order, criterion text copied exactly.

## Severity of each criterion

Start each criterion's `note` with its severity and a dash, for example `Critical - formSearchDisabled checks both
dates`.

- **Critical:** the story-defining behaviour: the headline capability, the primary action, the main happy path. A
  permission gate on a Critical action is Critical.
- **Major:** significant behaviour that would need a follow-up ticket if wrong: secondary flows, non-trivial state
  changes, permission gates on primary actions, i18n of labels on the primary flow, activity-log payloads on a
  primary action.
- **Edge:** negative paths and states: validation errors, error / empty / loading states, boundaries, races. Every
  "handles errors" criterion is split into its error paths, each Edge.
- **Minor:** polish and low risk: copy, tooltip wording, secondary visuals, design nits.

## Verdict per criterion

- A requirement stated anywhere in the ticket (description, criterion, business rule, data dictionary cell, test
  step) that the code does not have is `not_met`, at every severity. A Minor requirement that was not built is a
  Minor `not_met`, not a remark.
- `met` only with evidence in the code: name the file and the function or line.
- `partly` when some of it is built: say what is missing.
- `not_checked` only for what code cannot show (pure visuals, runtime-only behaviour). Say what would show it: these
  are what the browser check should exercise.

A `not_met` Critical or Major criterion means `request_changes`.
