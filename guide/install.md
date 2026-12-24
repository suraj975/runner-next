# Install and run your first job

Everything below runs on one machine. The control plane and the runner can also run on different machines; the
runner only needs to reach the control plane's URL.

## 0. Requirements

- **Node 22** and **git**.
- **An agent login.** Claude Code with a Claude subscription (`claude` on your PATH, signed in), or Codex
  (`codex` on your PATH). The runner refuses to start a job when `ANTHROPIC_API_KEY` is set, unless you allow it
  (`allowApiKey`), so a subscription is not silently billed as API use.
- **A sandbox tool.** macOS has `sandbox-exec`. On Linux install `bwrap` (bubblewrap) and `socat`.
- **The repositories you want to work on**, checked out on the runner machine, with their toolchains installed
  (the runner runs your own setup and test commands).

## The short way: `npm start`

```bash
npm install
```

```bash
npm start
```

- **First start:** it checks Node and git, builds, writes `~/.runner-next/control-plane.json` and
  `~/.runner-next/runner.json` (readable only by you), and makes the runner's token. Set `RUNNER_NEXT_HOME` to use
  another folder.
- **Every start:** it starts the control plane (port 4100), the runner and the web UI (port 5173), and opens a
  one-time link that signs this browser in. A browser already signed in keeps its sign-in and the link goes
  unused. A link works once, for ten minutes.
- **Sign in again:** a browser stays signed in. A new browser, profile or private window signs in with
  `npm run open`, on this computer, while Runner Next runs: it opens the board signed in. The board always moves
  itself to `http://127.0.0.1:5173`, so `localhost:5173` shares the same sign-in.
- **Secrets** (Jira, GitHub, Azure DevOps, the test login) go in `control-plane.env` and `runner.env` at the repo
  root, from the examples in `examples/`; `npm start` passes them on when the files exist. `npm run env:check`
  says which are set, without showing a value.
- **Another device:** Settings, Access and links, then Sign in another device, makes a link for it.
- **Ctrl-C** stops all three. Closing the lid pauses them and they carry on when the machine wakes; after a
  restart, run `npm start` again. Jobs, history and sign-ins are kept: a job belongs to its repository, and its
  history records your name, not a token.
- **A repository:** add it in Settings, under Projects, then put its id in `repoIds` in `~/.runner-next/runner.json` and
  start again.

### Start it at login

```bash
npm run service -- install
```

- **What it does:** Runner Next starts now and at every login, with no terminal, and restarts if it stops with an
  error. Its output goes to `~/.runner-next/logs/service.log`. It opens no browser: a browser already signed in stays
  signed in, and `npm run open` signs in another one on this computer.
- **Already running in a terminal?** Stop that first. The service retries every 30 seconds until ports 4100 and 5173
  are free.
- **Set up the manual way?** Pass your files: `npm run service -- install --config <control plane config>
  --runner-config <runner config>`.
- **PATH:** the service keeps the PATH from when you installed it, so git, the agent CLIs and pnpm are found. Install
  again after changing it.
- **Board slow while the machine is busy?** On macOS a service installed by an older copy runs below
  your apps and waits its turn. Run `npm run service -- install` again.
- `npm run service -- status` says whether it is running; `npm run service -- uninstall` stops it and removes it.
- **Platforms:** macOS (a launchd agent), Linux (a systemd user unit) and Windows (a Task Scheduler task at logon).
  On Windows use `npm.cmd run service -- status` to check it. The task starts the servers. Open Electron separately.

### Open the board as an app

In Chrome or Edge, open the board, then the install icon at the right end of the address bar (or the menu, Cast,
save and share, Install page as app). Runner Next then has its own window and its own icon in the Dock or taskbar.
Install it from the address you use, `http://127.0.0.1:5173` with `npm start`: the app shares that address's
sign-in. In Safari: File, Add to Dock.

### The desktop app

```sh
npm run desktop
```

opens Runner Next in its own window, signed in, with the number of jobs waiting for you on the Dock or the tray. It
is the same board; the server stays what `npm start` or the login service runs. If nothing is running, the window
offers **Start Runner Next** and starts it with the Node 22 it finds (the one that last ran it, your `PATH`, nvm,
then the usual install folders; of those, the one the installed modules were built for); quitting the app leaves
it running.

Its icon is two white arrows on a blue tile. Closing the window does not quit the app: on macOS it stays in the Dock
and the menu bar, on Windows and Linux in the tray by the clock, where Windows may keep it under the `^` arrow. Click
the icon to bring the window back, or run `npm run desktop` again; **Quit** is in the icon's menu.

The app has a second window, the **App browser**: a browser with tabs and its own sign-ins, kept in
`~/.runner-next/desktop/app-browser`. While the app is open, a check "In my Chrome" and an agent's question about a
page run in a tab there, not in your Chrome, so they need no Chrome extension and no Claude sign-in in Chrome. Sign
in to your UAT there once. See [Preview and browser checks](using.md#preview-and-browser-checks).

On Windows, follow the [desktop quick start](../WINDOWS.md#quick-start-for-a-net-developer) and run
`npm.cmd run desktop` in PowerShell. The source app has been tested on Windows 11 and macOS. It runs from the
repository, and `runner-next://job/<id>` links, which open a job in the app, wait for the installer on macOS and
Linux.

The rest of this page is the manual way, for running the parts yourself or on separate machines.

## 1. Build

```bash
npm install
```

```bash
npm run build
```

## 2. Start the control plane

Create `runner-next.config.json` in the repo root (it is git-ignored). `dataDir` must be an absolute path; the
SQLite database lives there.

```bash
echo "{\"dataDir\": \"$PWD/data\"}" > runner-next.config.json
```

Create a user token for yourself and a runner token for this machine. Each is printed once; only its hash is
stored.

```bash
node packages/control-plane/dist/main.js --config runner-next.config.json create-token user me
```

```bash
node packages/control-plane/dist/main.js --config runner-next.config.json create-token runner my-machine
```

Keep both somewhere safe (a password manager). Start the control plane:

```bash
node packages/control-plane/dist/main.js --config runner-next.config.json
```

`curl localhost:4100/healthz` returns `{"ok":true}`. Secrets for the control plane (the Jira token, alert
webhooks) go in an env file passed with `--env-file`, see [configuration.md](configuration.md).

## 3. Register a repository

A repository's profile lives in the control plane, never in the repository. The quickest way is the web UI's
**Settings, Projects** (step 5). With the API:

```bash
curl -s -X POST localhost:4100/repos -H "authorization: Bearer $USER_TOKEN" -H 'content-type: application/json' -d '{"id":"my-app","name":"My app","profile":{"path":"/home/me/src/my-app","defaultBase":"main","setup":["npm ci"],"verify":[{"name":"test","command":"npm test"}]}}'
```

- `path`: the checkout on the runner machine.
- `setup`: commands run once per job before the checks (installs).
- `verify`: the checks that must pass before a push; at least one.

Every other key is optional; [configuration.md](configuration.md) lists them (environments for a preview,
pull requests, network allow-list, skills, and more).

## 4. Start a runner

Create `runner.config.json` (git-ignored) with the runner token and the repository ids this runner serves:

```json
{
  "controlPlaneUrl": "http://127.0.0.1:4100",
  "token": "rn_r_...",
  "name": "my-machine",
  "dataDir": "/home/me/.runner-next",
  "repoIds": ["my-app"]
}
```

Secrets for the runner go in `runner.env` (git-ignored, `chmod 600`); see
[examples/runner.env.example](../examples/runner.env.example). Start it:

```bash
node --env-file=runner.env packages/runner/dist/main.js --config runner.config.json
```

The runner says which repositories it polls for. It works in `<dataDir>/jobs/<jobId>/worktree` on a branch
`runner/<ticket>-<id>`, and stops cleanly on Ctrl-C.

To use Codex as well, add `"providers": {"claude": true, "codex": true}` and restart the runner. Other makers' models
(DeepSeek, Kimi, Ollama and more) are connected later in the browser, under Settings, Models and sign-in.

## 5. Open the web UI

```bash
npm run dev -w apps/web
```

Open http://localhost:5173 and enter the control plane URL (`http://127.0.0.1:4100`) and your user token. The
**Settings, Models and sign-in** shows whether Claude and Codex are signed in on each runner, with a **Sign in** button that
runs the agent's own login there.

To open the UI from another device on your network, start the control plane with `"host": "0.0.0.0"` in its
config and run the UI with `--host 0.0.0.0`. Anyone with a user token can do everything you can.

## 6. Your first job

On **New job**: write what needs to be done, or start with a ticket's key or link once its tool is
connected; pick the project and press **Start job**. The job runs analysis and stops at
**Plan approval**. Read the plan, answer its decisions, approve. It then implements, runs your checks, reviews,
and stops at **Push approval**. Approve, and the runner commits and pushes (or, with the default `local` code
host, keeps the branch in your checkout).

[using.md](using.md) explains the job page; [configuration.md](configuration.md) explains ticket tools and pull requests.

If something does not work, open an issue at <https://github.com/suraj975/runner-next/issues> with what you did, what happened, your system and Node
version, and the error line. The repository is public: leave out tokens, passwords, company names and private code.

## Optional

- **Ticket tools**: start jobs from Jira, Asana, Notion, Linear or GitHub Issues. See configuration.md, "Ticket tools".
- **Pull requests** on GitHub or Azure DevOps: set `codeHost` in the repo profile and a token in `runner.env`.
- **MCP**: let another agent create and approve jobs. See [mcp.md](mcp.md).
- **Alerts** to Slack or any webhook when a job needs you.
