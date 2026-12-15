# Windows check: the desktop app and a .NET backend project

**This file is a task list for the agent working on a Windows machine. Delete it in your last commit.**

## The goal

A .NET backend developer on Windows is about to be given Runner Next to try. They should be able to clone this
branch, follow the written steps, open the desktop app, and take a job on a .NET project from a ticket to the pull
request approval, with nothing to fix by hand and no surprise on the way.

Your job is to go through that as they would, find what does not work on Windows, **fix it on this branch**, and
write down what you found.

## What changed on this branch

`windows` has just been given everything `main` got since 10 December. None of it has run on Windows yet:

- **The desktop app** (`apps/desktop`, `npm run desktop`): the board in its own window, a tray icon, a
  **Start Runner Next** button, `runner-next://` links, and an **app browser** in which browser checks and an agent's
  browser questions run.
- **Downloads in the app browser** save by themselves, with no file dialog, and the checking session is told the
  file's name.
- **Verification shows in the chat**: one line per check, and a closing sentence.
- **A usage limit stops the job at once** (`usage_limit`) in place of using up the phase's attempts. Claude only.
- Ticket files read as text, job defaults per repo, link rules, sites per environment, and `ask_browser` from any
  phase and from the chat.

Everything in `WINDOWS.md` up to 13 December (the sandbox, .NET builds under MXC, the proxy, the token fixes) was
tested before this merge. Check that it still holds (section 1), then test what is new.

## How to work

- Work on the `windows` branch only. Do not merge into `main`.
- Read `AGENTS.md` first; its rules hold here. Write the failing test before the fix. `npm run typecheck` and the
  tests must pass before every commit.
- Keep Windows code in `packages/runner/src/windows/` and `scripts/lib/windows/` where it can live there. A fix in
  shared code must not change how macOS and Linux behave; say so in the commit when you touch shared code.
- **Never weaken the sandbox to make a check pass.** The agent's commands stay inside MXC. A session that drives a
  browser must not gain a shell.
- Never print a token, a password or the contents of `runner.json`, `control-plane.json` or `desktop.json`.
- Use a scratch home for anything that kills or closes things: set `RUNNER_NEXT_HOME` to an empty folder **with a
  space in its name**, with a copy of the real home's `running.json` in it.
- No company or customer names in code, tests, docs or commit messages: this repository is public.
- Commit locally as you go, one fix per commit. Push only when the person at the machine tells you to.
- For every numbered line below, record one of: **held**, **failed** (what you saw, and the commit that fixed it),
  or **not tried** (why).

## 1. Before anything else

```powershell
git pull
npm ci
npm run typecheck
npm run build
npx vitest run packages/runner/test/windows packages/providers/test/runner-shell.test.ts packages/providers/test/codex-exec.test.ts scripts/test/windows-service.test.ts
npm run windows:check
npx vitest run
```

1. `npm ci` finishes, including Electron's download and `node-pty`.
2. Typecheck and the Windows tests pass. `windows:check` prints `"failed": 0`.
3. The whole suite: the last Windows figure was 1440 passed, 40 failed, and `WINDOWS.md` says why each of the 40
   fails. The merge added about 270 tests. Sort every **new** failure into: a real Windows bug (fix it), a test
   written with `/` paths or LF endings (fix the test so it passes on both), or macOS and Linux only (leave it, list
   it). The new tests most likely to matter are in `apps/desktop/test`, `packages/runner/test/app-browser.test.ts`,
   `browser-mcp.test.ts`, `browser-questions.test.ts` and `ui-check-session.test.ts`.
4. One real Claude job on a small local repo still passes, as on 11 December, and the chat now shows a line for each
   verification command ("Running build", then "build passed" with the time).

## 2. Known gaps: settle these first

These were found by reading the code on a Mac. They are the most likely blockers, so look at them before the long
lists.

1. **Browser checks in the app browser are refused on Windows.** A check "In my Chrome", a check in the app browser
   and an `ask_browser` question all run through `runTerminal` (`packages/runner/src/terminal.ts`), and its first
   line is `win()?.refuseTerminal()`, which throws `windows_no_terminal`. So on Windows the desktop app's browser is
   never used by a job. The refusal exists because an interactive agent would bring an unsandboxed shell.
   - Look at the arguments those sessions get (`--allowedTools`, `--disallowedTools` in `terminal.ts`): browser
     tools, the runner's own tools and `Read` of one folder. The Chrome variant also allows two
     `Bash(printenv ...)` commands; the app browser variant does not.
   - If a check session in the app browser can run with **no shell at all** on Windows (both `Bash` and `PowerShell`
     disallowed, as `BUILTIN_SHELLS` does in `packages/providers/src/claude.ts`), allow that one kind of session and
     keep the attach terminal refused. Prove with a test that the session's arguments hold no shell tool.
   - `node-pty` must work under ConPTY, and the session must start `claude.exe` the way `claudeCommand` finds it.
   - If it cannot be made safe, do not leave buttons that fail: make the board and the job page say plainly that the
     check is not available on Windows, and write that in `WINDOWS.md`.
2. **The permission to read screenshots is written for POSIX paths.** `ownScreenshots` in `terminal.ts` builds
   `Read(/${shotsDir}/**)`. With `C:\Users\...` that is not a pattern Claude Code will match. Find the form that
   works on Windows and test that a session can read a screenshot it took and is refused a file outside that folder.
3. **`desktop.json` holds the control token and is protected only by a POSIX mode** (`apps/desktop/src/home.ts`,
   mode 600, which does nothing on Windows). Check with `icacls` who can read it under `%USERPROFILE%`. If anyone
   but the user, SYSTEM and Administrators can, restrict it when it is written.
4. **Downloaded file names** (`apps/desktop/src/downloads.ts`): `safeName` strips folders and leading dots. On
   Windows also try a name with `:`, `?`, `*`, `<`, `>`, `|`, a trailing dot or space, and a reserved name (`CON.txt`,
   `NUL`). The file must save under a usable name, or fail with a clear line, and never outside the session's folder.
5. **Start at login.** `serviceFor` in `scripts/lib/service-files.mjs` still throws on Windows; this branch routes
   Windows through `scripts/lib/windows`. After the merge, confirm `npm run service -- install`, `status` and
   `uninstall` work, and that the task starts Runner Next after a sign-out and sign-in.
6. **The guide still says "Not Windows yet"** (`guide/install.md`). Section 6 fixes the written steps.

## 3. The desktop app

Run `npm run desktop` with Runner Next running (`npm start`). Add `--remote-debugging-port=9444` after
`apps/desktop` to drive the board's window by DevTools. The app browser's own DevTools port is `cdpPort` in
`<home>\desktop.json`, its control port is `controlPort`.

### Start

1. One window opens, signed in without asking, showing the board.
2. `desktop.json` appears with `pid`, `cdpPort`, `controlPort` and `token`.
3. Both ports listen on 127.0.0.1 only (`netstat -ano`).
4. A second `npm run desktop` exits and brings the first window forward. With a second home, two apps run side by
   side.
5. With Runner Next stopped, the window shows **Start Runner Next**. Pressing it starts the server with a Node that
   loads the installed modules and the board opens. Try it with Node installed by the official installer, by
   nvm-windows and by fnm or Volta if you can (`apps/desktop/src/node.ts` knows the first two). With no usable Node,
   the page says so.
6. The number of jobs waiting shows on the taskbar icon and clears at zero.
7. The tray icon is there, looks right at 100% and 150% scaling, and has **Open Runner Next**, **Open App browser**
   and **Quit**. Closing the board's window leaves the app in the tray.
8. `runner-next://job/<id>` (from Run, or a link in another program) opens that job in the running app, and starts
   the app when it is closed.
9. The app works when the user name, and so the home folder, has a space in it.

### The board in a web browser

10. In Edge or Chrome the board is as before the app: no **App browser** buttons, no **Choose folder**, and the
    check buttons say "Chrome". Inside the app they say "the app browser".

### The control port

11. `POST /tabs` is refused with no token (401), a wrong token (401), a body over 10 KB (413), broken JSON, an empty
    title, a title that is not text, and a `downloadsDir` that is not an absolute path (400).
12. `POST /open` is refused (400) for `file:`, `javascript:`, `data:`, `chrome:` and `runner-next:` addresses.
13. `GET /waiting/<marker>` answers a page that holds nothing; a marker with other characters is 404.
14. A tab title with HTML in it shows as text in the tab strip.

### Pages in the app browser

15. A page has no `runnerDesktop`, `require` or `process`. Location, notifications and the camera are refused.
16. `window.open` of a web address becomes a tab in the same window; of a `file:` address, nothing.
17. A sign-in made there is still there after the app restarts.
18. Close tabs one by one: each closes only itself, the window goes with the last, the process stays, and the next
    request opens a new window.

### Downloads

Serve a small page from a local Node script with four links: a plain file, a file the page builds itself (a blob
with a `download` name), a file that opens in a new tab, and a slow file that takes three seconds.

19. None opens a file dialog.
20. In a tab opened by `POST /tabs` with a `downloadsDir`, each file lands in that folder under its own name. A second
    file of the same name becomes `name (1).ext`.
21. The slow file is `.name.part` while it is being written and takes its own name only when complete. A download
    that is cancelled leaves nothing behind.
22. The empty tab left by the new-tab download closes by itself.
23. A tab the operator opened saves to the user's Downloads folder.
24. Through the session's proxy (`packages/runner/dist/browser-mcp.js`, attached with the tab's marker), the answer
    to the next browser call carries "Downloaded: <name> (<size>), saved to <path>", once per file, and the path is
    one the session can read.

### Agents, through the proxy

25. `navigate_page`, `take_snapshot`, `fill`, `click` and `take_screenshot` work in the session's tab, also while
    another tab is in front or another window covers the app.
26. `list_pages`, `select_page`, `new_page` and `close_page` are refused; an address outside the check's origins is
    refused.
27. Two sessions at once each see only their own page.
28. A secret named in `fill` arrives whole in the field (the snapshot shows it masked) and never in an answer. Try it
    on a sign-in page that validates as you type.
29. `confirm()` and `alert()` are answered with `handle_dialog`.
30. The operator closes the session's tab: its next call is answered "the tab for this session is gone"; the other
    session goes on.
31. The same session name run again replaces its finished tab; a tab still running stays.

### Stopping things

32. Kill the app browser's process: the runner reads `desktop.json` as no app browser. If it had run for half a
    minute or more, the app starts it again within a few seconds, with a new token.
33. Kill the app outright (Task Manager, End task): the app browser goes within a few seconds. Windows gives no
    warning on a kill, so `desktop.json` may stay; the runner must still read it as no app browser, by its `pid`.
34. Quit from the tray in the middle of a check: the session reports what it had seen and marks the rest
    `not_checked`; nothing hangs, and no `electron.exe` or `node.exe` is left running.

### The sandbox

35. From inside a phase agent's commands (MXC), a connection to `cdpPort` and to `controlPort` is refused or useless.
    `WINDOWS.md` says the agent's commands can now reach loopback through the proxy, so **check this one with care**:
    the control port needs the token, which the agent must not be able to read, and the DevTools port needs none.
    If an agent's command can drive the app browser through `cdpPort`, that is a hole: report it first, then close it.

## 4. A .NET backend project, end to end

Make a small ASP.NET Core Web API in a scratch folder (`dotnet new webapi`, an xUnit test project, a solution file,
`git init`, one commit), or use a small public one. It needs: Swagger in Development, at least one test, and
after the job below, an endpoint that returns a file.

A profile to start from, on the Repos page (ports and paths to suit):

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
    "apps": [{ "name": "api", "command": "dotnet run --project src/Api --urls http://localhost:5080", "port": 5080, "path": "/swagger" }]
  }]
}
```

Start a `standard` job from a description, with no Jira: "Add `GET /orders/export`, which returns the orders as a
CSV file named `orders.csv`, with a test. Show it in Swagger." Open the desktop app before the job starts.

1. Preflight passes; a pinned SDK in `global.json` that is not installed fails it with a line that names the SDK.
2. Analysis, the plan and its approval, and implementation pass. The agent's `dotnet build` and `dotnet test` work
   inside MXC, as on 11 December.
3. Verification passes and each command is a line in the chat with its time.
4. **The preview.** The runner starts `dotnet run`, sees the port, and the job page offers the app. Stop it: the
   whole process tree is gone (`dotnet.exe` and the app's own `.exe`), and the port is free at once. Start it again.
5. **File locks.** A running preview holds the app's files in `bin\`. Run the checks while the preview is up and
   record what happens. The runner stops a job's preview before it starts a phase; confirm the processes are really
   gone before `dotnet build` begins, so the build never fails with "file is being used by another process".
6. **The browser check in the app browser** (after section 2, item 1): it opens Swagger, calls the export and the
   file downloads with no dialog. The result's source is "the app browser", its screenshots are on the Evidence tab,
   and the session names the downloaded file. With the app closed, the check says clearly where it runs instead, or
   that it cannot.
7. **HTTPS.** Change the app's address to the project's `https://localhost:<port>`. Without a trusted development
   certificate the app browser shows a certificate error. Record what the developer must do
   (`dotnet dev-certs https --trust`) and put it in the written steps; the profile above uses http for that reason.
8. Review passes, the push approval shows the right files only, and a push to the local repository works.
9. **A real code host**, still marked "to verify" in `WINDOWS.md`: push to a throwaway GitHub or Azure DevOps
   repository and see the pull request opened.
10. **A Codex job** on the same repo, also still to verify.
11. **A database.** Add EF Core with SQLite, then with SQL Server LocalDB if it is installed. LocalDB talks over named
    pipes, which MXC blocks: record whether the agent's own test run fails while verification (on the host) passes,
    and what the agent is told. The developer needs to know which of their tests the agent cannot run itself.
12. **User secrets.** `dotnet user-secrets` keeps connection strings in `%APPDATA%\Microsoft\UserSecrets`. From an
    agent's command in a job, try to read that folder. If it can be read, add it to the paths denied to the Read
    tool and to MXC, next to `~\.ssh` and the runner's own files, with a test.
13. **A private NuGet feed.** With a feed that needs sign-in in `nuget.config`: setup on the host restores with the
    developer's credentials; the agent's restore sees only the machine's package cache. Record that a package the
    agent adds must be restored by setup, and that setup runs again when a project file changes.
14. **Line endings.** The worktree is checked out with LF. If the project's `.editorconfig` asks for CRLF, see whether
    `dotnet format --verify-no-changes` fails as a check, and what to tell the developer.
15. **Long paths.** Use a solution with deep folders, so that a path under
    `%USERPROFILE%\.runner-next\jobs\<id>\worktree\` passes 260 characters. Restore, build, and the runner's
    clean-up afterwards must work, or say what to set (`git config --system core.longpaths true`, the Windows
    long-path setting).
16. **A usage limit**, if you happen to hit one: the job stops once with `usage_limit` and the agent's own line, and
    Retry after the reset goes on. Do not try to cause one.

## 5. Two jobs at once

1. Start two jobs on the same repo. Both run (`maxActiveJobs` is 2). Their previews want the same port: the second
   says the port is in use and names what holds it as well as Windows allows.
2. Each job's browser check uses its own tab and its own downloads folder.

## 6. The written steps, as the developer will read them

Do this last, in a fresh clone in a new folder, following only what is written, as someone who knows .NET and not
Node.

1. Follow `README.md`, `guide/install.md` and `WINDOWS.md` from nothing to a first job. Fix every step that is
   wrong, missing or written for macOS.
2. Add to `WINDOWS.md` a short **"Quick start for a .NET developer"** at the top: what to install (Node 22, Git for
   Windows, the .NET SDK, the Codex CLI with its real `codex.exe` on PATH, Claude Code signed in), the commands, the
   profile from section 4, how to open the desktop app, and what does not work on Windows yet.
3. Update `guide/install.md` where it says "Not Windows yet" to say what is true on this branch.
4. Run the `set-up-runner-next` skill (`.claude/skills` or `.agents/skills`) on Windows and fix what it gets wrong.
5. Every error the developer can meet names what to do next. Note any that only says what failed.

## 7. When you are done

1. Add a dated section to `WINDOWS.md`, "The desktop app and a .NET API", with: the machine (Windows version, Node,
   .NET SDK, Codex CLI and Claude Code versions), the result of every numbered line above, each bug with the commit
   that fixed it, and a plain list of what still does not work on Windows.
2. `npm run typecheck`, the Windows tests, `npm run windows:check` and `npx vitest run` once more; give the figures.
3. **Delete this file** in the last commit.
4. Tell the person at the machine what you fixed, what is left, and ask whether to push.
