# How Runner Next is built, and where to change what

This is for someone fixing or extending Runner Next. For using it, start with [install.md](install.md).

## The shape

```
 Web UI      MCP clients      Terminal
    \            |               /
     +---- Control plane -------+        one Node process, SQLite
            |  commands in, events out
          Runner                         one per machine that builds the projects
            |-- preflight
            |-- agent sessions  (Claude Code or Codex, in a sandbox, in a git worktree)
            |-- verify, commit, push
```

- **The control plane decides.** It keeps every job as an append-only list of events and computes where a job
  stands from them. It never runs an agent or a build.
- **The runner reports.** It does the work on your machine and tells the control plane what happened. It decides
  nothing about a job's lifecycle.
- **Clients are thin.** The web UI, the MCP server and the terminal send commands and read state; none of them
  changes anything directly.

## Three rules that keep it working

1. **A job's status comes from one function.** `reduce(state, event)` in `packages/core/src/reducer.ts` is the only
   code that sets it. To change what happens after an event, change the reducer and its tests; the stored state is
   rebuilt from the events when the reducer's version changes.
2. **Every change goes through `dispatch`.** An operator command or a runner report is checked in
   `packages/core/src/decide.ts`, turned into events, and stored in one transaction. A command that does not fit
   the job's state is refused with a named code ([errors.md](errors.md)).
3. **`packages/core` has no I/O.** No files, network, clock or randomness, so the decisions are plain functions
   that are easy to test.

## Where to change what

| To change | Look in | Test with |
|---|---|---|
| The phases of a template, attempts, what a failure does | `packages/core/src/templates.ts`, and its row in [phases.md](phases.md) | `packages/core/test/templates.test.ts`, `guide-phases.test.ts` |
| What happens after an event | `packages/core/src/reducer.ts` | `packages/core/test/reducer.test.ts` |
| Which commands are allowed when | `packages/core/src/decide.ts`, `actions.ts` | `packages/core/test/decide-*.test.ts` |
| What a phase's agent is told | `packages/runner/src/prompts.ts` | `packages/runner/test/phase-tools.test.ts` |
| How a phase ends (its submit tool and schema) | `packages/runner/src/phase-tools.ts`, `packages/core/src/plan.ts` | `packages/runner/test/phase-tools.test.ts` |
| What an agent may run or write | `packages/runner/src/policy.ts`, `packages/providers/src/claude.ts` and `codex.ts` | `packages/runner/test/policy.test.ts` |
| Skills: loading, choosing, checking | `packages/core/src/skills.ts`, `skill-guard.ts`, `packages/runner/src/job-skills.ts` | `packages/core/test/skill-guard.test.ts` |
| An HTTP route | `packages/control-plane/src/http.ts` and the module it registers | `packages/control-plane/test/` |
| A runner step (preflight, verify, push, previews) | `packages/runner/src/loop.ts` and the module it calls | `packages/runner/test/e2e.test.ts` |
| The web UI | `apps/web/src` | the `*.test.tsx` beside each file |

## Tests

```bash
npm test
```

```bash
npm run typecheck
```

Tests never call a real model: `FakeAdapter` in `packages/providers` plays a scripted agent, and the end-to-end
tests in `packages/runner/test/e2e.test.ts` run a real control plane and runner against a throwaway git repository
with it. Write the failing test first.
