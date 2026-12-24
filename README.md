# Runner Next

**Turn a ticket into a reviewed pull request with an AI coding agent, on your own machine, with you approving
the plan and the push.**

<p align="center">
  <img src="guide/images/pipeline.svg" width="100%"
       alt="One job: analysis, plan approval, implementation, verification, an optional browser check, review, push approval and the pull request. Changes go back to implementation.">
</p>

- **You keep the two decisions that matter.** The agent writes a plan and you approve it; the change is checked and
  reviewed, and you approve the exact commit that is pushed.
- **Your machine, your toolchain, your subscription.** The agent works in a git worktree per job, inside an OS
  sandbox, with the build tools and the Claude Code or Codex login you already have. No containers, no API bill.
  DeepSeek, Kimi, Ollama and others can be connected too, project by project.
- **You can step in at any moment.** Message the running agent, change the plan or the model, send the change back
  to fix, or take over its session in a terminal.

The agent never commits or pushes. The runner commits after your checks pass and pushes the commit you approved.

## How it fits together

<p align="center">
  <img src="guide/images/architecture.svg" width="100%"
       alt="The web UI, MCP clients and a terminal send commands to the control plane, which keeps every job as an append-only event log and computes its state with one reducer. A runner on your machine claims jobs, runs the agent in a sandbox, verifies, commits and pushes, and reports what happened. Jira feeds tickets in; pull requests go to GitHub or Azure DevOps and their review comments come back.">
</p>

- **The control plane decides.** Every job is an append-only list of events, and one function, `reduce`, computes
  where it stands. Every change, from the web UI, MCP or a terminal, is one checked command; a command that does not
  fit the job's state is refused with a named error.
- **The runner reports.** It runs on a machine that already builds your projects, connects out to the control
  plane, does the work and reports what happened. It decides nothing about a job's lifecycle.
- **Clients are thin.** The web UI, the MCP server and the terminal send the same commands and read the same state.

[guide/architecture.md](guide/architecture.md) explains how it is built and where to change what.

## What it does

- **From a ticket or by hand.** Paste a link from Jira, Asana, Notion, Linear or GitHub Issues, and the ticket,
  its comments, sub-tasks and files are read; what you add is extra context. Or write the task yourself: no ticket
  tool is needed.
- **A plan you approve.** Analysis writes a plan with acceptance criteria, steps, risks and decisions for you
  to pick. Ask for changes in the chat; the agent revises the plan and you approve the new revision.
- **Your checks decide.** Verification runs the repo's own setup and checks (build, tests, lint) on the
  committed change. A failure goes back to the agent with the output.
- **Review and a browser check.** A fresh agent reviews the diff against the plan. Optionally a headless
  browser check walks the acceptance criteria in the running app, with screenshots.
- **Change it before it goes.** At the push approval, ask the agent about the change, or use
  **Send back to fix** with what to change; the job goes back to implementation with the work kept and the
  review findings attached, then through the checks again.
- **Pull requests on GitHub or Azure DevOps**, with a short description: the ticket link, the summary, the
  checks that passed and the browser check.
- **Review comments come back.** While the pull request is open, its review comments show on the job. Pick the ones
  to fix and send them to the agent; it answers each one, and after the push the runner replies in each thread.
- **Drive it from another agent** through MCP (`/mcp`): create jobs, read plans and diffs, approve.
- **Skills** (working rules for each phase) can be shared in a library and grouped into templates per team.
- **Take over the session**: attach a terminal to the job's agent conversation, from the web page or a shell.

## Quick start

On Windows, start with the [native Windows desktop and .NET quick start](WINDOWS.md#quick-start-for-a-net-developer).
Git for Windows and the Codex CLI are required even for Claude jobs.

Requirements: Node 22, git, a Claude Code login (subscription) or Codex, and on macOS `sandbox-exec` (built in);
on Linux `bwrap` and `socat`.

```bash
git clone <this repo> runner-next && cd runner-next
```

```bash
npm install
```

```bash
npm start
```

`npm start` builds, starts the control plane, the runner and the web UI, and opens the board in your browser,
already signed in. Settings and data go in `~/.runner-next/`. Ctrl-C stops everything; run `npm start` again
after a restart and everything is as you left it. A browser stays signed in; to sign in another one on this
computer, run `npm run open`. [guide/install.md](guide/install.md) has the details, and the manual steps if you want
to run the parts yourself.

**Or let your agent do it.** Open Claude Code or Codex in the cloned folder and ask it to set up Runner Next. Both
find the `set-up-runner-next` skill in this repository, which follows
[guide/agent-setup.md](guide/agent-setup.md): what to check, what to ask you, and in which order.

### Add a project

1. In **Settings, Projects**, add the repository: the path of its checkout on this machine, its default branch, its
   setup commands and the checks that prove a change is good.
2. Put its id in `repoIds` in `~/.runner-next/runner.json`, then Ctrl-C and `npm start` again.
3. Optional, in **Settings**: the ticket tools you use (Jira, Asana, Notion, Linear, GitHub Issues), and `GITHUB_TOKEN` or
   `AZURE_DEVOPS_EXT_PAT` for pull requests. Values typed there go to the keychain, not into a file in the repo.

### From your phone

Install [Tailscale](https://tailscale.com) on the computer and the phone, signed in to the same account, and
serve both ports inside your tailnet:

```bash
tailscale serve --bg --https=5173 http://127.0.0.1:5173
```

```bash
tailscale serve --bg --https=4100 http://127.0.0.1:4100
```

Then sign the phone in with **Settings → Access and links → Sign in another device**. Nothing is exposed to the internet.

### When something is wrong

| You see | Do this |
|---|---|
| `port 4100 is already in use` (or 5173) | Another Runner Next or another app holds the port; stop it and start again. |
| The board asks you to sign in | Run `npm run open` on the computer running Runner Next; it opens the board signed in. |
| A new job never starts | Its repository id is not in `repoIds` in `~/.runner-next/runner.json`. |
| The runner says the agent is not signed in | Settings, Models and sign-in, **Sign in**, or run `claude` once in a terminal. |
| A job is refused because `ANTHROPIC_API_KEY` is set | Unset it, or set `allowApiKey` in the runner config to bill the API. |
| An error with a code | [guide/errors.md](guide/errors.md) says what each code means and what to do. |

## Documentation

| Guide | What it covers |
|---|---|
| [guide/install.md](guide/install.md) | Install and first job, step by step |
| [guide/agent-setup.md](guide/agent-setup.md) | Setup instructions written for an AI agent |
| [guide/configuration.md](guide/configuration.md) | Control plane, runner and repository settings, environment variables |
| [guide/using.md](guide/using.md) | The job page, gates, chat, Send back to fix, terminals, autopilot |
| [guide/mcp.md](guide/mcp.md) | The MCP server and every tool |
| [guide/skills.md](guide/skills.md) | Phase skills, the skill library, templates, writing a skill that works here |
| [guide/phases.md](guide/phases.md) | Each phase: who runs it, how it ends, what a failure does, what holds whatever a skill says |
| [guide/errors.md](guide/errors.md) | Every error code and what to do about it |
| [guide/architecture.md](guide/architecture.md) | How it is built, and where to change what |
| [examples/](examples/) | Example config and environment files |

## Layout

| Path | What it is |
|---|---|
| `packages/core` | Pure TypeScript: templates, events, the reducer, command decisions, allowed actions, repo profile schema. No I/O. |
| `packages/control-plane` | SQLite event store, leases, token auth, operator and runner HTTP APIs, server-sent events, MCP server, Jira, alerts. |
| `packages/providers` | The provider interface, Claude (Agent SDK) and Codex adapters, and a scripted fake for tests. |
| `packages/runner` | The runner daemon: preflight, worktrees, agent phases, verification, previews, browser checks, push. |
| `apps/web` | The web UI (Vite + React). |
| `skills/` | Bundled phase skills. |

## Development

```bash
npm test
```

```bash
npm run typecheck
```

Tests never call a real model; they use the scripted fake provider. See [AGENTS.md](AGENTS.md) for the rules
the codebase follows.

## Found a problem?

Open an issue at <https://github.com/suraj975/runner-next/issues>. Say what you did, what you expected and what happened, with your system (macOS, Linux
or Windows), your Node version, and the error line from the job page or from the window `npm start` runs in. This
repository is public: leave out tokens, passwords, company names and private code.

## License

MIT, see [LICENSE](LICENSE).
