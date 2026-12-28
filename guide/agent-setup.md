# Setting up Runner Next: instructions for an AI agent

You are an AI coding agent and a person has asked you to set up Runner Next for them, in this cloned
repository. Follow these steps in order. Ask the questions marked **Ask** one at a time and wait for the answer.

- Never invent a token, password or URL, and never ask the person to paste one to you. Secrets go in through the
  web UI's Settings page, or into a git-ignored env file the person edits themselves.
- Never print a token back once it is stored, and never commit a file that holds one.
- Start long-running processes where the person can see and stop them, not in the background of your session.

## 1. Check the machine

```bash
node --version
```

```bash
git --version
```

```bash
claude --version; codex --version
```

- Node must be 22 or newer. If it is not, **ask** whether to install Node 22 (for example with nvm) or use one
  already installed.
- At least one of `claude` (signed in with a Claude subscription) or `codex` must be installed. **Ask** which one
  jobs should use. If `ANTHROPIC_API_KEY` is set in their shell, tell them jobs are refused while it is set unless
  `allowApiKey` is on in the runner config, and ask which they want.
- Linux only: check `bwrap --version` and `socat -V`, and ask before installing them.
- Windows only: use Git for Windows and Node 22. Check `codex.cmd --version` or `codex.exe --version` even for
  Claude jobs. MXC requires the native Codex binary. The runner can find it alongside a standard global npm
  installation. For .NET, check `dotnet --version` inside the target repo so its SDK pin applies.
- Ports 4100 (control plane) and 5173 (web UI) must be free.

## 2. Install and start

On Windows use `npm.cmd ci`, then `npm.cmd run windows:check`. If any checks fail, resolve them before running
jobs. For the desktop app use `npm.cmd run desktop` and click **Start Runner Next** if offered. For a server
in the foreground use `npm.cmd start`. Skip the next two command blocks. See the
[Windows guide](../WINDOWS.md#quick-start-for-a-net-developer) for a local .NET profile.

```bash
npm install
```

```bash
npm start
```

The first start builds, writes its settings to `~/.runner-next/` (or `$RUNNER_NEXT_HOME`), makes the runner's
token and opens the board in the browser, already signed in. **Ctrl-C** stops everything; `npm start` again after
a restart carries on where it left off. If the browser did not open, the start message prints the sign-in link.

Whenever the board shows **Sign in to Runner Next** (a new browser, the login service, or a link more than ten
minutes old), run this yourself in the clone while Runner Next is running; it opens the board signed in:

```bash
npm run open
```

It is safe to run as often as needed: each code works once, for ten minutes, and only from this computer. Never ask
the person for a token to sign the board in.

## 3. Add a project

**Ask** which repository jobs should work on. It must be checked out on this machine. Read its README, build
files and CI config to propose:

- the absolute path of the checkout and its default branch,
- the setup commands (installing dependencies),
- the checks that prove a change is good (build, tests, lint, type check).

Confirm them with the person, then have them add the project in **Settings, Projects** (or use the MCP tool
`repo_create`). Add its id to `repoIds` in `~/.runner-next/runner.json`, then stop and start again with
`npm start`. The runner only takes jobs for the ids listed there.

## 4. Connections (optional)

All of these are in **Settings**; the person types the values there, not into this conversation.

- **Tickets:** **ask** where their tickets are. Jira Cloud, Asana, Notion, Linear and GitHub Issues connect under
  **Ticket tools**; each row says what it needs and links to where the token is made. Anything else, or nothing: skip
  this, and they write each task on New job.
- **Pull requests:** **ask** whether approved changes go to GitHub, Azure DevOps or stay as local branches. For
  GitHub or Azure DevOps, set the code host in the project's profile and save `GITHUB_TOKEN` or
  `AZURE_DEVOPS_EXT_PAT` under **Code host**.
- **Browser check login:** if the app needs a login for the browser check, save `PREVIEW_LOGIN_EMAIL` and
  `PREVIEW_LOGIN_PASSWORD` there, for a test account only.

Values saved in Settings are stored in the machine's keychain (or a file readable only by the person) and win
over the env files. The env files (`control-plane.env`, `runner.env`, from `examples/`) are the other way. Never
open an env file to check it: `npm run env:check` says which names are set and shows no value.

## 5. A first job

In **Settings, Models and sign-in**, the agent they chose must show "Signed in" with the account they expect; if not, its **Sign in** button runs the
login. Suggest a small first job (a typo, a one-line test) and walk the person through **Plan approval** and
**Push approval**. [using.md](using.md) explains each screen.

## 6. Drive it from an agent (optional)

**Ask** whether they want to drive Runner Next from Claude Code or another MCP client. If yes, have them make a
token and run the second command themselves, so the token stays out of your transcript:

```bash
node packages/control-plane/dist/main.js --config ~/.runner-next/control-plane.json create-token user <their-name>
```

```bash
claude mcp add --transport http runner-next http://127.0.0.1:4100/mcp --header "Authorization: Bearer <user token>"
```

[mcp.md](mcp.md) lists the tools.

## 7. From a phone (optional)

**Ask** whether they want the board on their phone. Runner Next listens only on this machine, so the simplest way
is [Tailscale](https://tailscale.com): install it on the machine and the phone and sign in to the same account
on both, then serve both ports inside their tailnet:

```bash
tailscale serve --bg --https=5173 http://127.0.0.1:5173
```

```bash
tailscale serve --bg --https=4100 http://127.0.0.1:4100
```

On the phone, open `https://<machine>.<tailnet>.ts.net:5173`. To sign it in, use **Settings → Access and links → Sign in another
device** on the computer and open the link it makes on the phone. Nothing is exposed to the internet.

## Done

Tell the person: where the settings and data are (`~/.runner-next/`), how to start and stop (`npm start`,
Ctrl-C), which projects are added with which checks, and what is still optional (ticket tools, pull requests, MCP, the
phone).
