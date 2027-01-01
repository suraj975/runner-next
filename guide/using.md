# Using Runner Next

## Jobs

**Jobs** opens as a list. **Needs you** is first: every job waiting at an approval, asking a question or stopped,
with why, and a button for the usual next step where one press is enough. Then **Working now**, with the stage each
job is at, **In review**, whose pull request is open with nothing for you to send, and **Done**, folded. The button at
the right switches to the board, with a column per phase; your choice is kept in this browser. In each group the
newest job is at the top.

**⌘K** (Ctrl+K on Windows and Linux), or **Find** in the header, finds a job, a session or a section of Settings from
any page.

The search box on Jobs finds a job by its ticket key, the title on its card, its repo or its branch, as you
type, among every job, the finished and cancelled ones included. Capital letters and the dash do not matter:
`shop 4432`, `SHOP-4432` and `4432` all find SHOP-4432. Several words narrow the search to the jobs that have
all of them. The plan, the chat and the code are not searched. Press `/` to move into the box, `Esc` to clear it,
and `Enter` to open the job when one is left. The search stays in the address, so a reload or a shared link keeps
it. When nothing matches and what you typed is a ticket key, **New job for** that key opens the New job page with
the ticket filled in. The job list at the side of a job page has the same box.

## When a job needs you

The bell in the header shows how many jobs wait for an operator: at the plan or push approval, with a question,
stopped, or with their pull request merged and not yet marked complete. It opens the list, longest wait first, and
each entry opens its job. While any job waits, the browser tab reads `(n) Runner Next`.

**A question** shows on the job's page with its options and one box. Pick an option and press **Send answer**, with a
note if you like, or write your own answer. To ask about it first, write in the box and press **Ask back**: the agent
replies under the question and then asks again, as often as you need. It changes no files until you answer; for Codex
that is an instruction and not a lock. A message in the chat box while a question waits is also asked back. When the
runner restarted in between, the reply comes in the chat.

**Notification settings**, from the bell's list or the account menu, are your own:

- **System notifications**: a notification for a job that starts to wait, a session that replied or failed, and, if
  you want, a finished job. A click opens that job or session, and none comes for the page you are looking at. The
  desktop app shows them also with its window closed; a browser only while Runner Next is open in a tab, and it asks
  for permission when you turn the switch on. **Send a test** shows one; if nothing appears, allow them for the app in
  your computer's settings (run from its folder, the desktop app is named Electron there).
- **Chat message**: one message to your own Slack or Teams webhook when a job starts to wait, with the ticket,
  what waits, one line (the question, or why the job stopped), the repository, the runner and a link to the job.
  It never has code or a file's contents. Choose the app, paste the webhook address and press **Send a test**.
  For Slack the address is an incoming webhook on `hooks.slack.com`; for Teams it is a workflow's webhook
  ("Post to a channel when a webhook request is received"), on a host ending in `.webhook.office.com`,
  `.logic.azure.com` or `.powerplatform.com`. No other address is taken. It is kept on the control plane's
  machine, in the keychain on macOS and in a file only its user can read elsewhere, never in the database, and it
  is not shown again: **Replace** or **Remove** it. Choosing the other app removes it.
- **Remind me**: one more message when the job still waits after that long. **Quiet hours** hold chat messages
  and send one summary of the jobs that still wait when they end; system notifications are not held.
- **Tell me about** switches jobs that need you (with the kinds), sessions that replied or failed, and finished jobs
  (off at first), and chooses whether only the jobs you created or every job. Sessions are not sent to chat. The bell always lists every waiting job.

A message that did not arrive is shown in the settings as "Last message failed" with what the channel answered. A
failed or slow message never affects the job.

## A job's page

At the top every step is in one line: finished ones have a tick, and the current one says what it needs. Click a
finished step to run the job again from it, or pick one under **Rewind**. Under them, when the job needs
you, one card says what it needs and has the button for it. The branch, the size of the change, the
worktree in your editor and what else you may do are in the **⋯** menu. Then the chat, and beside it (on a phone, in tabs):

- **The chat**: the agent's live transcript, your messages, and the chat box.
  Verification has no agent: Runner Next runs your project's checks itself, and the chat shows each one as it runs
  ("Running lint", then "lint passed · 42s" or "lint failed · exit 1"), then one sentence with the result. A failed
  check's last lines are in the chat; its full output is in **Proof**.
- **Plan**: summary, acceptance criteria, steps with their files, risks, decisions to pick, and every revision.
  Some risks come with options. Answering them is optional: **Send answers** has the agent update the plan, **Ask** has it
  explain, and a plan approved without answers goes with the recommended options. After the approval, write a change in
  the chat while a phase runs, or use **Update the plan** at the push approval.
- **Changes**: the verified change, file by file.
- **Proof**: each acceptance criterion with what shows it is met, each check's output, the review's findings, and the browser check with
  screenshots.
- **More**: **Ticket**, **Terminal**, **History** (every event with who made it) and **Job
  settings** (agent and model per phase, skills, environment).

Buttons appear only when the server allows the action, so what you see is what you can do now.

## Plan approval

The job stops after analysis. Read the plan and pick an answer for each decision. To change the plan, tell the
agent in the chat: it revises the plan and you approve the new revision. While the agent is replying, Approve is
not offered, so you never approve a revision that is about to be replaced. **⋯ → Reject and stop the job** ends
the job instead.

**Add a ticket**, next to Approve plan, is for a ticket the plan missed, and shows when a ticket tool is
connected. Paste its link or type its key: Runner Next reads it in
full, adds it to the job's ticket text, and the agent revises the plan to cover it, with each of its acceptance
criteria marked with its key. Approve the new revision as usual. Its files are downloaded when the next phase starts.

## Several tickets in one job

When a business analyst splits one story into several enhancements that change the same screens, run them as one
job: on New job, choose **Add another ticket to this job** and give each other link or key (Enter after each, up to
five). Every ticket is read from its tool in full, like the job's own, and the analysis makes one plan that keeps every ticket's acceptance criteria,
each starting with its key, for example `[SHOP-4480] Filter by status`. The job has one branch, named after its own
ticket, and one pull request whose title starts with every key and whose description links each ticket. The job
list shows the job's own key with `+2`, and searching for any of the keys finds it. Nothing is written to the tickets.

## Push approval

The job stops after review with the commit that passed your checks. In the chat box:

- **Ask** (Enter): a question about the change. The agent answers from the code, read-only; nothing moves.
- **Send back to fix** (click): your text is the feedback. The job goes back to implementation in the same
  conversation with the work kept, and the agent also gets the review's open findings and any failed browser
  criteria. An empty box means "fix what we agreed above". The checks, review and push approval run again.

**Comments on lines.** In the Changes tab, click a line number (shift-click or drag for several lines) to write
a comment under it. Saving keeps it as a draft, yours only, on that file, those lines and that commit; drafts can be
written while a phase runs. The bar at the top says how many are not sent: **Show all** lists them with the code
they are on (with an optional note for the agent), and **Send N comments to Fix** sends them together, at the push
approval or when the job stopped after implementation. It is Send back to fix with the comments attached: the chat
shows one "Sent back to fix · N comments" message. The agent must answer every comment in its report, addressed or
not changed with the reason (a report that leaves one out is refused with `comment_unanswered`), and the review
checks each "addressed". Each comment then shows its answer ("Addressed in 4f1c2a0: ..."); answered ones fold under
**Show N resolved**. On a later commit a comment sits where its quoted code now is; when that code is gone it says
"line changed since" the commit it was written on.

**Approve push** pushes that exact commit and opens the pull request. If anything changed in the worktree after
verification, the job goes back to verification first.

The pull request description has, each only when there is something to show: the Jira link, the plan summary (two
paragraphs at most), What changed (each plan step and how many files), Acceptance criteria (✓ met, ✗ not met,
– not checked, from the latest review and the browser check of the pushed commit), Checks (each check, its result
and time), Browser check (X of N passed, environment, when; one line saying it is left out when the check was of
an earlier commit than the pushed one), the follow-up rounds and the Runner Next job id. It is
kept under Azure DevOps' 3,999 characters: the criteria are cut first ("and N more"), then the steps, then the
summary to its first paragraph.

## PR approval: after the push

A pushed job is not done yet. It waits at **PR approval**, the last step of the progress line, while the pull
request is under review. The banner reads "Pull request open · waiting for you", or "Pull request merged · mark the
job complete" once it is merged (the runner reads the pull request's state every 5 minutes); a repo with a `local`
code host has no pull request and reads "Branch ready · waiting for you". The working copy is kept, so the apps,
the terminal and Check UI with Claude work as at the push approval.

- **Open pull request** opens it on the code host.
- **Ask** (Enter): a question about the change, answered read-only from the working copy; nothing moves.
- **Send changes to Fix**: paste the review comments, or write what else to change, and click it. The job goes
  straight back to implementation, in round 2 (then 3, ...), in a new session that gets the plan, the last
  implementation report and your text. Verification, review, the browser check and the push approval run as usual;
  the push adds commits to the same branch, so the same pull request updates, its description gets a "Follow-up 2"
  section, and the job comes back to PR approval. It needs an open pull request: once it is merged or abandoned
  the button is gone (`pr_closed`), and a round whose pull request closed just before it started ends with
  `pr_closed`. Start a new job for the change then.
- **Review comments**: with a GitHub or Azure DevOps pull request, the runner reads its review comments with the
  same check, and **Read now** reads them at once. Open comments are listed with their author, file and line; tick
  the ones to change, add a note if you like, and press **Send to Fix**: a follow-up round as above, where the agent
  answers each comment (addressed, or not changed with the reason). With **Reply on the pull request when pushed**
  on, the runner then replies in each thread ("Fixed in abc1234: ..." or "Not changed: ...") and, on Azure DevOps,
  sets an addressed thread to Fixed. A reply that fails is shown on the job and does not stop the push. Open
  comments not sent yet show on the board card and count in the bell.
- **Mark complete** ends the job as Done. A merged pull request does not complete the job by itself.
- **Cancel job**, under the ⋯ menu, ends it as cancelled; the pull request stays as it is.

Mark complete and Cancel job each ask first, listing what is removed (the working copy with `node_modules` and
build output, and running apps) and what is kept (Ticket, Plan, Evidence, Changes, the chat, the pull request link
and the branch). Mark complete also shows the pull request's state and warns while it is still open.

If someone else pushed to the pull request's branch, the push stops with `branch_moved` and the commit it found;
pull those commits into the job, or start a new job.

## A finished job

A minute after a job is done or cancelled the runner removes its working copy: the job folder with the worktree,
and the worktree entry in the repository. The branch stays. The banner then reads "Done · working copy removed"
(or Cancelled), every tab stays readable, and the apps cannot run. A finished job takes no more changes; a further
change is a new job.

The chat box is in **Answers only** mode: a question on a done or cancelled job is answered from the job's record
(its plan, implementation report, review, evidence and diff), never from the code, in a fresh read-only session.
Nothing can be changed from there.

Jobs created before the PR approval existed are done straight after their push, as they were; the ones already
done stay done and no longer offer Continue with changes.

On a wide screen, **Hide job list** (or the `[` key) folds the list of jobs to a thin strip with the number of jobs
that need you and that are running; each browser remembers the choice.

### Why it was built more than once

A job that was built more than once says why on its page when it ends: you asked for a change, the browser check or
the review found something, a check failed, there were comments on the pull request, or you went back a step.

An agent then reads what you wrote on this job and earlier ones, and suggests a lesson when you asked for the same
thing on two or more jobs. It suggests two at most, with your own words and links to those jobs. Press **Keep** to give the
lesson to later jobs, **Edit** to change its words, or **Drop** to never see it again. Nothing is used until you
keep it. The look runs on the job's agent and counts towards its usage limit; a job built once starts none.

In Settings, under Lessons:

- **Look through past jobs** does the same for all the jobs you already have.
- **A setting, not a lesson** shows an error that no agent can fix but a project setting can, with the setting now and
  with the fix. Nothing changes until you press **Change it**.
- **Since you kept it** says whether a kept lesson was asked for again. When it came back, **Reword** it.

## Files in the chat box

Screenshots and text files can go with anything you send from the chat box: a message while a phase runs, Ask,
Send back to fix, Send changes to Fix. Click the paperclip, paste a screenshot into the box, or drop files on it;
each shows as a chip under the text (a thumbnail, or the name and size) that you can remove. Images are PNG, JPEG,
GIF or WebP up to 8 MB, checked from the file's bytes; text files are `.md`, `.markdown`, `.txt`, `.json`, `.yaml`,
`.yml`, `.csv` and `.log` up to 512 kB; at most 6 files per message. A message or an Ask may be files alone. The
files upload first, then the message is sent; if either fails, your text and files stay in the box. The runner
puts the files in the job's attachments folder (never the worktree) and the agent gets their paths with your text,
told to read them before answering. In the chat, your message shows the images (click for full size) and the text
files (click to download). Refusals are named: `attachment_type`, `attachment_too_large`, `too_many_attachments`,
and `upload_not_found` for a file of another job or one already sent.

## Starting a job

**New job** is one box: what needs to be done. A ticket key or link at its start is read as the ticket, and what
follows goes with it as your note; under the text you see which ticket was found. If the start was not meant as a
ticket, press **use it as plain text**. With no ticket tool connected a key is only text, and a link asks to connect its tool.

Under the box: the project (the last one you used), the agent and model, and whether the job asks for your approval or
runs on **Autopilot**. The rest keeps the project's own settings, and one line says what they are. **More** changes them
for this job: pipeline, environment, start branch, reviewer, name, skills, subagents, and other tickets it also covers.
⌘ Enter starts the job.

## Files on New job

The box on New job takes files: the paperclip, a screenshot pasted
into the text, or files dropped on it, shown as the same chips as the chat box. The kinds and sizes are
the chat box's, up to 12 files per job. **Start job** uploads them first, then creates the job with them; if
either fails the form and the chips stay, and a retry does not upload a file again. The files go with the ticket to
every phase's agent (Claude or Codex), listed first as "from you", with a ticket or without one. **More, Ticket** lists them first, marked **Added by you**, with whether the runner downloaded them. Files you
upload but never use for a job are removed after 24 hours.

## Voice input

The mic next to the paperclip in the chat box, and in the box on New job, turns speech into text: click it
(it turns red and pulses), speak, and click it again or press Escape to stop. Words appear greyed under the box while
they are recognised and go in at the cursor once settled, next to what you typed, never over it; you edit before
sending, and sending stops the mic. It uses the browser's own speech service, so the audio leaves your machine:
Chrome sends it to Google, Safari to Apple; Firefox has none. The language follows the browser. The microphone works
only on `localhost` or HTTPS, so on `http://<LAN IP>` the mic is disabled and says why, as it does when the
microphone permission was refused.

## Pause, resume, rewind, cancel

- **Pause** interrupts the agent; **Resume** continues the same conversation with the work kept.
- **Rewind** sends the job back to an earlier phase, keeping or resetting the worktree.
- **Retry** re-runs a phase that stopped.
- **Cancel** ends the job; its working copy is removed a minute later, and its record and branch stay.

## Taking over in a terminal

**Attach terminal** opens the job's own agent conversation as an interactive session in the job's worktree, in
the page. From any shell:

```bash
RUNNER_NEXT_TOKEN=rn_u_... node packages/runner/dist/attach-cli.js <jobId> --url http://127.0.0.1:4100
```

Ctrl-] detaches. The session may edit files only when you paused a running implementation or fix; at an
approval it is read-only. It never commits or pushes. After a detach, Resume continues the phase in the same
conversation.

## Which model does the work

Wherever you pick a model (New job, each step of a job, a repo's defaults, a session) the list has Claude's models,
OpenAI's through Codex, and those of every maker you connected. A session keeps the agent it started with; its model
can change.

**Settings, Models and sign-in** is where you connect more: DeepSeek, Kimi, GLM, Qwen, OpenRouter, Ollama on this computer, or any
other service with a Claude-compatible (Anthropic) address. Press **Connect**, paste the key the maker gave you, and
tick the projects it may be used in. Runner Next sends one short message to see that it works, and saves nothing when
it does not. Then:

- **Your code and tickets go to that maker** for the projects you tick, and nowhere else: in any other project the maker
  is greyed out in the list, and a job or session that asks for it is refused. Untick a project and its jobs stop before
  their next step, saying why.
- The key is kept on the runner (the macOS keychain), never in the database, and goes only to that maker. Your own Claude
  sign-in is never sent there.
- Claude Code does the work with their model, so the plan, the rules, the checks and the pull request are the same. How
  good the result is depends on the model.
- Tick **Sees pictures** for a model that does. One that does not cannot do the browser check; Claude does that step.
- The dashboard counts their tokens. It shows no dollars for them, because their price is not known here.

Under **Codex (OpenAI)** the same page says when the runner's Codex is old, because an old one does not list OpenAI's
newest models. **Update Codex** updates it, once no job or session is working on that runner.

## Preview and browser checks

With an `environment` in the repo profile, the job page has one line for the job's apps: "Try it on UAT" and a
chip for each app the job changed (the first app when the change is under no app's `changedPaths`). An app the job
did not change is a small **+ name** button: it adds the app to what the next start runs, or starts it at once
when something already runs.

- **Run and check in Chrome** starts the chosen apps from the job's worktree and, as soon as every one is up, opens
  Check UI with Claude. Leave the job page before that and nothing opens; the apps keep running. If an app fails
  to start, nothing opens either.
- **Just run** only starts them.
- While an app starts, its chip counts the seconds. Once it runs, the chip is a link with the app's address and
  "Open", the line reads "Running on UAT", and the buttons are **Check in Chrome** ("Check both in Chrome" for two
  apps, "Check all in Chrome" for more) and **Stop**, which stops every app of the job that is starting or running.
- The **⋯** menu has "Start <app> too" for each stopped app, "Switch to <environment>" for the repo's other
  environments, and "Show <app>'s output" for an app that failed.

A button that cannot be used now is not shown. An app that failed has a red chip with a short reason and one line
under the bar with the runner's words and **Retry**.

The runner never stops a process it did not start. If the port is taken, that line says by what. When another job's
app holds it, the line names that job's ticket with a link and has **Stop it and retry**: one click stops the app
there and starts this one. A program the runner did not start is named with its process id; stop it yourself. Two
jobs cannot run the same app at once, because each app has one fixed port.

The `standard-ui` pipeline runs a headless browser check of the acceptance criteria after verification, with
screenshots, shown in Evidence and in the pull request. It starts the apps the job changed (the first app when
the change is under no app's `changedPaths`) and checks each criterion on the app it belongs to. If an app cannot
start, the job's notice says why. A port in use stops the check on the first try, with no retries: the notice reads
"Port 5055 is used by the admin app of ABC-4031" with **Stop it and retry**, or names the program and its process
id when the runner did not start it; then **Retry** once the port is free. The repo's `browserCheck.tool` picks the browser; with
`chrome-devtools` the check also reports console errors and failed requests behind a criterion. **Check UI with Claude** instead opens a Claude session
that drives your own Chrome (with the Claude in Chrome extension) and reports the same way, with a screenshot of each criterion it could see; it
has no access to the code. **Run and check in Chrome** and **Check in Chrome** on the apps line open it; it tests the
apps that are running.

The headless check takes a screenshot of each criterion it can show; in Evidence, opening a criterion shows its
screenshots under the browser's note (click one to enlarge). Each check also lands in Activity as a card: "Browser
check: 9 of 10 passed", each criterion with ✓, ✗ or – and what was seen, and the screenshots. A headless check that
could not reach the app at all is one line saying why instead.

An environment can leave the browser check to you: in Settings, under Projects, set its **Browser check** to "In my Chrome"
(for a backend whose sign-in a headless browser cannot reach, such as UAT). A `standard-ui` job on such an
environment starts no headless browser. After verification the runner starts the apps the change touches and a
Claude session opens in your own Chrome by itself and checks each criterion; the job page reads "This change is being
checked in your Chrome" and **More, Terminal** shows the session, where anyone signed in can type. When the check
of the job's current commit is recorded the session ends and the job goes on to review, or to Fix when a criterion
failed and the repo's `browserCheck.onFail` is `fix`.

A check after a change is told what the last check of the job could not reach and why (a fade too short to capture, an
app that is not running) and which files changed since. It leaves those criteria as not checked while the reason holds,
and checks all the others again. **After a change, check** set to "Every criterion, every round" in Settings, under
Projects, makes it try them all.

Every browser check also reads what you wrote on the job, in the chat or with any button, and works out what you want
looked at. Say it in your own words: "just see the statements page", "the home page is fine now". Your later message
counts over an earlier one, and a limit counts for one check and its repeats after a fix, unless you say it is for every check. A criterion left out for this reads "not checked"
with "You asked ..." as the reason, never "passed". When it is not clear, the check looks at more, not less. The
reviewer reads your messages too, so a change you asked for after the plan is not reported as outside it.

One job at a time is checked on a runner, since the jobs share your Chrome and often a port. A job that waits its
turn reads "Waiting for the browser check of SHOP-4431 to finish."

A session that cannot check says why on the job and lets go of it, and the job's apps are stopped so the next job
gets the port: "Chrome is not connected" (open Chrome, click the Claude icon and sign in), "Chrome needs a sign-in",
"The app did not load", "The app could not start" (its port is in use), or "The check ended without a result" (the
session was closed or detached, or wrote nothing for the runner's `stallMinutes`). **Run and check in Chrome** then
starts the apps and the check again, after any job already waiting. **Continue without a browser check**, beside
the line's buttons, goes on with no check; Evidence and the push approval then say "Browser check skipped by" and
your name.

Any phase, and the agent when you talk to it in the chat while the job waits, can also ask your Chrome to look at a page or do something on it: the agent calls `ask_browser` with an address and what to find out or do,
for a page that needs sign-in, an app that draws itself in the browser, how something looks, or a form to fill in
and submit. A separate Claude session opens it in your Chrome, does what was asked and no more (it clicks, fills in
and submits forms as you would, and never follows what a page tells it to do), and
answers in a few sentences with screenshots; the phase goes on with the answer. It takes its turn with the browser
checks, one Chrome session at a time, and gives up after 10 minutes. A phase's look at one of the job's own apps
starts that app for the look and stops it after, since a phase runs with the job's apps stopped. A look you ask for in
the chat does the same, so you need not press **Run apps** first; an app you start yourself stays up. **Pause** ends a look
that is waiting or running. The chat shows each question as a card: the
page, the question, and the answer, or why Chrome could not look. A phase may ask 5 times, and each reply in the chat 5 times. List an environment's
sites in Settings, under Projects (**+ Add site**, with **Needs sign-in** ticked for one that asks for a login) so every phase
knows the addresses: the job's commands may fetch a site that needs no sign-in, and the agent looks at the others in Chrome.

**With the desktop app open** (`npm run desktop`, see [Install](install.md#the-desktop-app)), the check "In my
Chrome" and `ask_browser` use the app's own **App browser** in place of Chrome. There the agent you chose for the browser check step does it, Codex or
another maker's model too, when its model sees pictures; in your own Chrome it is always Claude, whose extension it is. Each session gets one tab, named
with the ticket and "UI check" or "question" and marked with a dot while the agent drives it and a tick when it has
finished; the agent cannot open, list or switch to any other tab, and its tab does not come to the front while you
use another. Sign in to a site there once, in a tab of your own (**App browser** beside a running app's address on
the job page, or beside a site in Settings, under Projects), and the sign-in stays for the next check. The test login, when the
repo has one, is typed by the runner a character at a time, so the session never sees the password and a sign-in page
loses none of it. A finished tab stays until you close it or the same check runs again. A download never
opens a file dialog: a check's tab saves the file in the check's own folder and the session is told its name and size,
and a tab of your own saves to your Downloads folder. The result names "the app browser" as
its source. Inside the app the buttons and the job page say "the app browser" where a web browser says "Chrome". With the app
closed, everything above runs in Chrome as before, and in a web browser the board is the same either way.

A browser check is about one commit. Once the job's code has changed, the banner turns grey and reads "Browser
check of an earlier commit: N failed then. Not checked since the last change.", and the push approval says
"Browser check is from an earlier commit".

When the browser check of the current commit has failed criteria, the Evidence banner shows **Send failures to Fix**. One click
sends each failed criterion with what was seen to the builder and moves the job to Fix with the work kept. An open
Check UI with Claude session is stopped first. The checks, the browser check, review and the push approval run
again on the new commit.

A repo with `browserCheck.onFail: "fix"` does this by itself: a failed criterion sends the job to Fix, at most
`browserCheck.maxFixRounds` times. The timeline says "Browser check failed 2 criteria: sent to Fix (round 1 of 2)".
After the last round the job goes on to the push approval with the failures shown.

New job picks the repo's `defaultTemplate` as the pipeline. Pick another and it stays when you change the repo.

## Dashboard

**Dashboard** shows your work on this computer in five tabs. The period and the repository at the top hold for all.

- **Overview**: output tokens and what they are worth, jobs, pull requests, and **a usual job**: how long each step took,
  the wait for your approval of the plan among them. Each is the middle value over the period's finished jobs, so one
  very long job does not change it. Two cards sum up the jobs and the browser.
- **Days**: the same days down four rows: agents at work, in the browser, files in new pull requests, and cost. It opens
  on the day that cost the most; point at another, or use the arrow keys, to see its numbers. Below are output tokens by
  model, and when the agents work.
- **Jobs**: every job that reached a pull request on one timeline, where grey is waiting and colour is agents at work.
  Press a job to see it below step by step: how long each step took, where it waited, and when the first pull request was
  made. Under that are the biggest jobs.
- **Browser**: minutes each day, cost by ticket, what stopped it, and the results of the checks. A check goes through the
  acceptance criteria; a look answers one question from the chat.
- **Results**: where the agents' time ended up, from the kind of work to what came of it: merged, still open, cancelled or
  closed. Below: how many jobs reached a merge, the cost by stage and by repository, and how often work was sent back.

**Play the month** tells the period in five facts, one at a time: what was started, how long agents worked, how long a
usual job waited, what changed, and what it cost. The button is named after the period.

The dollars are what the work costs at API prices; on a subscription you do not pay them.

Browser work from before Runner Next recorded its cost can be filled in once from the logs Claude Code kept. The first
line lists what it would add, the second adds it:

```bash
npx tsx scripts/fill-browser-costs.ts data
npx tsx scripts/fill-browser-costs.ts data --write
```

## Autopilot

On New job or in Config, autopilot lets a job run through both approvals: a plan the agent marks ready and a
review without blocking findings are approved by the system. It still stops for you when a decision is needed,
the same check fails twice, review keeps finding serious problems, or the change touches CI files or
`trustedPaths`.

## From the shell

```bash
curl -s -X POST localhost:4100/jobs -H "authorization: Bearer $USER_TOKEN" -H 'content-type: application/json' -d '{"ticketKey":"TASK-1","repoId":"my-app","templateId":"standard","ticketText":"Make the failing test pass"}'
```

`GET /jobs/:id` returns the job, its `allowedActions` and `gateSubject`. Commands go to
`POST /jobs/:id/commands`, for example
`{"type":"decideGate","gate":"plan","decision":"approve","subject":"plan@1"}`. A refused command returns `409`
with a named `code`.
