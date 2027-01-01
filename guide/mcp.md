# MCP server

The control plane serves an MCP server at `/mcp` (Streamable HTTP, stateless) with the same tokens as the HTTP
API. Another agent (Claude Code, Codex, a bot) can create jobs, read what they produced and decide the
approvals. A job writes files, runs commands and pushes only through the runner, behind the
approvals. A session (`session_create`) is different: it is your own agent on the runner's computer, with full access.

## Add it

Claude Code:

```bash
claude mcp add --transport http runner-next http://127.0.0.1:4100/mcp --header "Authorization: Bearer rn_u_..."
```

Any client that speaks Streamable HTTP and can send an `Authorization` header works the same way.

## Tools

| Tool | Does |
|---|---|
| `repo_list` | Registered repositories: id, name, path, default branch, environments and each one's apps. |
| `repo_create` | Register a checkout on the runner machine: path, setup, checks, code host. Then add the id to the runner's `repoIds` and restart it. |
| `job_create` | Start a job: `repoId`, and `ticketKey` (a key, or a link to a Jira, Asana, Notion, Linear or GitHub issue) or `ticketText` (the whole task without a ticket, extra notes with one). Optional: `name` (for a job whose ticket has no number, default the next free `TASK-n`), `alsoCovers`, `templateId`, `provider`, `model`, `phaseModels`, `skills`, `autopilot`, `environment`, `baseBranch`, `attachmentIds` (files from `job_upload` without a `jobId`, which every phase's agent reads with the ticket). |
| `job_add_ticket` | At the plan approval, one more ticket for the job: the agent revises the plan to cover it. |
| `models_list` | Each agent and its models, as **New job** offers them. |
| `attention_list` | What waits for you across all jobs, and what ended in the last hour, as the bell shows it. |
| `job_list` | Jobs with status, phase, spend and PR link; filter by status or repo. |
| `job_get` | One job: state (with `prState`: open, merged or abandoned), `allowedActions`, `gateSubject`, `workingCopy` (kept or removed), pending question, plan summary, phase runs. |
| `job_wait` | Wait until a job reaches a status (default: any that needs someone), up to 5 minutes per call. |
| `job_artifact` | The latest `plan`, `review`, `verification`, `ticket`, `implementation_report` or `diff`. |
| `job_activity` | The live transcript after a sequence number. |
| `job_edit_plan` | Save an edited plan as the next revision, without the agent; it waits for approval. Refused with `invalid_plan`. |
| `job_comment_add` | A draft comment on lines of the change (`file`, `startLine`, `endLine`, `quote`, `body`); send it with `sendBackToFix` and `commentIds`. |
| `job_comments` | Comments on the change: your drafts and every comment sent to Fix, with status and the agent's answer. |
| `job_approve`, `job_reject` | Decide the approval the job waits at, bound to `gateSubject` from `job_get`; a stale subject is refused with `stale_subject`. Approving the push approval pushes that commit and opens the PR; the job then waits at the PR approval (`gate: "pr_gate"`). Approving the PR approval marks the job complete (done; its working copy is removed a minute later). It has no reject (`pr_gate_reject`): send changes with `continueJob`, or `cancel`. |
| `job_pause`, `job_resume`, `job_cancel` | Interrupt a running agent; let it continue; end the job. |
| `job_command` | Any other command: `message`, `answer`, `askBack` (`questionId`, `body`: ask about a question before answering it), `retry`, `rewind`, `sendBackToFix`, `updatePlan`, `continueJob`, `configure`, `cancel`, `attach`, `detach`, `previewStart`, `previewStop` (both take `app`, an app of the job's environment; the first app when left out). `skipUiCheck` goes on without a browser check, only while the job needs input with reason `ui_check_by_operator`. `message`, `answer`, `sendBackToFix` and `continueJob` take `attachmentIds` from `job_upload`. `continueJob` is accepted only while the job waits at the PR approval with its pull request open. A `message` on a done or cancelled job is a question answered from the job's record. |
| `job_upload` | Upload a screenshot or text file (`name`, `dataBase64`, optional `type`). With `jobId`, send it with the next command in `attachmentIds`. Without `jobId`, it waits for `job_create`'s `attachmentIds` (up to 12; only you can use it; removed after 24 hours if unused). |
| `job_ui_check_blocked` | For the check session attached to a job waiting with `ui_check_by_operator`: say the check cannot be made, with `reason` (`chrome_not_connected`, `sign_in_needed`, `app_did_not_load`) and a line of `detail`. The job keeps waiting and shows the reason; the session is detached and the job's apps stop. `{type:"attach", purpose:"ui_check"}` through `job_command` starts the apps and the check again. |
| `job_answer_browser_question` | For the Chrome session a phase opened with `ask_browser`: answer its `questionId` from what the page showed, with the `screenshots` Claude in Chrome saved (`save_to_disk`). The session is detached and the phase goes on with the answer. |
| `job_browser_question_blocked` | For that session: say it could not look, with `reason` (`chrome_not_connected`, `sign_in_needed`, `app_did_not_load`) and a line of `detail`. The phase goes on without an answer. |
| `job_submit_ui_check` | Record a browser check: one result per acceptance criterion with what was seen (and the `app` it was checked on, when several run), and screenshots. On a job waiting with `ui_check_by_operator` it completes the browser check phase. |
| `job_message` | Only in a session: a note to a job's agent, with files sent earlier in that session. |
| `session_create` | Start a session: `message`, and optionally `title`, `repoId` or `folder`, `provider`, `model`. It appears on your Sessions page. |
| `session_list`, `session_get` | Your sessions with their status; one session with the last things said. |
| `session_send`, `session_wait`, `session_stop` | Write to a session; wait until it rests and get its reply; stop it. |
| `lesson_list`, `lesson_keep`, `lesson_drop` | Lessons proposed by jobs, running or finished: list them, keep one for later jobs, or drop it. |
| `skill_templates_list` | Skill templates, shipped and from the library. |
| `skill_guide` | How a skill must be written to work inside a runner phase. |
| `skill_save` | Save a skill to the shared library; one that tells the agent to commit, wait for a person, write files outside the code, use outside tools or load other skills is refused with `skill_conflicts` and the fix for each. |
| `skill_template_save` | Group skills into a named template. |
| `mcp_server_list` | The MCP servers the agents reach in a job: the built-in ones, and the added ones with phases, agents, on or off, and who changed them. |
| `mcp_server_save` | Add or replace a server (see below). Refused with `mcp_name_reserved` or `invalid_mcp_server`. |
| `allowed_domain_list` | The domains the agent's sandbox may reach: `shared` (allowed in all repos, with who added each and when) and `repos` (each repo's own list). |
| `allowed_domain_add`, `allowed_domain_remove` | Allow a domain, or stop allowing it, in all repos or in one (`repoId`). Refused with `domain_invalid`, `domain_exists`, `domain_not_found` or `repo_not_found`. Removing from all repos leaves a repo's own entry; `stillAllowedIn` names those repos. See [configuration.md](configuration.md#allowed-domains). |
| `runner_secret_list` | Each runner's secrets by name: status (`set`, `pending`, `not_delivered`), saved or from the runner's environment, and the servers using each. Never a value. |

A refused command comes back as a tool error starting with its code, for example `stale_subject: ...`.

## In a session

An agent in a Runner Next session gets the job and session tools by itself, without a token, and acts as you. Settings,
secrets, connectors, skills and lessons are not among them. Ask in the chat: "approve the plan of ABC-12", "answer it:
use the old column", "open a session in web-app that checks the docs".

- It approves only when you ask for that approval in the chat. That is an instruction to the agent, not a lock.
- A message from another session's agent is marked as such. While a session works on one, it can read jobs and sessions
  and change none: the other tools are refused with `needs_person`, until you write in that session.
- An approval holds for the exact plan or commit the agent read, and the job's **History** names the session.

## A typical flow

1. `repo_list`, then `job_create`.
2. `job_wait`: it returns at the plan approval.
3. `job_artifact kind=plan`; answer decisions through `job_command {type:"message"}` if needed.
4. `job_get` for `gateSubject`, then `job_approve`.
5. `job_wait` again: it returns at the push approval.
6. `job_artifact kind=diff` and `kind=review`; then `job_approve`, or
   `job_command {type:"sendBackToFix", body:"..."}` with what to change; add `commentIds` (from `job_comments`) to
   send your draft comments on lines with it. The agent answers each one in its report.
7. `job_wait` again: after the push it returns at the PR approval (`gate: "pr_gate"`), with the working copy kept.
   For a reviewer's comment: `job_command {type:"continueJob", body:"..."}`. The job runs again from implementation
   on the same branch and pull request and comes back to the PR approval. Once `job.prState` is `merged` or
   `abandoned` it is refused with `pr_closed`: start a new job instead.
8. When the pull request is merged (`job_get` shows `prState`), `job_approve` with `gateSubject` marks the job
   complete. A merge does not complete the job by itself. A question afterwards is
   `job_command {type:"message", body:"..."}`, answered from the job's record.

## Importing a team's skills

Read each `<name>/SKILL.md` in the folder, rewrite it to follow `skill_guide` (keep what the team wants done to
the code, drop what only works in a chat session, such as committing or waiting for a person), save each with
`skill_save`, then group them with `skill_template_save` and set the template in the repositories' profiles.

## Servers the agents can reach

**Settings, Connectors** in the web UI (and `mcp_server_list`) shows what Claude and Codex get in a job and in the chat.
Built in, and not editable: the Runner Next tools (submit the plan or review, ask the operator) in every phase, and
the browser in a browser check. Servers added there or with `mcp_server_save` are off until they pass a test or
someone turns them on; each change is kept as a revision with who made it, shown on the page.

### Connect a service

- **Ready-made.** Jira and Confluence, Azure DevOps, GitHub and Sentry need only what the page asks: the site or
  organisation and a token. Connect sends the token to the runner (as any secret, see below), has the runner start
  the server and read its tools, and saves it turned on. A test that fails saves nothing and says why. Figma is
  listed but cannot be connected: its server takes only a browser sign-in.
- **With the sign-in Settings already has.** When Settings holds the Jira site and token, or the runner holds the
  Azure DevOps or GitHub token saved there, the dialog offers "Use the sign-in from Settings", ticked. Jira and
  GitHub then ask for nothing and Azure DevOps only for the organisation. The connector keeps no token of its own:
  the runner reads the one from Settings at each session, so replacing it in Settings is enough. A new Jira token
  is handed to the runner by itself, and removing it in Settings removes it there. Untick for a different account.
  The token must reach what the connector reads: an Azure DevOps token made for pull requests needs Work Items
  added to read work items.
- **Already set up on this machine.** "Look in Codex and Claude Code" lists the servers set up in the operator's own
  Codex (`codex mcp list`) and Claude Code (`~/.claude.json`) on the runner's machine. Bringing one in copies its
  settings here and its tokens straight into the runner's secrets: no value goes to the control plane or the page.
  One signed in through the browser has no token to copy, and one whose token is written into its command line or
  address is added by hand instead. A secret name the runner already holds with another value is not overwritten.
  Connectors of the Claude account (those added in the Claude app) cannot be copied.
- **Your own.** Add server, with the fields below.

Each connected server has:

- **Access.** Read only gives the agent only the tools the server marks as reading (`readOnlyHint`); a tool the
  server does not mark counts as one that changes something. Read and write gives all of them, and the agent is told
  to change something only when the operator asked or the ticket's work needs it. A read-only server cannot be turned
  on before a test has read its tools.
- **Tools.** The list from its last test, each marked reads or changes, each with a switch. Test reads it again.

The servers ticked for chat are in every chat, at any time: at an approval, after the job ended, and while a phase
runs, since a message sent then goes to that phase's session. So every phase also gets them, as well as its own; at
the plan approval the chat gets those for analysis too. A server set to read and write may change things from the
chat, such as moving a ticket, when you ask it to; one set to read only gets its reading tools alone.

A test, a scan and an import are asked of one runner and wait for it up to 90 seconds; the runner must be running.

### Fields

- `transport`: `stdio` (`command`, `args`), which the agent CLI starts on the runner outside the agent's sandbox, or
  `http` (`url`, `headers`), reached from the runner's machine. Both work with Claude and Codex.
- `env`: names, never values. Each runner takes the value from the secret saved under that name in
  **Settings, This computer**, or else from the variable of that name in its own environment; a saved secret wins. A stdio server
  gets them in its own environment; an http header may use `${NAME}`. The agent, an attached terminal and the
  browser check never get them. A runner with neither stops the phase with `mcp_env_missing`, and the job says
  which: `FIGMA_API_KEY (for figma) is not set on runner my-mac`, with a link to that section. Save the secret
  there, then Retry.
- `phases`: any of `analysis`, `implementation`, `fix` (implementation sent back after verification or review),
  `review` and `discussion` (the chat, at any time; every phase gets these too, since a message sent while it runs
  goes to its session).
- `access`: `read` or `write` (the default). `tools` (from a test: `name`, `changes`) and `toolsOff` (names).
- `providers`: `claude`, `codex`.
- The names `runner-next`, `runner` and `browser` are taken (`mcp_name_reserved`).

The runner reads the list before each phase, as it reads the skill library. A browser check and an attached terminal
do not get added servers.

### Secrets on a runner

A secret is a named value kept on one runner and given only to the added servers that name it. Set it in
**Settings, This computer**: a name and a value in the runner's Secrets section. A second runner needs its own. There is no tool
that sets or reads a value, because a value typed into a chat stays in its transcript; `runner_secret_list` shows
names and status.

- The value is kept on the runner: in the macOS login keychain (service `runner-next:<runner name>`, account = the
  name) or, on Linux, in `<dataDir>/secrets.json` with mode 0600. The control plane keeps the name, the runner, who
  set it and when, never the value.
- On the way there the control plane holds the value in memory for at most 5 minutes, until the runner collects and
  stores it; the row reads "waiting for the runner". A value not collected in time, or held when the control plane
  restarts, is dropped and the row reads "not delivered": type it again. The runner must be running.
- The value travels to the control plane and then to the runner over their HTTP connections; use HTTPS between
  machines you do not control the network of.
- Replace types a new value; Delete removes it from the runner after a confirm that names the servers using it.
- A name the runner has only in its environment is listed as "from the runner's environment", with no buttons.
