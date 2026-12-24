# Skills

A skill is a working rule set given to the agent in the phases it applies to: how to plan from a ticket, test
first, diagnose before fixing, review against the plan. Each is one `SKILL.md`:

```markdown
---
name: my-skill
description: One line on when it applies.
phases: [implementation, fix]
default: false
---
# My skill

The rules the agent should follow.
```

`phases` takes `analysis`, `implementation`, `fix`, `review`, `discussion`. With `default: true` it applies to
every job whose template includes it; otherwise a job opts in.

## Bundled skills

| Skill | Phases | Default |
|---|---|---|
| `plan-from-ticket` | analysis | yes |
| `use-existing-components` | analysis, implementation, fix, review | yes |
| `tdd-vertical-slices` | implementation, fix | yes |
| `diagnose-before-fixing` | fix | yes |
| `verify-before-reporting` | implementation, fix | yes |
| `review-against-plan` | review | yes |
| `frontend-quality` | implementation, fix, review | opt-in |

## Where skills come from

In order, a later one replacing an earlier one of the same name:

1. **Bundled**: `skills/` in this repository.
2. **Runner**: the folder named by the runner's `skillsDir`.
3. **Library**: saved in the control plane from the **Skills** page, `PUT /skills/:name` or MCP `skill_save`.
   Every runner reads the library before each phase, so no restart is needed. Every save keeps a revision.
4. **The repository's own**: `repoSkills` in the profile uses `.claude/skills/<name>/SKILL.md` from the
   repository, read at the job's base commit.

## Templates

A template is a named set of skills. A repository names one (`skillTemplate`, default `starter`); a job can pick
another. Skills outside the template do not apply unless a job names them. Create templates in Settings, under Skills and lessons, or
with MCP `skill_template_save`. A project in Settings shows a tick per skill of the repository's template, which saves
`skillSwitches` for that repository.

Per job, `skills` adds opt-in skills by name and removes defaults with `-name`.

## Writing a skill that works in a runner phase

A phase is not a chat. The runner commits and pushes after the checks; the person decides at the approvals; the
plan and reports are submitted through the phase's tools. A skill that tells the agent to commit, create
branches, wait for the person's answer, write the plan to a file, fetch the ticket with another tool or load
other skills makes a phase fail or be refused. MCP `skill_guide` returns the full guide, and `skill_save`
refuses a skill with such instructions (`skill_conflicts`), listing each and its fix, unless a person asks to
keep it as written.
