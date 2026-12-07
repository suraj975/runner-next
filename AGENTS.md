# Runner Next: guidance for agents working on this codebase

If you were asked to set Runner Next up rather than change it, follow `guide/agent-setup.md` instead.

## Rules that hold everywhere

- Job status is computed only by `reduce` in `packages/core/src/reducer.ts`. No other code assigns it.
- Every mutation goes through `dispatch`. HTTP, MCP and the web UI are thin callers.
- `packages/core` has no I/O, no clock and no randomness.
- The runner reports; the control plane decides.
- Nothing runner-specific is written into a product repository's worktree.
- The agent session never commits or pushes. The runner does, after the checks and the approval.
- Every route is authenticated; the actor comes from the token. The one exception is `POST /auth/code`, where a
  one-time sign-in code is the credential (plan 32).
- Nothing runs before `listen` except opening the database and migrations.
- A new config key needs a reason in the commit message.
- A rejected command returns a named error code. Nothing fails silently.

## Working here

- Node 22.
- `npm test` and `npm run typecheck` at the repo root must pass before every commit.
- Write the failing test first.
- Tests never call a real model provider. Use `FakeAdapter`.
- Web tests are named `*.test.tsx`; others live in `packages/*/test/*.test.ts`.
- No comments that restate the code; comment only a non-obvious reason.
- No error handling for cases that cannot happen; no compatibility shims.
