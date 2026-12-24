# Configuration

Three places hold settings, and secrets are never in any of them: they are read from environment files, or, for an
added MCP server, saved on a runner from Settings, under This computer.

| Where | File | Holds |
|---|---|---|
| Control plane | `runner-next.config.json` | data folder, address, Jira, alerts |
| Runner | `runner.config.json` | control plane URL, runner token, repositories it serves, agents |
| Each repository | its profile, stored in the control plane (Settings, Projects, `PUT /repos/:id`) | path, checks, environments, pull requests, skills |
| Secrets | `control-plane.env`, `runner.env` (`--env-file`) | Jira token, alert webhooks, code-host tokens, test logins |
| An added MCP server's secrets | each runner's own store, set in Settings, This computer | tokens the server needs (Figma, Azure DevOps); `runner.env` still works |

Examples: [../examples](../examples).

## Control plane: `runner-next.config.json`

| Key | Default | Meaning |
|---|---|---|
| `dataDir` | required | Absolute path; the SQLite database lives here. |
| `port` | `4100` | HTTP port. |
| `host` | `127.0.0.1` | `0.0.0.0` makes the API reachable from your network. |
| `leaseTtlSeconds` | `90` | How long a runner holds a job without renewing. |
| `jira` | none | See "Jira". |
| `alerts` | none | See "Alerts". |

There is no retention setting: a job's working copy is removed one minute after the job is done or cancelled (the
runner looks every minute), and a job waiting at PR approval keeps its copy until you mark it complete or cancel
it. The job's record (plan, chat, changes, evidence, timeline) and its branch are kept. The key
`worktreeRetentionDays` is gone; a config file that still sets it is refused by name, so delete the line.

Tokens: `node packages/control-plane/dist/main.js --config runner-next.config.json create-token user|runner <name>`.
Every route needs a token; the actor of every action comes from it.

### Ticket tools

A job can start from a ticket in Jira, Asana, Notion, Linear or GitHub Issues. Connect the ones you use in
**Settings, Ticket tools**; several at once is fine.

| Tool | What it needs | Name of the job |
|---|---|---|
| Asana | a personal access token | the next free `TASK-n` |
| Notion | a connection's token, and each page or database shared with that connection (••• → Connections); let it read comments to have them too | the next free `TASK-n` |
| Linear | a personal API key | the issue's key, such as `ENG-12` |
| GitHub Issues | a token that can read issues in the repository | `GH-12` |
| Jira | site, email and API token; see "Jira" | the ticket's key |

A token is saved only after the tool accepts it, in the control plane's own secret store (the macOS keychain;
`<dataDir>/secrets.json`, mode 0600, elsewhere). It is sent to its own tool and nowhere else. Tickets are only read:
nothing is written to any tool. The title, text, comments, parent, sub-tasks and files the tool keeps are read; a
picture kept on another site stays a link in the text.

These connections are for the ticket a job starts from. What an agent may look up while it works is set in
**Settings, Connectors**, and the token for pull requests is the runner's.

### Jira

```json
"jira": { "baseUrl": "https://example.atlassian.net", "email": "bot@example.com", "fields": { "acceptanceCriteria": "customfield_10100" } }
```

Or set Jira in **Settings, Ticket tools**, with no file to edit and no restart: the site and email, and the API
token. A `jira` section in this file wins for the site and email, and the card then shows them without letting you
change them. The token saved in Settings is kept in the control plane's own secret store (the macOS keychain;
`<dataDir>/secrets.json`, mode 0600, elsewhere), never in the database, and wins over `JIRA_API_TOKEN` in
`control-plane.env`. Until a site and a token are both set, Jira is not connected. **Test** asks Jira who the token
belongs to. `fields` names your site's custom fields, in this file only: `acceptanceCriteria` and `featureType` are
read only when set.

A job with a Jira key fetches the ticket, its acceptance criteria, comments, parent (with the parent's own
acceptance criteria and comments), siblings or children, the names of linked tickets and
attachments (images and text files, at most 12). A description given with the key is added as notes. A key
Jira does not have is a manual task: its description is the task and is required. A failed fetch creates no
job and returns a named code (`ticket_not_found`, `tracker_unauthorized`, `tracker_unreachable`,
`tracker_error`).

### Alerts

```json
"alerts": {
  "uiUrl": "http://my-machine.local:5173",
  "targets": [
    { "type": "slack", "webhookEnv": "SLACK_WEBHOOK_URL", "on": ["needs_you", "failed"] },
    { "type": "webhook", "urlEnv": "ALERT_URL", "on": ["needs_you", "failed", "done"] }
  ]
}
```

`needs_you`: a gate or a question; `failed`: the job stopped for you; `done`. Each secret is read from the
named environment variable; a missing one stops the control plane at start. A failing target never affects a
job.

These alerts go to one place for everyone and are set in this file. Each user's own notifications (the bell,
system notifications, a message to their own Slack or Teams webhook) need no configuration here: see "When a job
needs you" in [using.md](using.md). A user's webhook address is kept in the login keychain of the control plane's
user on macOS (service `runner-next:control-plane`) and in `<dataDir>/secrets.json`, mode 0600, elsewhere.

## Runner: `runner.config.json`

| Key | Default | Meaning |
|---|---|---|
| `controlPlaneUrl` | required | For example `http://127.0.0.1:4100`. |
| `token` | required | A runner token. |
| `name` | required | Shown in Settings, under This computer. |
| `dataDir` | required | Absolute; job worktrees, transcripts, the runner's own Codex home. |
| `repoIds` | required | Repository ids this runner serves. Restart the runner after changing it. |
| `providers` | `{"claude": true, "codex": false}` | Which agents this runner may run. |
| `maxActiveJobs` | `2` | Jobs running at once. |
| `pollSeconds` | `2` | |
| `stallMinutes` | `15` | A silent agent turn gets one nudge, then the phase stops as stalled. `0` turns it off. |
| `allowApiKey` | `false` | Allow jobs while `ANTHROPIC_API_KEY` is set. |
| `skillsDir` | none | A folder of `<name>/SKILL.md` that adds to or overrides the bundled skills. |

### `runner.env`

Keep it `chmod 600`. Every variable below is removed from the agent's environment, and an agent's commands and
file tools are refused this file and `control-plane.env`.

To see which are set without showing a value, run `npm run env:check`. It prints each name as `set`, `empty`,
`placeholder` or `not set`. `npm run env:check -- AZURE_DEVOPS_EXT_PAT` also fails unless that name is set. An
agent helping with setup uses this and does not open the file.

| Variable | For |
|---|---|
| `CLAUDE_CODE_OAUTH_TOKEN` | A long-lived Claude subscription token (`claude setup-token`), so the runner keeps working after the interactive login expires. Without it the machine's `claude` login is used. |
| `GITHUB_TOKEN` or `GH_TOKEN` | Pull requests on GitHub (otherwise `gh auth token` if `gh` is signed in). |
| `AZURE_DEVOPS_EXT_PAT` | Pull requests on Azure DevOps; Code read and write. It can also authenticate a private Azure Artifacts feed in `setup` (see "Private packages"). |
| `PREVIEW_LOGIN_EMAIL`, `PREVIEW_LOGIN_PASSWORD` | A test login for the browser check; only the browser-check session gets them, and only by name. |
| Variables an added MCP server names | Optional here: save them as secrets in Settings, under This computer, instead, with no file to edit and no restart. A variable set here still works; a saved secret of the same name wins. Either way the runner copies it into that server only, never into the agent's environment (see [MCP server](mcp.md#secrets-on-a-runner)). |

A secret saved in Settings is not in this file. On macOS it is in the login keychain of the user the runner
runs as (service `runner-next:<runner name>`), which must be unlocked; on Linux it is in `<dataDir>/secrets.json`,
mode 0600. Added MCP servers read these, and so does the runner for `GITHUB_TOKEN`, `AZURE_DEVOPS_EXT_PAT`,
`PREVIEW_LOGIN_EMAIL` and `PREVIEW_LOGIN_PASSWORD`, which **Settings, Code host** sets for a runner. A saved
value wins over the same name in this file.

Two control planes on one Mac share the keychain entry for the control plane's secrets (service
`runner-next:control-plane`), so a Jira token saved in one is seen by the other.

## Repository profile

| Key | Default | Meaning |
|---|---|---|
| `path` | required | Absolute path of the checkout on the runner machine. |
| `defaultBase` | `main` | Branch jobs start from and pull requests target. A job can name another. |
| `verify` | required | `[{ "name", "command" }]`: the checks that must pass before a push. |
| `setup` | `[]` | Commands run once per job before the checks (installs). |
| `preflight` | `[]` | `[{ "name", "command", "expect" }]`: machine checks before any agent turn (tool versions). |
| `environments` | `[]` | `[{ "name", "browserCheck", "apps": [{ "name", "command", "port", "path", "startTimeoutSeconds", "changedPaths" }], "sites": [{ "name", "url", "signIn" }] }]`: one environment per backend (UAT, Dev), with the apps that run against it for a preview and the browser check. `browserCheck` is `automatic` (the default: the `ui_check` phase runs in a headless browser) or `operator` (no headless browser: the job waits for you to check it in your own Chrome, for a backend whose sign-in the headless browser cannot reach). `sites` (at most 10) are where the environment already runs, such as the UAT admin at `https://uat-admin.example.com`, so a ticket need not repeat the address: every phase is told them, a job's commands may fetch a site without `signIn` as if its host were an allowed domain, and the agent looks at the others with `ask_browser` in your Chrome. A site address is https with no user or password in it. An environment needs at least one app or one site; app names and ports are unique in it. `path` defaults to `/`, `startTimeoutSeconds` to 120. `changedPaths` lists repo path prefixes (`apps/admin-portal/`): a job that changed a file under one touches that app, and the browser check starts the touched apps (the first app when none match). |
| `defaultEnvironment` | first | |
| `codeHost` | `{"type": "local"}` | `local`, `github` or `azure-devops`; `remote` defaults to the checkout's `origin` (HTTPS only). |
| `pullRequest.titleFormat` | `{key}: {summary}` | The PR title from the ticket key and the Jira summary (the plan summary's first sentence when the ticket has none), for repos whose PR checks want another form (for example `{key} {summary}` or `[{key}] {summary}`). |
| `network.allowedDomains` | `[]` | This repo's own domains the agent's commands may reach (package registries, internal APIs), added to the domains allowed in all repos. Each is a host name with a dot (`pkgs.dev.azure.com`) or a wildcard under one name (`*.example.com`): no scheme, path, port, IP address or `localhost`. Change them on the Settings page; see [Allowed domains](#allowed-domains). |
| `sandbox.excludedCommands` | `[]` | Commands that run outside the sandbox. |
| `dependencyDirs` | none | `{"paths": ["node_modules"], "mode": "clone"}` brings git-ignored folders from the checkout into each worktree; `clone` is a private copy-on-write copy. |
| `forbiddenPaths` | `.claude/`, `.codex/`, `.agents/` | A job that changes these is refused. |
| `trustedPaths` | `[]` | Paths whose change means a person must approve the push, even on autopilot. CI files always count. |
| `reviewGuidelines` | `REVIEW.md` | Read by the reviewer at the job's base commit. |
| `instructionFiles` | `CLAUDE.md`, `AGENTS.md` | Given to the agent as project instructions; the runner's rules win. |
| `repoSkills` | `[]` | The repository's own `.claude/skills/<name>` to use, with their phases. |
| `skillTemplate` | `starter` | The set of skills jobs on this repo use; see [skills.md](skills.md). |
| `skillSwitches` | `{}` | Skills switched on or off for every job on this repo. |
| `defaultTemplate` | none | The pipeline New job picks for this repo, and the one a job gets when it names none (`standard`, `standard-ui` or `quick`). Without it: `standard`. |
| `browserCheck.tool` | `playwright` | The browser the unattended check drives: `playwright` (Playwright MCP) or `chrome-devtools` (Chrome DevTools MCP, which also lets the check read the page's console and network requests and report errors behind a criterion). Both run headless in a throwaway profile, open only the preview's origin, save screenshots only in the job's folder, and get the test login from a secrets file, never the agent's environment. `chrome-devtools` needs Chrome 149 or later for the browser itself to block other origins; the runner also refuses opening them. |
| `browserCheck.onFail` | `report` | What a failed criterion in the unattended check does. `report`: it is shown at the push approval. `fix`: the job goes to Fix by itself, with the failures. |
| `browserCheck.maxFixRounds` | `2` | With `fix`, how many times (1 to 5) per job. After that the job goes on to review and the push approval with the failures shown. |

### Pipelines

| Template | Phases |
|---|---|
| `standard` | analysis, plan approval, implementation, verification, review, push approval, push |
| `standard-ui` | standard plus a headless browser check after verification; needs an environment |
| `quick` | implementation, verification, push approval, push |

### Checks get the job's start commit

Every `setup` and `verify` command runs with `RUNNER_BASE_COMMIT` set, so a check can cover only what the job
changed, for example:

```bash
files=$(git diff --name-only --diff-filter=d "$RUNNER_BASE_COMMIT" -- '*.cs'); [ -z "$files" ] || dotnet format whitespace --verify-no-changes --include $files
```

For a JavaScript or TypeScript monorepo, the changed-files check does this for lint, types and tests. These four
`verify` commands suit a pnpm monorepo with an app per folder:

```bash
node <runner-next>/packages/runner/dist/changed-check.js lint    # the repo's ESLint on the changed files
node <runner-next>/packages/runner/dist/changed-check.js types   # tsc for each app touched; fails only on errors in changed files
node <runner-next>/packages/runner/dist/changed-check.js test    # Jest --findRelatedTests on the changed files, per app
pnpm build:dev:all:pr                                            # the repo's PR build, in full
```

Old lint and type errors in files the job did not change do not fail a job; `types` prints how many it ignored. An
app is the nearest folder above a changed file with a `tsconfig.json` (for `types`) or a `jest.config.ts`/`.js`
(for `test`); a file with neither is listed and skipped. When nothing of a kind changed, the check passes with "no
changed files". The tool comes from the lockfile (`pnpm exec`, `yarn`, `npm exec`); `--ext .ts,.tsx` changes the
extensions and `--base <commit>` overrides `RUNNER_BASE_COMMIT`.

### Tests that fail on this machine before any change

When a repository's suite has failures that have nothing to do with the job (tests written for another OS, a
database the machine does not have), wrap the test command with the known-failures check. It fails only on a
failing test that is not on the list:

```bash
node <runner-next>/packages/runner/dist/known-failures.js --known ~/.runner-next/known-failures/my-api.txt -- 'dotnet test --logger "trx;LogFileName=$TRX"'
```

Record the list once on a clean checkout with `--record`. It needs a test command that writes a TRX file to
`$TRX`.

### Private packages

A `setup` command can use a package feed that needs a token, without the token reaching the agent: keep the
feed's config outside the repository and read the token from the runner's environment. For NuGet, a config in
`~/.runner-next/nuget/NuGet.Config` with `<add key="ClearTextPassword" value="%AZURE_DEVOPS_EXT_PAT%" />`, and
`dotnet restore --configfile ~/.runner-next/nuget/NuGet.Config` in `setup`.

`setup` and `verify` commands get `GITHUB_TOKEN` and `AZURE_DEVOPS_EXT_PAT` whether they are in `runner.env` or saved
in **Settings, Code host**; a saved value wins, and a change is used from the next verification. The test logins
are not passed to them.

### Allowed domains

The commands an agent runs are sandboxed and reach only the allowed domains: the ones allowed in all repos and
the repo's own `network.allowedDomains`, together. Anything else is refused. The list does not cover web search or
MCP servers.

Change the list in **Settings, Access and links** (or with the `allowed_domain_*` tools, see [mcp.md](mcp.md)):

- **Add** a domain to all repos, or to one repo. A domain for one repo is saved in that repo's profile as a new
  revision; the JSON view of the project still edits the same list. Settings, Projects shows what each repo ends
  up with.
- A domain is a host name with a dot, or `*.` and such a name. A scheme, a path, a port, a bare `*`, `*.com`, an IP
  address and `localhost` are refused with `domain_invalid` and what to type instead; one already allowed there or
  in all repos with `domain_exists`.
- `*.example.com` allows the sites under `example.com`. For the name itself add `example.com` as well. (A Codex
  job reaches the name itself with the wildcard alone, because the runner gives Codex the wildcard as
  `**.example.com`.)
- A wildcard, and a site anyone can upload to (a code host, a paste or file-sharing site), asks first: an agent
  could send code from the working copy there.
- **Remove** asks first and names the repos affected. Removing a domain from all repos leaves a repo's own entry.
- A change needs no restart. A job gets the list as it is when its next phase, chat turn or terminal starts; a
  phase that is running keeps the list it started with.

Codex jobs get the same list through Codex's network proxy, on macOS only. With no allowed domain a Codex job has
no network. Each time a runner starts it asks Codex, without a model, to fetch from a host on a list and from one
that is not, both on the runner machine; unless the first is reached and the second refused, Codex jobs on that
runner run with the network off and Settings, Models and sign-in says why. On Linux they always run with the network off.

### Databases and other services

Agent sessions get the runner's environment without the secrets listed above, and reach only the
[allowed domains](#allowed-domains). A test database the agent should use needs its host name among them and its
connection string in `runner.env`. Use a disposable database only: the agent can read and write whatever that
login allows.
