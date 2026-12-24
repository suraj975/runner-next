---
name: set-up-runner-next
description: Install, start and configure Runner Next on this machine for the person - check Node, git and an agent login, run npm start, add their first project, connect ticket tools and pull requests in Settings, run a first job, and optionally MCP and phone access. Use when asked to set up, install, run or get started with Runner Next in this repository.
---
# Set up Runner Next

Read `guide/agent-setup.md` in this repository and follow it step by step. It says what to check, what to ask the
person and in which order.

- Ask one question at a time and wait for the answer.
- Never ask the person to paste a token or password to you. Secrets go in through the web UI's Settings page,
  or into the git-ignored env files the person edits themselves.
- Run `npm start` where the person can see and stop it, not in the background of your session.
- If a step fails, stop and report the command and its output rather than working around it.
