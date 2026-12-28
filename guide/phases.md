# Phases

A job runs the phases of its template in order. Each phase has one job to do and one way to finish it; what the
agent may do in it is enforced by the runner, not only asked for in the prompt. A test keeps this table in step with
`packages/core/src/templates.ts`, so when you change a phase there, change its row here.

## Templates

- `standard`: analysis → plan → implementation → verification → review → push_gate → push
- `quick`: implementation → verification → push_gate → push
- `standard-ui`: analysis → plan → implementation → verification → ui_check → review → push_gate → push

A job created with a pull request approval ends with `pr_gate` after `push`.

## Each phase

| Phase | Run by | Access | Must end with | Attempts | When it fails |
|---|---|---|---|---|---|
| `analysis` | an agent | read | `submit_plan`: steps, acceptance criteria, risks with optional answers, decisions | 2 | runs again |
| `plan` | you | - | approve the plan, or ask for changes in the chat | - | waits for you |
| `implementation` | an agent | write | `submit_implementation_report`: what was done for each step | 6 | runs again |
| `verification` | the runner | - | the repo's own setup and checks pass on the committed change | 4 | back to implementation |
| `ui_check` | an agent | read | `submit_ui_check`: each criterion seen in the running app | 2 | runs again |
| `review` | an agent | read | `submit_review`: a verdict with findings, in a fresh session | 3 | back to implementation when changes are asked for; runs again when it gave nothing |
| `push_gate` | you | - | approve the push, or send it back to fix | - | waits for you |
| `push` | the runner | - | the approved commit pushed, and on GitHub or Azure DevOps the pull request opened | 2 | waits for you |
| `pr_gate` | you | - | mark the job complete once the pull request is merged | - | waits for you |

"Gave nothing" means the session ended without its tool, could not start, or errored: there is nothing for
implementation to act on, so review runs again. A phase that fails the same way twice in a row, or uses up its
attempts, waits for you instead.

A phase the agent account's usage limit stopped (`usage_limit`) is not run again: the job waits for you at once, and
the job page shows the agent's own line, which names the limit and when it resets. Press Retry after that. This
holds for Claude; a Codex limit still counts as an error.

A check that could not start at all (`check_not_started`: exit 127, a program or the shell itself is missing on the
runner) does not go back to implementation either, since no change to the code can fix the machine. The job waits for
you with the line that says what is missing; install it, then press Retry, which runs verification again.

## What holds in every phase, whatever the prompt or a skill says

- **Only the runner commits and pushes.** `git commit`, `push`, `remote` and `config` are refused in agent
  sessions; the runner commits after verification passes and pushes the commit you approved.
- **Read phases cannot write.** Analysis, the browser check and review run with read access.
- **A phase ends only through its tool.** An agent that stops without calling it is reminded once, then the phase
  fails with `missing_output`.
- **The worktree and branch are made by the runner.** An agent never creates another.
- **Nobody answers mid-phase.** Open questions go into the plan's decisions; `ask_operator` is for when going on
  would be unsafe.

## Skills and the repository's instructions

Skills are team guidance placed after the phase rules in the system prompt, and the prompt says the phase rules win.
When a skill or the repository's `CLAUDE.md` or `AGENTS.md` asks for something the phase forbids, the agent says
which instruction it set aside in what it submits.

A skill saved to the library is checked for such instructions when it is saved and refused until it is rewritten
or kept as written on purpose (`skill_conflicts`). Skills from the repository and from the runner's own folder, and
the repository's instruction files, are checked when each phase starts; the job page shows each clash under
**Skills used**, with the sentence and what to do instead, and any skill that took the place of one shipped with
Runner Next.

How to write a skill that fits a phase: [skills.md](skills.md).
