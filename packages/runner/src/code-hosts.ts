import { execFile } from 'node:child_process';
import { redact, PR_COMMENTS_MAX, PR_COMMENT_BODY_MAX, type PrComment, type RepoProfile } from '@runner-next/core';
import { LocalCodeHost, type CodeHost } from './push.js';
import { branchOf, fetchOrigin, SIGN_IN_FAILED } from './git.js';

export type CodeHostErrorCode =
  | 'bad_remote' | 'no_credential' | 'unauthorized' | 'no_access' | 'unreachable' | 'api_error'
  | 'push_unauthorized' | 'push_not_found' | 'push_rejected' | 'push_timeout' | 'push_failed';

export class CodeHostError extends Error {
  constructor(public readonly code: CodeHostErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'CodeHostError';
  }
}

export interface CodeHostTarget { provider: 'github' | 'azure-devops'; org: string; project: string; repo: string }

/** HTTPS remotes of GitHub.com and Azure DevOps only. */
export function parseRemote(remote: string): CodeHostTarget {
  let url: URL;
  try {
    url = new URL(remote);
  } catch {
    throw new CodeHostError('bad_remote', 'use an HTTPS repository URL (SSH remotes are not supported for pull requests)');
  }
  if (url.protocol !== 'https:' || url.password || url.port || url.search || url.hash) {
    throw new CodeHostError('bad_remote', 'use an HTTPS repository URL without a password, port, query or fragment');
  }
  const parts = url.pathname.replace(/\/$/, '').replace(/\.git$/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (url.hostname === 'github.com' && parts.length === 2) return { provider: 'github', org: parts[0]!, project: '', repo: parts[1]! };
  if (url.hostname === 'dev.azure.com' && parts.length === 4 && parts[2] === '_git') {
    return { provider: 'azure-devops', org: parts[0]!, project: parts[1]!, repo: parts[3]! };
  }
  const legacy = /^([a-z0-9-]+)\.visualstudio\.com$/.exec(url.hostname);
  if (legacy && parts.length === 3 && parts[1] === '_git') return { provider: 'azure-devops', org: legacy[1]!, project: parts[0]!, repo: parts[2]! };
  throw new CodeHostError('bad_remote', `${url.hostname}${url.pathname} is not a GitHub.com or Azure DevOps repository URL`);
}

/** The repository's page on its code host, for links on the job page; null for a remote that is not one (plan 46). */
export function repoWeb(remote: string): { provider: CodeHostTarget['provider']; web: string } | null {
  let t: CodeHostTarget;
  try {
    t = parseRemote(remote);
  } catch {
    return null;
  }
  const e = encodeURIComponent;
  return t.provider === 'github'
    ? { provider: 'github', web: `https://github.com/${e(t.org)}/${e(t.repo)}` }
    : { provider: 'azure-devops', web: `https://dev.azure.com/${e(t.org)}/${e(t.project)}/_git/${e(t.repo)}` };
}

/** The repo's page from its profile: the profile's remote, else the checkout's origin. */
export async function repoWebOf(profile: RepoProfile): Promise<ReturnType<typeof repoWeb>> {
  if (profile.codeHost.type === 'local') return null;
  const remote = profile.codeHost.remote ?? await git(profile.path, ['remote', 'get-url', 'origin']);
  return remote ? repoWeb(remote) : null;
}

export interface PushAuth { user: string; secret: string }

/** The token travels as a one-off `http.extraheader`, so it is never written to a URL, config file or credential store. */
function authArgs(a: { pushUrl: string; auth: PushAuth | null }): string[] {
  return a.auth && /^https:/.test(a.pushUrl)
    ? ['-c', `http.extraheader=AUTHORIZATION: basic ${Buffer.from(`${a.auth.user}:${a.auth.secret}`).toString('base64')}`]
    : [];
}

export function pushArgs(a: { pushUrl: string; branch: string; auth: PushAuth | null }): string[] {
  return [...authArgs(a), 'push', '--no-verify', a.pushUrl, `HEAD:refs/heads/${a.branch}`];
}

const PUSH_FAILURES: Array<[CodeHostErrorCode, RegExp]> = [
  ['push_unauthorized', /could not read (Password|Username)|authentication failed|TF401027|401|403|permission.*denied|GenericContribute|invalid credentials|terminal prompts disabled/i],
  ['push_not_found', /repository not found|does not appear to be a git repository|not found/i],
  ['push_rejected', /\[rejected\]|non-fast-forward|protected branch|pre-receive hook declined/i],
  ['push_timeout', /timed? ?out/i],
];

/** Runs git against the remote; a failure is a CodeHostError with the credential scrubbed from its text. */
function remoteGit(worktree: string, args: string[], auth: PushAuth | null): Promise<string> {
  const scrub = (s: string) => {
    let out = redact(s);
    if (auth) {
      out = out.split(auth.secret).join('[redacted]');
      out = out.split(Buffer.from(`${auth.user}:${auth.secret}`).toString('base64')).join('[redacted]');
    }
    return out;
  };
  return new Promise((resolve, reject) => {
    execFile('git', args, {
      cwd: worktree, timeout: 5 * 60_000, maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, HUSKY: '0', HUSKY_SKIP_HOOKS: '1', GIT_TERMINAL_PROMPT: '0' },
    }, (err, stdout, stderr) => {
      if (!err) return resolve(stdout);
      const text = scrub(`${stderr || ''}${err.message}`);
      const code = PUSH_FAILURES.find(([, re]) => re.test(text))?.[0] ?? 'push_failed';
      reject(new CodeHostError(code, text.trim().slice(-2000)));
    });
  });
}

export async function gitPush(worktree: string, a: { pushUrl: string; branch: string; auth: PushAuth | null }): Promise<void> {
  await remoteGit(worktree, pushArgs(a), a.auth);
}

/** The branch's head on the remote, fetched into the worktree's repository so it can be compared; null when there is no such branch. */
export async function gitRemoteHead(worktree: string, a: { pushUrl: string; branch: string; auth: PushAuth | null }): Promise<string | null> {
  const ref = `refs/heads/${a.branch}`;
  const listed = await remoteGit(worktree, [...authArgs(a), 'ls-remote', a.pushUrl, ref], a.auth);
  const sha = listed.split('\n').map(l => l.split('\t')).find(([, r]) => r === ref)?.[0] ?? null;
  if (!sha) return null;
  const present = await remoteGit(worktree, ['cat-file', '-e', `${sha}^{commit}`], null).then(() => true, () => false);
  if (!present) await remoteGit(worktree, [...authArgs(a), 'fetch', '--no-tags', '--quiet', a.pushUrl, ref], a.auth);
  return sha;
}

const cutBody = (body: string): string => body.length > PR_COMMENT_BODY_MAX ? `${body.slice(0, PR_COMMENT_BODY_MAX)}\n… (cut)` : body;

const newestFirst = (comments: PrComment[]): PrComment[] =>
  [...comments].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, PR_COMMENTS_MAX);

const failed = (host: string, what: string, r: { status: number; json: unknown }): CodeHostError =>
  new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `${host} ${what} failed (${r.status}): ${redact(JSON.stringify(r.json)).slice(0, 500)}`);

interface HostOptions { target: CodeHostTarget; token: string | null; pushUrl: string; fetchImpl?: typeof fetch; apiBase?: string }

abstract class HttpCodeHost {
  protected readonly fetchImpl: typeof fetch;
  constructor(protected readonly o: HostOptions) {
    this.fetchImpl = o.fetchImpl ?? fetch;
  }

  protected abstract authHeader(token: string): string;
  protected abstract pushUser: string;

  protected token(): string {
    if (!this.o.token) throw new CodeHostError('no_credential', `no token for ${this.o.target.provider} on this runner`);
    return this.o.token;
  }

  protected async call(method: string, url: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method,
        headers: { authorization: this.authHeader(this.token()), accept: 'application/json', 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
      });
    } catch (e) {
      if (e instanceof CodeHostError) throw e;
      throw new CodeHostError('unreachable', `${this.o.target.provider} could not be reached: ${e instanceof Error ? e.message : String(e)}`);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      // Azure DevOps answers a rejected PAT with a 200 HTML sign-in page rather than a 401.
      if (res.ok) throw new CodeHostError('unauthorized', `${this.o.target.provider} returned a sign-in page instead of JSON; the token is not accepted`);
    }
    if (res.status === 401) throw new CodeHostError('unauthorized', `${this.o.target.provider} rejected the token`);
    return { status: res.status, json };
  }

  readonly type: string = 'http';

  /** The pull request number from its web address, which must be on this host's repository. */
  protected abstract pullNumber(url: string): string | null;

  protected requirePull(url: string): string {
    const n = this.pullNumber(url);
    if (!n) throw new CodeHostError('bad_remote', `${url} is not a pull request of ${this.o.target.org}/${this.o.target.repo}`);
    return n;
  }

  private get pushAuth(): PushAuth | null {
    return this.o.token ? { user: this.pushUser, secret: this.o.token } : null;
  }

  async push(a: { worktree: string; branch: string }): Promise<void> {
    await gitPush(a.worktree, { pushUrl: this.o.pushUrl, branch: a.branch, auth: this.pushAuth });
  }

  /** The token goes only to the remote it is for; an origin elsewhere uses git's own saved sign-in. */
  async fetch(a: { repoPath: string; ref: string }): Promise<void> {
    const auth = authArgs({ pushUrl: this.o.pushUrl, auth: this.pushAuth });
    if (auth.length === 0 || await git(a.repoPath, ['config', '--get', 'remote.origin.url']) !== this.o.pushUrl) return fetchOrigin(a.repoPath, a.ref);
    try {
      // No credential helper: a refused token would make git delete the person's own saved password.
      await remoteGit(a.repoPath, [...auth, '-c', 'credential.helper=', 'fetch', '--quiet', 'origin', a.ref], this.pushAuth);
    } catch (e) {
      const why = e instanceof Error ? e.message : String(e);
      if (SIGN_IN_FAILED.test(why)) throw new CodeHostError('unauthorized', `the token for ${this.o.target.provider} was refused when fetching ${branchOf(a.ref)}\n${why}`);
      throw e;
    }
  }

  async remoteHead(a: { worktree: string; branch: string }): Promise<string | null> {
    return gitRemoteHead(a.worktree, { pushUrl: this.o.pushUrl, branch: a.branch, auth: this.pushAuth });
  }
}

export class GitHubCodeHost extends HttpCodeHost {
  override readonly type = 'github';
  protected pushUser = 'x-access-token';
  private readonly base: string;

  constructor(o: HostOptions) {
    super(o);
    this.base = `${o.apiBase ?? 'https://api.github.com'}/repos/${encodeURIComponent(o.target.org)}/${encodeURIComponent(o.target.repo)}`;
  }

  protected authHeader(token: string): string {
    return `Bearer ${token}`;
  }

  async verify(): Promise<void> {
    const r = await this.call('GET', this.base);
    const data = r.json as { full_name?: string; permissions?: { push?: boolean } } | null;
    if (r.status !== 200 || data?.permissions?.push !== true) {
      throw new CodeHostError('no_access', `the token needs write access to github.com/${this.o.target.org}/${this.o.target.repo}`);
    }
  }

  async openPullRequest(a: { branch: string; base: string; title: string; body: string }): Promise<{ url: string }> {
    const r = await this.call('POST', `${this.base}/pulls`, { title: a.title, head: a.branch, base: a.base, body: a.body });
    if (r.status === 201) return { url: (r.json as { html_url: string }).html_url };
    if (r.status === 422 && JSON.stringify(r.json).includes('already exists')) {
      const q = new URLSearchParams({ head: `${this.o.target.org}:${a.branch}`, state: 'open' });
      const existing = await this.call('GET', `${this.base}/pulls?${q}`);
      const first = (existing.json as Array<{ html_url: string }> | null)?.[0];
      if (first) return { url: first.html_url };
    }
    throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `GitHub pull request failed (${r.status}): ${redact(JSON.stringify(r.json)).slice(0, 500)}`);
  }

  protected pullNumber(url: string): string | null {
    const { org, repo } = this.o.target;
    const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)$/.exec(url);
    return m && m[1] === org && m[2] === repo ? m[3]! : null;
  }

  async pullRequestState(url: string): Promise<'open' | 'merged' | 'closed'> {
    const r = await this.call('GET', `${this.base}/pulls/${this.requirePull(url)}`);
    const pr = r.json as { state?: string; merged?: boolean } | null;
    if (r.status !== 200 || !pr?.state) throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `GitHub pull request read failed (${r.status})`);
    return pr.merged ? 'merged' : pr.state === 'open' ? 'open' : 'closed';
  }

  private me: Promise<string | null> | null = null;

  /** The login of the token; null for a token that cannot say (an app's installation token). */
  private login(): Promise<string | null> {
    this.me ??= this.call('GET', `${this.o.apiBase ?? 'https://api.github.com'}/user`)
      .then(r => r.status === 200 ? (r.json as { login?: string } | null)?.login ?? null : null);
    return this.me;
  }

  async pullRequestComments(url: string): Promise<PrComment[]> {
    const n = this.requirePull(url);
    const [lines, talk, me] = await Promise.all([
      this.call('GET', `${this.base}/pulls/${n}/comments?per_page=100`),
      this.call('GET', `${this.base}/issues/${n}/comments?per_page=100`),
      this.login(),
    ]);
    if (lines.status !== 200) throw failed('GitHub', 'review comments read', lines);
    if (talk.status !== 200) throw failed('GitHub', 'comments read', talk);
    type Line = { id: number; in_reply_to_id?: number; path?: string; line?: number | null; original_line?: number | null; user?: { login?: string }; body?: string; created_at: string; html_url?: string };
    type Talk = { id: number; user?: { login?: string }; body?: string; created_at: string; html_url?: string };
    const author = (u?: { login?: string }) => u?.login ?? 'unknown';
    const all = lines.json as Line[];
    const roots: PrComment[] = all.filter(c => !c.in_reply_to_id && author(c.user) !== me && c.body).map(c => {
      const line = c.line ?? c.original_line ?? undefined;
      return {
        id: `r${c.id}`, ...(c.html_url ? { url: c.html_url } : {}), ...(c.path ? { file: c.path } : {}), ...(line ? { line } : {}),
        author: author(c.user), body: cutBody(c.body!), resolved: false, createdAt: c.created_at,
        replies: all.filter(r => r.in_reply_to_id === c.id).map(r => ({ author: author(r.user), body: cutBody(r.body ?? '') })).slice(0, 50),
      };
    });
    const conversation: PrComment[] = (talk.json as Talk[]).filter(c => author(c.user) !== me && c.body).map(c => ({
      id: `i${c.id}`, ...(c.html_url ? { url: c.html_url } : {}), author: author(c.user), body: cutBody(c.body!), replies: [], resolved: false, createdAt: c.created_at,
    }));
    return newestFirst([...roots, ...conversation]);
  }

  async replyToPrComment(a: { url: string; id: string; body: string; resolve: boolean; quote?: string }): Promise<void> {
    const n = this.requirePull(a.url);
    // Conversation comments have no threads on GitHub, so the reply quotes the comment it answers.
    const r = a.id.startsWith('r')
      ? await this.call('POST', `${this.base}/pulls/${n}/comments/${a.id.slice(1)}/replies`, { body: a.body })
      : await this.call('POST', `${this.base}/issues/${n}/comments`, { body: `${(a.quote ?? '').slice(0, 300).split('\n').map(l => `> ${l}`).join('\n')}\n\n${a.body}` });
    if (r.status !== 201) throw failed('GitHub', 'reply', r);
  }

  async updatePullRequest(a: { url: string; body: string }): Promise<void> {
    const r = await this.call('PATCH', `${this.base}/pulls/${this.requirePull(a.url)}`, { body: a.body });
    if (r.status !== 200) throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `GitHub pull request update failed (${r.status}): ${redact(JSON.stringify(r.json)).slice(0, 500)}`);
  }
}

export class AzureDevOpsCodeHost extends HttpCodeHost {
  override readonly type = 'azure-devops';
  protected pushUser = '';
  private readonly api: string;
  private readonly repoBase: string;
  private readonly web: string;

  constructor(o: HostOptions) {
    super(o);
    const { org, project, repo } = o.target;
    this.api = o.apiBase ?? 'https://dev.azure.com';
    this.repoBase = `${this.api}/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_apis/git/repositories/${encodeURIComponent(repo)}`;
    this.web = `https://dev.azure.com/${encodeURIComponent(org)}/${encodeURIComponent(project)}/_git/${encodeURIComponent(repo)}`;
  }

  protected authHeader(token: string): string {
    return `Basic ${Buffer.from(`:${token}`).toString('base64')}`;
  }

  async verify(): Promise<void> {
    const who = await this.call('GET', `${this.api}/${encodeURIComponent(this.o.target.org)}/_apis/ConnectionData?api-version=7.1-preview.1`);
    if (who.status !== 200 || !(who.json as { authenticatedUser?: { id?: string } } | null)?.authenticatedUser?.id) {
      throw new CodeHostError('unauthorized', 'Azure DevOps did not authenticate the token');
    }
    const repo = await this.call('GET', `${this.repoBase}?api-version=7.1`);
    if (repo.status !== 200 || !(repo.json as { id?: string } | null)?.id) {
      throw new CodeHostError('no_access', `the token cannot reach ${this.o.target.org}/${this.o.target.project}/${this.o.target.repo}`);
    }
  }

  async openPullRequest(a: { branch: string; base: string; title: string; body: string }): Promise<{ url: string }> {
    const ref = (b: string) => `refs/heads/${b}`;
    const r = await this.call('POST', `${this.repoBase}/pullrequests?api-version=7.1`, {
      sourceRefName: ref(a.branch), targetRefName: ref(a.base), title: a.title, description: a.body.slice(0, 3999),
    });
    if (r.status === 201 || r.status === 200) return { url: `${this.web}/pullrequest/${(r.json as { pullRequestId: number }).pullRequestId}` };
    if (r.status === 409) {
      const q = new URLSearchParams({ 'searchCriteria.sourceRefName': ref(a.branch), 'searchCriteria.status': 'active', 'api-version': '7.1' });
      const existing = await this.call('GET', `${this.repoBase}/pullrequests?${q}`);
      const first = (existing.json as { value?: Array<{ pullRequestId: number }> } | null)?.value?.[0];
      if (first) return { url: `${this.web}/pullrequest/${first.pullRequestId}` };
    }
    throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `Azure DevOps pull request failed (${r.status}): ${redact(JSON.stringify(r.json)).slice(0, 500)}`);
  }

  protected pullNumber(url: string): string | null {
    const m = /\/pullrequest\/(\d+)$/.exec(url);
    return m && url === `${this.web}/pullrequest/${m[1]}` ? m[1]! : null;
  }

  async pullRequestState(url: string): Promise<'open' | 'merged' | 'closed'> {
    const r = await this.call('GET', `${this.repoBase}/pullrequests/${this.requirePull(url)}?api-version=7.1`);
    const status = (r.json as { status?: string } | null)?.status;
    if (r.status !== 200 || !status) throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `Azure DevOps pull request read failed (${r.status})`);
    return status === 'completed' ? 'merged' : status === 'abandoned' ? 'closed' : 'open';
  }

  private me: Promise<string | null> | null = null;

  private userId(): Promise<string | null> {
    this.me ??= this.call('GET', `${this.api}/${encodeURIComponent(this.o.target.org)}/_apis/ConnectionData?api-version=7.1-preview.1`)
      .then(r => r.status === 200 ? (r.json as { authenticatedUser?: { id?: string } } | null)?.authenticatedUser?.id ?? null : null);
    return this.me;
  }

  async pullRequestComments(url: string): Promise<PrComment[]> {
    const n = this.requirePull(url);
    const [r, me] = await Promise.all([this.call('GET', `${this.repoBase}/pullRequests/${n}/threads?api-version=7.1`), this.userId()]);
    if (r.status !== 200) throw failed('Azure DevOps', 'threads read', r);
    type Comment = { author?: { displayName?: string; id?: string }; content?: string; commentType?: string; publishedDate?: string; isDeleted?: boolean };
    type Thread = { id: number; status?: string; isDeleted?: boolean; threadContext?: { filePath?: string; rightFileStart?: { line?: number }; leftFileStart?: { line?: number } } | null; comments?: Comment[] };
    const out: PrComment[] = [];
    for (const t of (r.json as { value?: Thread[] } | null)?.value ?? []) {
      // Votes, pushes and reviewer changes are threads of `system` comments.
      const said = (t.comments ?? []).filter(c => c.commentType === 'text' && !c.isDeleted && c.content);
      const first = said[0];
      if (t.isDeleted || !first || (me && first.author?.id === me)) continue;
      const file = t.threadContext?.filePath?.replace(/^\//, '');
      const line = t.threadContext?.rightFileStart?.line ?? t.threadContext?.leftFileStart?.line;
      out.push({
        id: String(t.id), url: `${url}?discussionId=${t.id}`, ...(file ? { file } : {}), ...(line ? { line } : {}),
        author: first.author?.displayName ?? 'unknown', body: cutBody(first.content!),
        replies: said.slice(1, 51).map(c => ({ author: c.author?.displayName ?? 'unknown', body: cutBody(c.content!) })),
        resolved: ['fixed', 'closed', 'wontFix', 'byDesign'].includes(t.status ?? ''), createdAt: first.publishedDate ?? '',
      });
    }
    return newestFirst(out);
  }

  async replyToPrComment(a: { url: string; id: string; body: string; resolve: boolean }): Promise<void> {
    const thread = `${this.repoBase}/pullRequests/${this.requirePull(a.url)}/threads/${encodeURIComponent(a.id)}`;
    const r = await this.call('POST', `${thread}/comments?api-version=7.1`, { content: a.body, parentCommentId: 1, commentType: 1 });
    if (r.status !== 200 && r.status !== 201) throw failed('Azure DevOps', 'reply', r);
    if (!a.resolve) return;
    const fixed = await this.call('PATCH', `${thread}?api-version=7.1`, { status: 'fixed' });
    if (fixed.status !== 200) throw failed('Azure DevOps', 'thread status change', fixed);
  }

  async updatePullRequest(a: { url: string; body: string }): Promise<void> {
    const r = await this.call('PATCH', `${this.repoBase}/pullrequests/${this.requirePull(a.url)}?api-version=7.1`, { description: a.body.slice(0, 3999) });
    if (r.status !== 200) throw new CodeHostError(r.status === 403 || r.status === 404 ? 'no_access' : 'api_error', `Azure DevOps pull request update failed (${r.status}): ${redact(JSON.stringify(r.json)).slice(0, 500)}`);
  }
}

function git(cwd: string, args: string[]): Promise<string | null> {
  return new Promise(resolve => execFile('git', args, { cwd }, (err, stdout) => resolve(err ? null : stdout.trim())));
}

/** `gh auth token`, when the GitHub CLI is installed and logged in on this machine. */
export function ghAuthToken(): Promise<string | null> {
  return new Promise(resolve => execFile('gh', ['auth', 'token'], { timeout: 10_000 }, (err, stdout) => resolve(err ? null : stdout.trim() || null)));
}

/** Builds the code host for a repo profile from credentials in the runner's environment (never from config files). */
export async function createCodeHost(
  profile: RepoProfile,
  env: Record<string, string | undefined>,
  o: { ghToken?: () => Promise<string | null>; fetchImpl?: typeof fetch } = {},
): Promise<CodeHost> {
  const type = profile.codeHost.type;
  if (type === 'local') return new LocalCodeHost();
  const remote = profile.codeHost.remote ?? await git(profile.path, ['remote', 'get-url', 'origin']);
  if (!remote) throw new CodeHostError('bad_remote', `${profile.path} has no origin remote; set codeHost.remote in the repo profile`);
  const target = parseRemote(remote);
  if (target.provider !== type) throw new CodeHostError('bad_remote', `${remote} is a ${target.provider} remote but the profile says ${type}`);
  if (type === 'github') {
    const token = env.GITHUB_TOKEN || env.GH_TOKEN || await (o.ghToken ?? ghAuthToken)() || null;
    return new GitHubCodeHost({ target, token, pushUrl: remote, ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) });
  }
  return new AzureDevOpsCodeHost({ target, token: env.AZURE_DEVOPS_EXT_PAT || null, pushUrl: remote, ...(o.fetchImpl ? { fetchImpl: o.fetchImpl } : {}) });
}
