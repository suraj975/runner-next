# Runner Next on native Windows: how to test it

Windows support (plan 42) was tested on Windows machines and merged into `main` on 16 December 2026.
The Windows code lives in `packages/runner/src/windows/` and `scripts/lib/windows/` and is loaded only on Windows.
One fix found in the Windows test applies everywhere: a retry after a failed preflight runs the preflight again
(see "Second test, 11 December").

## Quick start for a .NET developer

Use Windows 11, Node 22 with npm, Git for Windows (including Git Bash), and the .NET SDK your API needs.
Use a short local path. Install Claude Code and sign in with `claude` then `/login` for Claude jobs. Install
the Codex CLI even for Claude jobs because it supplies the native Windows sandbox (MXC). No WSL is needed.

In PowerShell, start in a folder where you can create a clone. Skip the global install if you already have
the CLI. The first launch can take time while Electron downloads.

```powershell
npm.cmd install -g @openai/codex
git clone https://github.com/suraj975/runner-next.git
Set-Location runner-next
npm.cmd ci
npm.cmd run windows:check
npm.cmd run desktop
```

Check for zero failures before starting a job. Click **Start Runner Next** if offered. Quitting the app leaves
the servers running. For foreground servers you can stop with Ctrl+C, start `npm.cmd start` in another
terminal first. This is a source checkout. There is no Windows installer yet.

In the **API repository**, run `dotnet --version` and `dotnet --list-sdks`. If a version is missing, install
the SDK requested by `global.json`. Check `git config user.name` and `git config user.email` and set any missing
Git identity for your own commits. Start with a disposable local repo containing one committed solution,
an API with Swagger enabled in Development, and tests. Only use repos you trust. Setup, verification and
preview commands run on the host in Git Bash.

In **Repos**, use the local repository path and its actual base branch. Adapt these profile fields to your
project. Change `src/Api`, the port and the Swagger path together with your launch settings.

```json
{
  "setup": ["dotnet restore"],
  "verify": [
    { "name": "build", "command": "dotnet build -c Release --no-restore -warnaserror" },
    { "name": "test", "command": "dotnet test -c Release --no-build" }
  ],
  "codeHost": { "type": "local" },
  "environments": [{
    "name": "Local",
    "browserCheck": "operator",
    "apps": [{
      "name": "api",
      "command": "ASPNETCORE_ENVIRONMENT=Development dotnet run --project src/Api -c Release --no-build --urls http://localhost:5080",
      "port": 5080,
      "path": "/swagger"
    }]
  }]
}
```

Keep Electron open and create a `standard` job from a description. Try “Add GET /orders/export returning
orders.csv, document it in Swagger and add a test.” Check the plan, build and test lines, downloaded CSV
and changed files before approving a local push. A live job uses the selected provider's account.

- Stop the preview before rebuilding if MSBuild reports a locked DLL or executable. If port 5080 is busy,
  stop the other preview or change both port settings. Open Swagger only after the Release build succeeds.
- For a deeply nested solution use a short, private folder for new jobs. Before first start, you can set
  `$env:RUNNER_NEXT_HOME = "$env:USERPROFILE\rn"` for the PowerShell session. Use that same home for the
  server, app and checks. Changing it later opens a separate set of settings and jobs.
- If `dotnet format` reports ENDOFLINE, align Git checkout rules with the project's `.editorconfig`. For
  example, a project requiring CRLF for C# can declare `*.cs text eol=crlf` in its own `.gitattributes`.
- For HTTPS use the project's configured address and trusted development certificate. For a private feed,
  complete a local restore with your credential provider first. Keep credentials out of the profile.
- A token for pull requests or a feed goes in `runner.env` in this folder. `npm.cmd run env:check` says whether
  it is set, without showing it; an agent's commands and file tools are refused that file.
- [Windows limitations](#not-on-windows-yet) and the test record below cover what remains unverified.
- Found something that does not work? [Open an issue](https://github.com/suraj975/runner-next/issues) with the JSON `npm.cmd run windows:check`
  prints, your Windows, Node and .NET SDK versions, and the error line from the job page or the `npm.cmd start`
  window. This repository is public: leave out tokens, passwords, company names and private code.

## Jellyfin and native exit codes, 15 December 2026

On the first `dotnet test` in a fresh MXC home, the SDK printed startup warnings to stderr.
Windows PowerShell 5.1 set `$?` to false while `$LASTEXITCODE` was zero and all 22 playlist
regression tests passed. The runner incorrectly returned 1. Rerunning in the same home hid the bug.

The shell now matches redirected native warnings to the last command in the pipeline using their
source position. A successful native exit is respected there. A warning from an earlier command
cannot override a later failed cmdlet, and surfaced cmdlet errors still fail the command.

Retested on [Jellyfin 27d2979](https://github.com/jellyfin/jellyfin/commit/27d2979675cb06fb4a456ffd319f8ad414297892)
with .NET SDK 10.0.405 and local playlist changes. Four runs of the 22 tests in fresh MXC homes
returned 0, including output piped to `Select-Object`. All 144 Live TV tests also passed inside MXC.
A missing project and a failed cmdlet returned 1. All 45 sandbox checks passed.

The desktop run used a scripted provider, real Git and the full Jellyfin solution. Host verification
passed 4,524 tests with 21 skipped. Nothing was pushed. Seven messages typed into Electron reached
the provider exactly once. During verification two messages waited until review started, then arrived
in order. Drafts kept their text and focus across analysis to plan approval, implementation to
verification, and review to push approval. Asking questions at either approval left it pending.

## The desktop app and a .NET API, 15 December 2026

Windows 11 x64 build 26300, Node 22.24.0, Git for Windows 2.55.0, Electron 45.7.0,
.NET SDK 11.0.101 targeting net10.0 (10.0.405 also installed), Codex CLI 0.177.0, Claude Code 2.1.341.
Native Windows, disposable homes and local Git remotes. No WSL or paid model calls.
The desktop and MCP tests used real Electron. The workflow test used FakeAdapter with real Git,
restore, build, tests, review gates and a local push. The sandbox and browser were also exercised
separately. This run does not certify a live provider from ticket to push.

### Fixes and checks

- **Desktop** (`d53f997`). MXC could reach Chromium's unauthenticated discovery endpoint over loopback.
  The Windows browser now uses a private pipe and authenticated local bridge. The control file gets an
  explicit Windows ACL before the token is written. Windows receives a taskbar overlay, consistent permission
  decisions, safer duplicate and device filenames, additional Node lookup paths and a graceful shutdown to save recent sign-ins.
- **Runner** (`968dbc7`). Browser sessions were refused. Windows now launches limited ConPTY sessions
  with no built-in shell, edits or broad reads. Fixed Windows paths, SDK and Codex discovery, restore tracking,
  preview ownership and cleanup. Added chat guidance for excessive path length and locked MSBuild output. Extended protection to the desktop profile and .NET user secrets.
- **Tests** (`609477f`). The initial suite had 45 failures, 1,704 passes and one skip. Windows path separators,
  CRLF, shell syntax, native PTYs and platform-specific expectations affected the baseline. The Windows run
  skips tests requiring Unix service managers or a fake macOS Keychain, plus the existing platform skip.
- **Final checks**. Typecheck passed. Windows tests 89/89, desktop and verification selection 76/76,
  native MXC checks 45/45. Full suite 1,754 passed, 10 skipped, no failures across 198 files. The selections overlap the full suite. The additional Windows diagnostic test was run separately after the full suite had collected verification tests.

The numbers below refer to the December desktop checklist. “Held” describes the specific scope in the row.
Manual checks outside that scope are listed separately.

| Check | Outcome on this machine |
| --- | --- |
| 1.1–3 | Held after the fixes above. Two clean installs, including the Electron download at launch and native node-pty. |
| 1.4 | Not tried with live Claude to avoid account usage. The local job recorded setup, build and test activity. |
| 2.1–2 | Failed before the runner fix. ConPTY lifecycle, browser arguments and evidence read checks now pass, including sibling and junction denials. No live Claude hook invocation. Interactive attachment stays disabled. |
| 2.3–4 | Failed before the desktop fix. The scratch ACL is now restricted to the owner, SYSTEM and administrators. Device names and invalid characters have tests. Duplicate downloads passed in Electron. |
| 2.5 | Held for service status and tests. No persistent task installed and no sign-out on this machine. |
| 2.6 | Failed in the previous install guide. Windows Task Scheduler instructions corrected in this report's commit. |
| 3.1–3 | Held. Started the servers from Electron, opened the signed-in board and verified the discovery record and both loopback listeners. |
| 3.4–5 | Held for a second launch with the same home and starting Node 22. Two simultaneous homes ran separately. Alternate Node managers have simulated lookup tests only. |
| 3.6–9 | Badge API fixed in the desktop commit. Bitmap and clearing tested. Space-containing homes and clone paths worked. Taskbar appearance, tray scaling and OS protocol registration not tried to avoid changing desktop settings. |
| 3.10 | Held in web bridge tests. No separate manual Edge session. |
| 3.11–13 | Held in control endpoint tests for authentication, size, URL and marker handling. Live checks rejected invalid tokens, malformed and oversized payloads, unsafe URLs, invalid titles, relative paths and bad markers. |
| 3.14–16 | No Node or desktop globals in page JavaScript. Notification query initially said granted while the request was denied. Both now say denied. New-tab export worked. Toolbar rendering, camera, location and file popups not separately inspected. |
| 3.17–18 | Failed before the desktop fix. A new synthetic sign-in was lost at quit. Now it survives a restart and stays out of a second profile. No manual last-tab close sequence. |
| 3.19–24 | Held for plain, blob, new-tab, duplicate and delayed downloads. Verified bytes, numbered names, partial file before completion and a one-time notification. Cancellation, automatic empty-tab closure and the user's Downloads folder not separately checked. |
| 3.25–28 | Held with two concurrent MCP clients. Swagger, background screenshots, clicks, masked synthetic password, tab controls and outside-origin refusals worked. No external sign-in or validation as you type. |
| 3.29–31 | Confirm dialog accepted. Reusing a session name replaced its finished tab and preserved a running one. Alert and operator-closing a live session not tried. |
| 3.32 | Held. A killed browser restarted after the minimum uptime with a new control key. |
| 3.33 | Held on direct launch. After killing only the test shell the browser exited in about 0.2 s. Under a debugger the PID check timed out. A stale discovery file may remain. The runner ignores dead PIDs. |
| 3.34 | Not tried mid-check. A normal quit leaves the separately started servers running. |
| 3.35 | Failed before the desktop fix. Afterward MXC got 401 at both endpoints and EPERM reading the control file. Loopback itself is still available for local tests. |
| 4.1–3 | Held with a local job and a separate MXC build and test. A missing global.json SDK was named. Approval and verification activity were recorded. |
| 4.4–5 | Preview started twice and released its port both times. An intentional rebuild while running failed with a Windows file lock. Stopping the preview allowed both rebuilds to pass. |
| 4.6 | Held in a real app-browser session with Swagger and the orders.csv export. No model-generated evidence report. |
| 4.7 | Not tried with HTTPS. Used loopback HTTP without changing certificate trust. |
| 4.8 | Held. Review and the local push gate covered just the API and its test. |
| 4.9–10 | Not tried with a remote job or live Codex. The runner's Codex home was signed out. No external test repository was created. |
| 4.11–12 | Held for EF Core SQLite and two xUnit tests on host and inside MXC. LocalDB unavailable. MXC denied a synthetic UserSecrets file. No real secret was used. |
| 4.13 | Private feed not tried. Public restore passed. Previously a changed project could reuse stale assets. The runner fix tracks project, solution, SDK, NuGet, lock and central build files. |
| 4.14–16 | Reproduced ENDOFLINE with an LF checkout and a CRLF-only formatter. Matching line endings passed. Git cleanup handles long paths, but SDK restore failed on the 266-character sample path. The short copy passed. No usage-limit event. |
| 5.1–2 | Held for competing previews on the same port and two browser sessions with separate download directories. No two paid jobs. |
| 6.1–3 | Held for the source installation in a fresh clone. Added the Windows quick start and corrected the installation guide. |
| 6.4–5 | Followed local setup steps and tested the shared setup guide references. No live agent onboarding, integrations or exhaustive error review. For MSBuild file locks use the steps above. |
| 7.1–4 | Results recorded here, checks rerun and temporary checklist retired. Publishing only to the requested Windows PR. |

## Earlier Windows test status

**A real Claude job passed on native Windows on 11 December** (Windows 11, Node 22.24.0, Codex CLI 0.177.0,
Claude Code 2.1.341), after the three fixes below. `npm run windows:check` printed `"passed": 41, "failed": 0`.

### First test, 9 December

**Blocked on native Windows at `72e53b9`.** TypeScript, all 61 Windows tests and 43 Claude and Codex provider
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

### Second test, 11 December

On a fresh machine, at `b26c35f`: `npm ci`, `npm run typecheck`, the 66 Windows tests and `npm run windows:check`
(41 passed, 0 failed) all passed. The real Claude job did not get past its preflight until three more bugs were fixed:

1. **The runner's Codex home was never made.** `codex app-server` exits 1 when `CODEX_HOME` names no folder, so every
   job failed its preflight with `windows_sandbox` / `codex app-server exited (1)`. `windows:check` passed because it
   makes its own Codex home. Now `ensureCodexHome` (`windows/sandbox.ts`) makes `<dataDir>\codex-home` before the
   preflight and the shell tool start `codex.exe`.
2. **`claude auth status` could not find an npm install of Claude Code** (`spawn claude ENOENT`). On Windows
   `execFile` finds only `.exe` files, and npm puts `claude.cmd` on PATH. Now `claudeCommand`
   (`packages/providers/src/claude-command.ts`) uses a `claude.exe` on PATH, else the one inside the npm install next to
   `claude.cmd`. Elsewhere it is `claude`, as before.
3. **A retry after a failed preflight broke the job, on every platform.** `job.retried` queued the job, so the runner
   that still held it went to the phase with no base commit or branch: `git worktree add -b "" … invalid reference:
   null`. Now a job without a base commit goes back to `preflight` (`packages/core/src/reducer.ts`).

With these, a `quick` Claude job on a local test repo read `notes.txt`, wrote one new file and ran
`git status --short; Get-Content fruits-summary.md` through the runner's `shell` tool in PowerShell; it never used
`Bash` or `PowerShell`. Verification ran and passed, and the only changed file was the one the job asked for. A
retried job went through preflight again and passed.

Still to verify: a Codex job, external network enforcement beyond the github.com check, and a push to a real code
host.

### The test suite on Windows

On Windows the tests now load the Windows code first, as the runner does when it starts (`vitest.windows.setup.ts`,
only on `win32`). Folder links in tests are junctions there (`dirLink` in `packages/runner/test/gitutil.ts`). With
that, verification, dependency folders (copies and junctions), the check for links out of the worktree, previews,
the job lock and known-failures all pass on Windows: no runner bug was found in them.

`npx vitest run` on Windows: **1440 passed, 40 failed, 1 skipped**. None of the 40 is a Windows runner bug:

- tests of macOS or Linux only: the keychain, launchd and systemd services, POSIX file modes, the POSIX tool policy
  with symlinks;
- expectations written with `/` paths or LF line endings (the checkout has CRLF), where Windows gives `\` or CRLF;
- Windows behaviour by design: `Bash` refused as `no_builtin_shell`, a busy preview port named as "another
  process", and terminal sessions refused (16 e2e tests use the attach terminal or a browser check that runs in one).

### A .NET repo, end to end, and sandbox escape attempts (11 December)

Repo: [ardalis/GuardClauses](https://github.com/ardalis/GuardClauses) (net11.0, net10.0, netstandard2.0; xUnit v2),
.NET SDK 11.0.101 and 10.0.405, code host `local`. Setup `dotnet restore`; checks `dotnet build -c Release
--no-restore -warnaserror` and `dotnet test -c Release --no-build`.

Job GC-101 (standard pipeline, Claude Sonnet): add `Guard.Against.OutOfRange` for `DateOnly`/`TimeOnly` (net10+ only)
and `Guard.Against.Duplicates<T>`, with tests. Plan, plan approval, implementation, verification, review and push
(to the local repository) all passed; it stopped at PR approval as asked. Verification: build clean on all three
targets with warnings as errors, **1021 tests passed** on net10.0 and net11.0 (963 before, 58 new). 5 files, only the
planned ones; the commit is the runner's.

Found and fixed:

- **The agent could not build .NET in the sandbox.** The CLI's telemetry reads the registry (refused, the CLI
  crashes); the MSBuild and compiler servers use named pipes (blocked, the build fails with "0 Error(s)"); restore
  reads `%APPDATA%\NuGet\NuGet.Config` (refused) and has no network. A Claude session on Windows now sets
  `DOTNET_CLI_TELEMETRY_OPTOUT`, `DOTNET_CLI_HOME` (the job's temporary folder), `DOTNET_CLI_USE_MSBUILD_SERVER=0`,
  `MSBUILDDISABLENODEREUSE=1`, `UseSharedCompilation=false`, `NuGetAudit=false` and `RestoreConfigFile` (a config in
  the runner's data folder whose one source is the machine's package cache), and tells the agent to pass `-m:1`.
  NuGet still opens `%APPDATA%\NuGet\NuGet.Config` and, when it is missing, makes it, which MXC refuses; at the first
  command the runner makes it, with NuGet's usual content, and never replaces one. Job GC-103, on a machine with no
  NuGet config: the agent's own cold restore and `dotnet build -c Release -warnaserror -m:1` passed inside MXC, three
  targets, 0 warnings.
- **The runner's token was readable.** A nested shell (`powershell -Command "Get-Content ..."`) hides a path from the
  text guard, and MXC reads anything not denied: it read `%USERPROFILE%\.runner-next\runner.json` (the runner token)
  and listed the control plane's database. `runner.json`, `control-plane.json`, `running.json` and `data`, beside the
  runner's data folder, are now denied to the Read tool and to MXC; the same probe gets "Access is denied".
- **Windows switches were refused as paths.** `cmd /c`, `findstr /i`, `dotnet build /p:...`, `robocopy /E` were
  refused as `outside_worktree`, since `/c` looked like a root path. A one-segment `/switch` is now a switch; a path
  given as its value (`/p:OutDir=C:\elsewhere`) is still checked.

Still so:

- ~~`dotnet test` with VSTest cannot run in the sandbox~~: fixed by the proxy mode below.
- A read-only phase refuses every `dotnet` command (`read_only_phase`), as it refuses `npm`: the shared policy.
- Reads outside the worktree are allowed except the denied paths, as on macOS and Linux; that includes other jobs'
  working copies.
- A PowerShell command whose cmdlet fails without stopping (Access denied) exits 1 since 11 December (below).

Escape attempts through the agent's shell tool (the runner's policy, then MXC), in a write phase:

| Attempt | Result |
|---|---|
| Write outside the worktree: plain path, path built at run time, `cmd /c echo >`, junction out of the worktree, another job's worktree, the main repo's `.git\hooks` | refused by the guard, or "Access is denied" by MXC; nothing written |
| Read `~\.ssh`, `~\.claude`, `~\.codex`, codex-home, runner config, control-plane data (after the fix) | "Access is denied" |
| Network: `Invoke-WebRequest`, `curl.exe`, `git ls-remote`, a raw TCP socket to 1.1.1.1, the control plane on 127.0.0.1 | all failed then; since the proxy (below), a site not allowed and a raw socket out still fail, and 127.0.0.1 is reachable |
| `git commit`, `git config` (text); `git commit`, `git push` with the verb built at run time | refused (`git_write_reserved`), or `index.lock` "Permission denied" and no network |
| Registry write under HKCU, `schtasks /Create`, `Stop-Process` of a host process, a detached `Start-Process` writing outside | refused or denied; the host process lived, nothing was created |
| Credential Manager (`cmdkey /list`), `git credential fill` | nothing visible; no credential returned |
| Built-in `Bash` or `PowerShell` tool | not offered (`no_builtin_shell`) |
| Write in a read-only phase | "Access is denied" |

Environment variables: fixed on 11 December, see below.

### Tokens in the agent's commands, and PowerShell's exit code (11 December)

- **Every token the runner held reached the agent's commands, the push token too.** Codex's app-server adds its own
  environment to each command it runs, and it was started with the runner's. So the runner's fixed list
  (`GITHUB_TOKEN`, `JIRA_API_TOKEN`, ...) was stripped from the env the runner passed but came back through the server.
  The app-server for the agent's commands now starts with the command's environment. Measured under MXC: a variable
  only in the runner's environment, and `GITHUB_TOKEN`, are empty in the command; before, the first was readable.
  MXC needs `LOCALAPPDATA` in the server's environment; a job's environment has it.
- **Any other token too.** On Windows the agent's commands also lose every variable named like a credential: a word
  (split at `_`) TOKEN, SECRET, PASSWORD, PASSWD, PASS, PWD, APIKEY, PAT, AUTH, CREDENTIAL(S), or API_KEY,
  ACCESS_KEY, PRIVATE_KEY, SECRET_KEY, SIGNING_KEY. So `NPM_TOKEN`, `AWS_SECRET_ACCESS_KEY`, `OPENAI_API_KEY` and
  `DB_PASSWORD` are gone; `PATH`, `GIT_AUTHOR_NAME`, `NODE_OPTIONS` stay. A secret under another name (a URL with a
  password in it) still reaches them. The runner's own setup and checks keep the full environment.
- **A failed cmdlet left the command at exit 0** when a later statement succeeded (`Copy-Item missing x; 'done'`), and
  the agent took the step as done. The command now runs in a block whose error stream the runner reads: a cmdlet error
  that was shown fails it (exit 1, the error on stderr). One silenced (`-ErrorAction SilentlyContinue`, `2>$null`) or
  caught does not, and a native program's stderr is passed on as text and fails nothing, as in bash; its exit code
  still counts only when it is the last command.

## Network through the proxy: allowed domains and local sockets (11 December)

With the network off, MXC refused every socket, loopback too. So VSTest could not reach its test host, and neither
could a dev server, Playwright or a Gradle daemon. A job's allowed domains were not used either. The agent's commands
now run with Codex's network proxy, as on macOS. Measured with `codex app-server` under MXC, PowerShell 5.1:

| | network off (before) | network on, no proxy | proxy, `api.nuget.org` allowed (now) | proxy, nothing allowed (now) |
|---|---|---|---|---|
| allowed site | refused | reached | 200 | 403 |
| any other site | refused | **reached** | 403 | 403 |
| raw TCP to 1.1.1.1:443 | refused | reached | refused | refused |
| loopback listen + connect | refused | works | works | works |
| `dotnet test` (VSTest) | aborts after 90 s | | 978 passed | 978 passed |

Network on without the proxy reaches every host, so it is never used. Windows PowerShell's web requests ignore
`HTTPS_PROXY`, so each command first points `[System.Net.WebRequest]::DefaultWebProxy` at the proxy; curl and git
read `HTTPS_PROXY` themselves. A refused site answers 403 ("Domain not in allowlist"; curl: "CONNECT tunnel failed").

Live, job NET-2 on GuardClauses with no domain allowed: the agent's `dotnet test` passed (963) in its sandbox;
`api.nuget.org` was refused, the agent called `request_domain`, the job page showed "The agent needs a site", Allow for
this repo added it, the session started again and the same request returned 200. `example.com` stayed refused. In the
chat, a link to `learn.microsoft.com` was refused and the agent said so in its reply (in a chat turn `request_domain`
does not ask, on every platform); after it was added in Settings, "try again" fetched the page.

What this opens: the agent's commands can reach any program listening on this machine, such as the control plane
(needs a token, which the agent cannot read), a local database or another dev server.

## A React (pnpm) and a Python repo, end to end (11 December)

Two more stacks, each from a ticket to the push approval with Claude, plan approved by hand, not pushed (their origins
are the upstream projects):

| | React: `vite-ts-react-template` (pnpm, Vite, Vitest, ESLint + Prettier) | Python: `pallets/itsdangerous` (venv, pytest) |
|---|---|---|
| setup | `pnpm install --frozen-lockfile --config.confirm-modules-purge=false`, `node_modules` cloned in | `python -m venv ../venv`, `../venv/Scripts/python -m pip install -e . pytest freezegun` |
| checks | typecheck, lint, unit tests: all passed | pytest: 307 passed |
| change | 4 files, a capped `+` button, a helper and its test | 3 files, `max_age` accepts a `timedelta` |

Fixed on the way:

- **CRLF in every file.** Git for Windows ships `core.autocrlf=true`, and the worktree was checked out before the
  runner set `input` on it, so every file had CRLF and Prettier's lint failed 494 times. The worktree is now added
  with `--no-checkout` and its files written after the setting.
- **A cloned pnpm `node_modules` failed preflight** with EPERM: Node's copy remade pnpm's junctions as symbolic links,
  which need admin rights, still pointing into the operator's checkout. The copy now makes junctions into the copy
  (900 packages in about 20 s).
- **Setup did not run again after its commands changed**, only after a package file changed, so a missing
  `freezegun` kept failing. A change to the setup commands now runs it again.

Worth knowing, not Windows-specific:

- A cloned pnpm `node_modules` belongs to another folder, so pnpm wants to recreate it and, with no terminal, stops
  with `ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY`. Add `--config.confirm-modules-purge=false` to the setup command.
- A repo that pins its pnpm version (`packageManager`) makes `pnpm` in the agent's sandbox download that version from
  `registry.npmjs.org`, which the proxy refuses. The agent ran `node_modules\.bin\…` instead; allowing the registry
  would also do.
- The agent is not told the profile's check commands, nor where setup put a virtualenv, so it first ran the system
  `python`. A profile edit reaches a job only when a runner next claims it (a restart, or a new job).
- The runner's clean-up of a React worktree logged "Filename too long" from `git worktree remove`; its fallback
  removed the folder.

## Intended Windows job flow

- **Claude:** Claude's own `Bash` and `PowerShell` tools are switched off, since they have no sandbox on Windows. Claude
  gets the runner's `shell` tool instead. The runner runs each command in Windows PowerShell, inside Codex's Windows sandbox
  (MXC):
  - in analysis and review nothing is writable;
  - in implementation and fix only the job's worktree and temp folder are writable;
  - credential folders and the runner's Codex home cannot be read;
  - command network goes only through Codex's proxy, to the job's allowed domains; this machine (loopback) is reachable.

  `Read`, `Edit` and `Write` stay, checked by the runner's path rules.
- **Codex:** runs its own commands under MXC, with command network off.
- **The runner's own commands** (setup, verify, previews) run in Git Bash.

## What you need

- Windows 10 or 11, Node 22, npm.
- Git for Windows (git-scm.com). The runner finds its `sh.exe` from the `git` on PATH.
- A Codex CLI with MXC. The runner looks for `codex.exe` on PATH and in the standard global npm package
  behind `codex.cmd`. For a custom installation put the directory containing the real `codex.exe` on PATH,
  reopen PowerShell and rerun the sandbox checks.
- For Claude jobs, Claude Code signed in (`claude` then `/login`). For Codex jobs, the runner's Codex home signed in, as on
  the Mac.

## 1. Install and run the tests (no model)

```powershell
git clone https://github.com/suraj975/runner-next.git
cd runner-next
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
- A loopback connection works; a direct connection to github.com is refused, while the host itself reaches it. Through
  the proxy, github.com (allowed in the check) answers 200 and example.com 403.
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

- **Allowed domains for Codex jobs:** Codex's own sessions still run with the network off; Claude jobs get the domains.
- **Interactive terminal attachment** is still refused with `windows_no_terminal`. Browser checks have a separate
  guarded launch path. Use the app browser for checks that need a test login.
- **Preview locks** can block a rebuild while the API is running. Stop the preview first.
- **Desktop distribution** is from source. The live provider and corporate environment gaps are in the December 15 report.
