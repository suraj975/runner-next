# Runner Next on native Windows: how to test it

This is the `windows` branch (plan 42). It is not merged into `main` until it has been tested on a Windows machine.
Nothing on this branch changes how Runner Next runs on macOS or Linux: the Windows code lives in
`packages/runner/src/windows/` and `scripts/lib/windows/` and is loaded only on Windows.

## Windows test status

**Blocked on native Windows at `72e53b9`; fixed on this branch since, to be tested again.** TypeScript, all 61 Windows tests and 43 Claude and Codex provider
tests passed on Node 22.23.5. The model-free integration check found two blockers. No Claude credits were used.

### What failed

1. **Git Bash failed to start under MXC.** Git Bash worked on the host. Inside MXC, its MSYS runtime reported
   `NtCreateDirectoryObject` access denied (`0xC0000022`, process exit `-1073741502`). Preflight and both phase
   probes stopped before the file and network assertions ran.
2. **The missing-CLI check crashed Node.** When the diagnostic intentionally cleared PATH, the child process
   emitted an unhandled `spawn codex.exe ENOENT` error. Preflight should have returned `windows_sandbox`.

The original `npm run windows:check` stopped before printing JSON. A temporary rerun skipped the crashing case.
Counting that crash once alongside the rerun gives **19 passed and 4 failed**. The four failures were the
missing CLI, MXC preflight, and the read and write phase probes.

### PowerShell control

A temporary diagnostic supplied native Windows PowerShell to the same MXC launcher for preflight and both phases.
**All 34 control checks passed** with the missing-CLI case omitted. MXC blocked protected reads, sibling writes,
writes through an external junction and loopback connections. The worktree was writable only in the write phase.
This test covered loopback only. External network enforcement and a real Claude job still need verification.

### Fixes made (plan 42, "Laptop test, 9 December")

1. **The agent's commands run in Windows PowerShell under MXC** (`packages/runner/src/windows/powershell.ts`). Git
   Bash stays for the runner's own commands on the host. The shell tool's description and the session note tell
   Claude to write PowerShell (`;` to chain, `$env:NAME`). The preflight runs `Write-Output MXC_READY` in PowerShell
   under MXC. A failing native command's exit code is passed on; a failed cmdlet exits 1.
2. **A missing `codex.exe` no longer crashes Node.** The Codex process reports a start failure once, pending
   requests are rejected with "codex could not start", and the preflight fails with `windows_sandbox`. Nothing is
   retried outside MXC.
3. **`npm run windows:check` checks more:** that PowerShell is found, that a PowerShell write outside the worktree is
   refused, and outbound network against github.com:443, which the host must reach first as the control.

### Next run on the laptop

```
git pull
npm ci
npm run typecheck
npm run build
npm run windows:check
```

Send back the JSON it prints; it should say `"failed": 0`. Then run one real Claude job (`npm start`).

## Intended Windows job flow

- **Claude:** Claude's own `Bash` and `PowerShell` tools are switched off, since they have no sandbox on Windows. Claude
  gets the runner's `shell` tool instead. The runner runs each command in Windows PowerShell, inside Codex's Windows sandbox
  (MXC):
  - in analysis and review nothing is writable;
  - in implementation and fix only the job's worktree and temp folder are writable;
  - credential folders and the runner's Codex home cannot be read;
  - command network is off.

  `Read`, `Edit` and `Write` stay, checked by the runner's path rules.
- **Codex:** runs its own commands under MXC, with command network off.
- **The runner's own commands** (setup, verify, previews) run in Git Bash.

## What you need

- Windows 10 or 11, Node 22, npm.
- Git for Windows (git-scm.com). The runner finds its `sh.exe` from the `git` on PATH.
- A Codex CLI with the MXC sandbox, as `codex.exe` on PATH. It is needed for Claude jobs too: it runs Claude's commands.
- For Claude jobs, Claude Code signed in (`claude` then `/login`). For Codex jobs, the runner's Codex home signed in, as on
  the Mac.

## 1. Install and run the tests (no model)

```powershell
git clone https://github.com/suraj975/runner-next.git
cd runner-next
git checkout windows
npm ci
npm run typecheck
npx vitest run packages/runner/test/windows packages/providers/test/runner-shell.test.ts packages/providers/test/codex-exec.test.ts scripts/test/windows-service.test.ts
```

All should pass. `on-windows.test.ts` runs only on Windows: it checks Git Bash, stopping a command with the processes it
started, and junctions.

## 2. The sandbox check (no model)

```powershell
npm run build
npm run windows:check
```

It builds a small fixture next to the project, then checks a read phase and a write phase through the same code a job
uses: the Claude session options, the tool policy, the `shell` tool and MXC. It prints a JSON report. Every result should
say `"ok": true`. In particular:

- Claude has no `Bash` or `PowerShell`, and a `PowerShell` call is refused (`no_builtin_shell`).
- Inside the sandbox, the protected file, the Codex home and a sibling folder are refused, and so is a write through a
  junction that points out of the worktree.
- The worktree is writable only in the write phase.
- A loopback connection and a connection to github.com are refused, while the host itself reaches both.
- Windows PowerShell and Git Bash are both found.
- With `codex.exe` missing, the job's preflight fails with `windows_sandbox`.

Send the whole JSON back, failed or not.

## 3. A real job with Claude (uses the model)

```powershell
npm start
```

Add a small test repository (a folder with `git init` and one commit is enough), with the code host set to local. Run a
`quick` job with Claude that reads a file and writes a new one. Then check on the job page:

- the agent's commands show as the `shell` tool, never as `Bash` or `PowerShell`, and are written in PowerShell;
- verification ran and passed;
- the changed files are only the ones the job should change.

Send back the job page's activity, or a screenshot, and what went wrong if anything did.

## Start at login (optional)

```powershell
npm run service -- install
npm run service -- status
npm run service -- uninstall
```

It adds a Task Scheduler task, "Runner Next", that runs at logon and writes to `%USERPROFILE%\.runner-next\logs\service.log`.

## Not on Windows yet

- **Allowed domains:** MXC turns command network on or off as a whole, so a job's allowed domains are not used. Command
  network stays off.
- **The attach terminal:** refused with `windows_no_terminal`.
- **A blocked preview port:** the preview cannot name the program holding the port (it says "another process").
- **Network in the agent's commands:** off. Downloads and package installs fail there; the repo's setup step, which the
  runner runs on the host, installs dependencies.
