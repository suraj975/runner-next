# Error codes

Every refused request answers with a named code and a message that says what was wrong: `{"code": "...",
"message": "..."}`. The web UI shows the message; scripts and other agents can act on the code. A test keeps this list
in step with the codes in the control plane and core, so a new code needs a line here.

## Signing in and access

| Code | What to do |
|---|---|
| `unauthorized` | Sign in again: the token is missing, wrong or revoked. `npm start` opens a sign-in link. |
| `forbidden` | Use the right kind of token: a runner token cannot use the operator's routes, and the other way round. |
| `needs_person` | The message a session works on came from another session, so its agent may read jobs and sessions but change none. Ask for it yourself in that session's chat. |
| `out_of_scope` | A browser-check session may act only on its own job. |
| `sign_in_code_invalid` | The link was not made by this Runner Next. Start it again, or make a link in Settings. |
| `sign_in_code_used` | A sign-in link works once. Make a new one. |
| `sign_in_code_expired` | A sign-in link lasts ten minutes. Make a new one. |

## Jobs and commands

| Code | What to do |
|---|---|
| `job_not_found` | Check the job id. |
| `job_terminal` | The job is done or cancelled; start a new one. |
| `not_allowed_in_status` | The command does not fit where the job is now; the job page shows the commands it allows. |
| `stale_phase_run` | Nothing to do: a report arrived for a phase run that has already ended. |
| `invalid_plan` | Fix the plan the message names, then submit it again. |
| `invalid_request` | Fix the field the message names. |
| `task_missing` | The job has nothing to do. Give a ticket link or key from a connected tool, or say what to do in the description. |
| `unknown_ticket_link` | The link is not to one ticket in Jira, Asana, Notion, Linear or GitHub Issues, or it is to another Jira site. For another tool, paste the ticket's text as the task. |
| `ticket_tool_not_connected` | Connect the tool the message names, in Settings under Ticket tools. |
| `ticket_tool_ambiguous` | Jira and Linear are both connected and either could have that key. Give the ticket's link, or say which in `tool`. |
| `also_covers_needs_jira` | More tickets are read from their tool. Connect Jira or Linear in Settings, give a link, or put the other tickets' text in the description. |
| `unknown_repo` | Register the repository first, in Settings, under Projects. |
| `ticket_already_in_job` | That ticket is already the job's own or among the tickets it also covers. |
| `look_settled_nothing` | That look in Chrome checked none of the browser check's criteria, so there is nothing to add to the evidence. |
| `ticket_not_found` | Check the link or key, and that the token may see that ticket: a tool says the same for one that is not there and one it may not show. For a task without a ticket, leave the key out and add a description. |
| `session_file_too_large` | Nothing to do on the page: a session keeps files up to 2 MB. A bigger one stays in the session's folder on the runner, and the chat says where. |
| `unknown_environment` | Use one of the environments the message lists, or add it to the repo's profile. |
| `artifact_not_found` | The artifact id is wrong, or belongs to another job. |
| `file_not_found` | The file is not part of that artifact. |
| `comment_not_found` | The comment was deleted, or belongs to another job. |
| `comment_not_draft` | A comment already sent cannot be changed. |
| `invalid_comment` | Fix the part of the comment the message names. |

## Attachments and uploads

| Code | What to do |
|---|---|
| `attachment_type` | Send a PNG, JPEG, GIF or WebP image, or a text file. |
| `attachment_not_found` | The attachment is not one of this job's. |
| `too_many_tickets` | A job covers at most five tickets besides its own; start another job for the rest. |
| `too_many_attachments` | Send fewer files with one message. |
| `upload_not_found` | The upload expired or was used; upload the file again. |

## Previews

| Code | What to do |
|---|---|
| `preview_not_configured` | Add an environment with the app to run to the repo's profile. |
| `preview_app_unknown` | Use an app named in the repo's environment. |

## Repositories, runners and agents

| Code | What to do |
|---|---|
| `repo_not_found` | Check the repository id. |
| `repo_exists` | A repository with that id is registered already; change it instead. |
| `runner_not_found` | Start the runner, or check its id in Settings, under This computer. |
| `agent_not_on_runner` | Install or sign in to that agent on the runner, or pick another. |
| `sign_in_not_found` | The agent sign-in was cancelled or finished; start it again. |
| `sign_in_in_progress` | Finish or cancel the sign-in already running on that runner. |
| `not_waiting_for_code` | That sign-in is not asking for a code. |
| `not_cleanable` | Nothing to do: the job's working copy is not due for clean-up. |

| `maker_not_connected` | Connect that maker in Settings, under Models and sign-in, or pick another model. |
| `maker_not_allowed` | That maker may not be used in this project, because its code and tickets would go there. Tick the project in Settings, under Models and sign-in, or pick another model. For a session in a folder, every project in or around the folder must be ticked. |
| `maker_refused` | The maker answered no; the message is its own reason. Check the key, the model's name and that the account has credit. Nothing was saved. |
| `maker_unreachable` | Nothing answered at the address, or it does not speak Claude's API. Use the maker's Claude-compatible (Anthropic) address. A server on your computer must be running. |
| `maker_address_needed` | Give an address that starts with `https://`. `http://` is taken for this computer, or when no key is sent. |
| `maker_key_needed` | Paste the maker's key. It is asked for again when the address changes. |
| `maker_sees_no_pictures` | The browser check needs a model that can see pictures. Pick another model for that step. |
| `no_runner_connected` | A maker's key is kept on the runner, so start a runner first. |
| `codex_not_on_runner` | That runner has no Codex. Install it on its machine first. |
| `codex_update_not_found` | The update was asked for more than ten minutes ago, or the control plane restarted. Open Settings again to see which version the runner has now. |

An update of Codex that fails reads `codex_in_use` (a job or a session is working on that runner: update when it has finished) or `codex_update_failed` (the message is Codex's own reason).

A session refuses with `session_agent_locked` when its agent is changed after the first message: start a new session for the other agent. Its model can still change.

## Skills

| Code | What to do |
|---|---|
| `invalid_skill` | Fix the front matter the message names: `name`, `description` and `phases`. |
| `skill_conflicts` | Rewrite the sentences listed so the skill fits the phase ([phases.md](phases.md)), or keep it as written on purpose. |
| `skill_not_found` | Check the skill's name in Settings, under Skills and lessons. |
| `invalid_skill_template` | Fix the template field the message names. |
| `skill_template_not_found` | Check the template's name. |
| `skill_template_shipped` | A template shipped with Runner Next cannot be deleted; make your own instead. |

## Secrets, MCP servers and Jira

| Code | What to do |
|---|---|
| `invalid_secret_name` | Use letters, digits and `_`, not starting with a digit. |
| `secret_value_required` | Type a value. |
| `secret_too_long` | A secret is at most 2,000 bytes. |
| `secret_not_found` | That runner has no saved secret of that name. |
| `mcp_server_not_found` | Check the server's name on the Connectors page. |
| `unknown_connector` | Pick a connector from the Ready-made list on the Connectors page. |
| `connector_field_missing` | Fill in the field the message names. |
| `connector_not_available` | That service takes only a browser sign-in, which Runner Next cannot do yet, or "from Settings" was asked of a service Settings holds no sign-in for. |
| `settings_sign_in_missing` | The connector was to use the sign-in from Settings, but Settings does not have it for this runner. Save it in Settings, or type the token in the dialog. |
| `connector_request_not_found` | The test, scan or import is more than ten minutes old, or the control plane restarted. Start it again. |
| `desktop_not_on_runner` | That runner cannot open the desktop app: it runs on Linux, or the app is not built in its checkout (`npm install`, then `npm run build`). |
| `desktop_request_not_found` | The request to open the desktop app is more than ten minutes old, or the control plane restarted. Click the button again. |
| `session_file_not_found` | No file of that name was sent in this session. Send the file in the session first, then ask again. |
| `session_request_not_found` | The list of Claude sessions was asked for more than ten minutes ago, or the control plane restarted. Open the list again. A list the runner could not read says `session_request_failed`, with the runner's reason. |
| `connector_answer_mismatch` | The runner answered another kind of request than was asked. Update the runner to the control plane's version. |
| `jira_in_config` | The Jira site is in the control plane config file; change it there. |
| `jira_not_configured` | Add the Jira site and email, and the API token, in Settings. |

A test, a scan or an import on the Connectors page that fails reads `runner_did_not_answer` (the runner gave no answer in 90 seconds: check that it is running) or `connector_request_failed` (the runner said why; the message is its reason).

## Allowed domains

| Code | What to do |
|---|---|
| `domain_invalid` | Use a host name such as `learn.microsoft.com`, or `*.example.com` for its subdomains. |
| `invalid_link_rule` | Fix the link rule the message names: an https address, `{number}` or `{id}` at most once each, and only placeholders the text to look for has. |
| `domain_exists` | That domain is already allowed there. |
| `domain_not_found` | That domain is not on the list. |
| `lesson_not_found` | That lesson does not exist; reload Lessons. |
| `lesson_invalid` | A lesson needs text, at most 300 characters, and at least one phase. |
| `lesson_exists` | The same lesson is already kept for that repo, or for every repo. |
| `lesson_limit` | A repo keeps at most 30 lessons, counting those for every repo. Remove one first. |
| `lesson_not_proposed` | Only a proposed lesson is kept or dropped; this one was decided already. |
| `lesson_not_kept` | Only a kept lesson is edited or removed. |
| `look_running` | A look through past jobs is under way; wait for it to end. |
| `look_not_found` | That look for lessons does not exist. |
| `look_not_running` | The look has ended, so it takes no answer. |
| `look_refused` | What the agent found was not stored; the message says what to put right. |
| `setting_suggestion_not_found` | That setting is not suggested now: it was changed already, or put off. Reload Lessons. |

## Notifications

| Code | What to do |
|---|---|
| `webhook_url_required` | Paste the webhook address. |
| `webhook_too_long` | The address is longer than a webhook address can be; check you pasted only the address. |
| `webhook_host_not_allowed` | Use a Slack or Microsoft Teams webhook address; the message lists the hosts allowed. |
| `webhook_not_set` | Save a webhook address before sending a test message. |
| `webhook_not_stored` | The secret store refused the address; the message says why (on macOS, unlock the keychain). |
| `test_message_failed` | The webhook refused the test message; check the address is still active. |
