# Runner Next on native Windows

This standalone pilot starts from Runner Next `125d210`. It supports one local `quick` job using a real Codex model, the Runner Next SQLite control plane, and the Windows MXC backend. Both the model session and the runner's PowerShell verification commands use `codex.exe app-server`. The launcher selects MXC explicitly and uses the named `runner-next` permission profile with command networking disabled.

## Handoff for Claude

The next milestone is a native Windows Claude job under MXC. Start with the model-free test below. Keep the native Claude preflight refusal in place until shell and file operations are restricted for both read and write phases.

### What passed on Windows

- A real Codex `quick` job reached `done` on Windows with Node 22.23.5. It read `REQUEST.txt`, wrote only `RESULT.txt`, and submitted an implementation report. Runner Next checked the uppercase result using PowerShell. The operator approved the verified commit through the local control plane. The fixture used a local Git host.
- An in-memory client called the Claude SDK's runner tool server. Its fixed test tool invoked `WindowsMxcAdapter.run` through Codex app-server. MXC denied a protected-file read, a sibling-file write and a loopback connection, and permitted a receipt inside the worktree. Host controls succeeded first. This test used zero model turns.
- Claude's hook denied edits during a read phase, writes outside the worktree, mixed-case protected directory edits and agent Git pushes. Windows junction tests and runner preflight checks passed.
- The standalone Codex CLI probes also checked read-only and write profiles and outbound TCP. The in-memory Claude fixture checks loopback only. Each result applies to the specific path tested.

### Reproduce without model usage

Use Node 22, Git and an MXC-capable Windows Codex CLI on PATH. Run these commands in the project root.

```powershell
npm ci
npm run typecheck
npm test -- packages/providers/test/claude-options.test.ts packages/runner/test/policy.test.ts packages/runner/test/preflight.test.ts packages/runner/test/terminal-spec.test.ts
node scripts/check-claude-mxc.mjs
```

The diagnostic uses a disposable Codex home and an in-memory MCP client. Inspect `powerShellWriteInReadPhase` in the JSON even when the script exits successfully. In the baseline it reads `no veto`. The request is simulated and the command never runs. The live Codex fixture below is a separate, model-backed operation.

### Work for Claude, in order

1. Add a regression test for a PowerShell write request during a read-only phase. Update `packages/runner/src/policy.ts` and both SDK and terminal hook tests. Require an explicit refusal for unsupported shell actions, and turn the diagnostic observation into an assertion once fixed.
2. Extract the Windows command launcher in `packages/providers/src/codex.ts` so the Claude adapter can call it with the current phase's permissions. The current verification launcher always grants write access to its working directory. Give read phases zero writable project roots and scope write phases to approved paths. Preserve denied reads, offline command networking, timeouts and output limits.
3. In `packages/providers/src/claude.ts`, expose only runner-owned file and shell tools for native Windows. Disable direct built-in equivalents and unapproved tool servers. Apply the same policy on session resume. Keep interactive attachment disabled until it has equivalent checks.
4. Extend `scripts/check-claude-mxc.mjs` with positive and negative checks for each phase, including junctions, blocked outbound access with a reachable host control, and missing MXC. Run the model-free suite before changing `packages/runner/src/preflight.ts` or `loop.ts`. Enforce a named refusal if the required backend or tools are unavailable.
5. With explicit approval for Claude model usage, run the same local receipt job through Claude. Confirm the actual tool trace, the verification result and the exact changed files. Record the test environment and limitations. Leave Electron and remote Git hosting for subsequent work.

## Run the live fixture

Use native Windows, Node 22, npm, Git, and an MXC-capable Codex CLI on PATH. Supply a signed-in Codex home. The run uses that login for a real model turn and creates a fresh test repository, worktree and loopback control plane for each invocation.

```powershell
npm ci
npm run build
npm run windows:job -- .\runs C:\path\to\signed-in-codex-home
```

The launcher first checks a protected fixture, a sibling write and loopback access using app-server's `command/exec`. A separate agent task reads a random string from `REQUEST.txt`, writes its uppercase equivalent to `RESULT.txt`, and submits an implementation report. The runner verifies the result through native PowerShell. The fixture approves only its local gates after checking the output, protected fixture, and complete changed-file list. Each run writes `evidence.json` beside its private test data. Share the evidence file, leaving the control-plane database and Codex home private.

## Use an existing local control plane

Queue a Codex-only `quick` job for a fixture repository with a local code host. Set the runner config to enable Codex only. Supply Windows PowerShell commands for repo preflight, setup and verification. The one-job launcher uses the runner's own signed-in `codex-home` by default. An optional second argument selects another existing login for the run.

```powershell
npm run windows:run-one -- C:\path\to\runner-config.json
```

This entry point registers the runner, claims once, and drives the job through the existing runner lifecycle. Its human approval gates use the control plane. The launcher returns when that job finishes or immediately if the queue is empty. The live fixture uses a local code host, so its push and pull-request stages stay on the machine.

## Tested scope

The implementation phase uses `thread/start` and `turn/start` and requires the returned permission profile to match. Native checks use `command/exec` with the same named profile, a timeout and an output limit. Exit code 124 is reserved for the app-server timeout convention. Model-service traffic is separate from network access by sandboxed commands.

The tested path covers a local Codex implementation and verification job. Preview servers, interactive terminals, Claude, remote Git hosting and the full upstream suite are outside this pilot's validation. The upstream desktop startup command retains its original Windows guard. The native entry points above run directly without Electron or WSL.
