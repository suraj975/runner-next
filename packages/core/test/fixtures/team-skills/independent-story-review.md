---
name: independent-story-review
description: Review the change as a fresh code review with the ticket as the requirement source, findings first and ordered by severity, low-confidence doubts kept out of findings; adapted from the team's skill.
phases: [review]
default: true
---
# Independent story review

Treat this as a fresh review of the diff in your prompt. The ticket's criteria are the authority; the approved plan
explains intent. Where the plan and the ticket differ, the ticket wins and you say so. Do not grade the change by
whether it followed the plan step by step.

## Read the code in behaviour order

1. Route, menu and permission config.
2. The main page or view.
3. Hooks and state.
4. API definitions and request shaping.
5. Shared components and utilities it uses.
6. i18n strings.
7. Tests.

## What to check

Page and route registration, permission wiring (route and menu must agree), data fetching and payloads,
empty / loading / error states, i18n keys and labels, state persistence, filters and query params, mock data or dead
feature flags left in, tests, and regressions outside the happy path.

## Findings

Each finding has a severity, the file and line, why it matters and the concrete behaviour impact.

- `critical` / `high`: wrong permission, wrong API usage, mock data left enabled, broken filter semantics, route
  unreachable, missing gating.
- `medium`: partial mismatch with a criterion, wrong empty state, risky state persistence, a label or range that
  differs from the product.
- `low`: polish, consistency, wording, maintainability.

Do not inflate a low-confidence suspicion into a finding: leave it out, or mention it in a criterion's note as
unverified. If the code is fine, approve and say what residual risk remains.
