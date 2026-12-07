import { describe, it, expect, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRemote, pushArgs, GitHubCodeHost, AzureDevOpsCodeHost, CodeHostError } from '../src/code-hosts.js';
import { commitAll, createWorktree } from '../src/git.js';
import { sh, tempRepo, tempDir } from './gitutil.js';

describe('parseRemote', () => {
  it('reads GitHub and both Azure DevOps URL shapes', () => {
    expect(parseRemote('https://github.com/acme/api.git')).toEqual({ provider: 'github', org: 'acme', project: '', repo: 'api' });
    expect(parseRemote('https://dev.azure.com/acme/Big%20Project/_git/web')).toEqual({ provider: 'azure-devops', org: 'acme', project: 'Big Project', repo: 'web' });
    expect(parseRemote('https://acme@dev.azure.com/acme/Proj/_git/web')).toEqual({ provider: 'azure-devops', org: 'acme', project: 'Proj', repo: 'web' });
    expect(parseRemote('https://acme.visualstudio.com/Proj/_git/web')).toEqual({ provider: 'azure-devops', org: 'acme', project: 'Proj', repo: 'web' });
  });

  it('rejects SSH remotes, passwords, ports, other hosts and odd paths', () => {
    for (const bad of ['git@github.com:acme/api.git', 'https://u:secret@github.com/acme/api', 'https://github.com:8443/acme/api', 'https://gitlab.com/acme/api', 'https://github.com/acme', 'http://github.com/acme/api']) {
      expect(() => parseRemote(bad)).toThrow(CodeHostError);
    }
    try { parseRemote('https://u:secret@github.com/acme/api'); } catch (e) { expect(String(e)).not.toContain('secret'); }
  });
});

describe('pushArgs', () => {
  it('sends the token as a one-off header, never in the URL or config', () => {
    const gh = pushArgs({ pushUrl: 'https://github.com/acme/api.git', branch: 'runner/x', auth: { user: 'x-access-token', secret: 'ghp_tok' } });
    expect(gh).toEqual(['-c', `http.extraheader=AUTHORIZATION: basic ${Buffer.from('x-access-token:ghp_tok').toString('base64')}`, 'push', '--no-verify', 'https://github.com/acme/api.git', 'HEAD:refs/heads/runner/x']);
    expect(pushArgs({ pushUrl: '/tmp/remote.git', branch: 'b', auth: null })).toEqual(['push', '--no-verify', '/tmp/remote.git', 'HEAD:refs/heads/b']);
  });
});

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
function fakeApi(routes: Record<string, (c: Call) => { status: number; body?: unknown; text?: string }>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const key = Object.keys(routes).find(k => `${c.method} ${url}`.startsWith(k));
    if (!key) return new Response('not found', { status: 404 });
    const r = routes[key]!(c);
    return new Response(r.text ?? JSON.stringify(r.body ?? {}), { status: r.status });
  });
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls };
}

async function worktreeWithCommit() {
  const repo = tempRepo();
  const remote = tempDir('rn-remote-');
  execFileSync('git', ['clone', '-q', '--bare', repo, remote]);
  const { path } = await createWorktree({ repoPath: repo, jobDir: tempDir('rn-job-'), baseCommit: sh(repo, 'rev-parse', 'HEAD'), branch: 'runner/abc-1-1234' });
  writeFileSync(join(path, 'src/b.txt'), 'b\n');
  const { sha } = await commitAll(path, 'ABC-1: work');
  return { path, remote, sha };
}

const GH = 'https://api.github.test';

describe('GitHubCodeHost', () => {
  const target = { provider: 'github' as const, org: 'acme', project: '', repo: 'api' };

  it('pushes the approved commit and opens a pull request', async () => {
    const { path, remote, sha } = await worktreeWithCommit();
    const api = fakeApi({ [`POST ${GH}/repos/acme/api/pulls`]: () => ({ status: 201, body: { html_url: 'https://github.com/acme/api/pull/7', number: 7 } }) });
    const host = new GitHubCodeHost({ target, token: 'ghp_tok', pushUrl: remote, fetchImpl: api.fetchImpl, apiBase: GH });
    await host.push({ worktree: path, branch: 'runner/abc-1-1234' });
    expect(execFileSync('git', ['--git-dir', remote, 'rev-parse', 'refs/heads/runner/abc-1-1234'], { encoding: 'utf8' }).trim()).toBe(sha);
    const pr = await host.openPullRequest({ branch: 'runner/abc-1-1234', base: 'main', title: 'ABC-1: b', body: 'body' });
    expect(pr).toEqual({ url: 'https://github.com/acme/api/pull/7' });
    expect(api.calls[0]).toMatchObject({ body: { title: 'ABC-1: b', head: 'runner/abc-1-1234', base: 'main', body: 'body' }, headers: { authorization: 'Bearer ghp_tok' } });
  });

  it('reads the pull request branch head from the remote and fetches it; none before the first push', async () => {
    const { path, remote, sha } = await worktreeWithCommit();
    const host = new GitHubCodeHost({ target, token: 'ghp_tok', pushUrl: remote, apiBase: GH });
    expect(await host.remoteHead({ worktree: path, branch: 'runner/abc-1-1234' })).toBeNull();
    await host.push({ worktree: path, branch: 'runner/abc-1-1234' });
    const other = tempDir('rn-other-');
    execFileSync('git', ['clone', '-q', '-b', 'runner/abc-1-1234', remote, other]);
    sh(other, '-c', 'user.email=x@y.z', '-c', 'user.name=X', 'commit', '-q', '--allow-empty', '-m', 'from elsewhere');
    sh(other, 'push', '-q', 'origin', 'runner/abc-1-1234');
    const moved = sh(other, 'rev-parse', 'HEAD');
    expect(await host.remoteHead({ worktree: path, branch: 'runner/abc-1-1234' })).toBe(moved);
    expect(sh(path, 'cat-file', '-t', moved)).toBe('commit');
    expect(sh(path, 'rev-parse', 'HEAD')).toBe(sha);
  });

  it('returns the existing pull request when one is already open for the branch', async () => {
    const api = fakeApi({
      [`POST ${GH}/repos/acme/api/pulls`]: () => ({ status: 422, body: { message: 'Validation Failed', errors: [{ message: 'A pull request already exists for acme:runner/x.' }] } }),
      [`GET ${GH}/repos/acme/api/pulls?head=acme%3Arunner%2Fx&state=open`]: () => ({ status: 200, body: [{ html_url: 'https://github.com/acme/api/pull/3' }] }),
    });
    const host = new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: GH });
    expect(await host.openPullRequest({ branch: 'runner/x', base: 'main', title: 't', body: '' })).toEqual({ url: 'https://github.com/acme/api/pull/3' });
  });

  it('verify needs push permission and maps 401 and 404 to named errors', async () => {
    const ok = fakeApi({ [`GET ${GH}/repos/acme/api`]: () => ({ status: 200, body: { full_name: 'acme/api', permissions: { push: true } } }) });
    await expect(new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: ok.fetchImpl, apiBase: GH }).verify()).resolves.toBeUndefined();
    const readOnly = fakeApi({ [`GET ${GH}/repos/acme/api`]: () => ({ status: 200, body: { full_name: 'acme/api', permissions: { push: false } } }) });
    await expect(new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: readOnly.fetchImpl, apiBase: GH }).verify()).rejects.toMatchObject({ code: 'no_access' });
    const bad = fakeApi({ [`GET ${GH}/repos/acme/api`]: () => ({ status: 401, body: { message: 'Bad credentials' } }) });
    await expect(new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: bad.fetchImpl, apiBase: GH }).verify()).rejects.toMatchObject({ code: 'unauthorized' });
    const missing = fakeApi({});
    await expect(new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: missing.fetchImpl, apiBase: GH }).verify()).rejects.toMatchObject({ code: 'no_access' });
    const down = vi.fn(async () => { throw new Error('ECONNREFUSED'); }) as unknown as typeof fetch;
    await expect(new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: down, apiBase: GH }).verify()).rejects.toMatchObject({ code: 'unreachable' });
    await expect(new GitHubCodeHost({ target, token: null, pushUrl: '', fetchImpl: ok.fetchImpl, apiBase: GH }).verify()).rejects.toMatchObject({ code: 'no_credential' });
  });

  it('reads a pull request as open, merged or closed, and updates its description in place', async () => {
    const state = (body: unknown) => fakeApi({ [`GET ${GH}/repos/acme/api/pulls/7`]: () => ({ status: 200, body }) });
    const host = (api: ReturnType<typeof fakeApi>) => new GitHubCodeHost({ target, token: 't', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: GH });
    expect(await host(state({ state: 'open', merged: false })).pullRequestState('https://github.com/acme/api/pull/7')).toBe('open');
    expect(await host(state({ state: 'closed', merged: true })).pullRequestState('https://github.com/acme/api/pull/7')).toBe('merged');
    expect(await host(state({ state: 'closed', merged: false })).pullRequestState('https://github.com/acme/api/pull/7')).toBe('closed');
    await expect(host(fakeApi({})).pullRequestState('https://github.com/acme/other/pull/7')).rejects.toMatchObject({ code: 'bad_remote' });
    const api = fakeApi({ [`PATCH ${GH}/repos/acme/api/pulls/7`]: () => ({ status: 200, body: {} }) });
    await host(api).updatePullRequest({ url: 'https://github.com/acme/api/pull/7', body: 'new body' });
    expect(api.calls[0]).toMatchObject({ method: 'PATCH', body: { body: 'new body' } });
  });

  it('a failed push is a named error that never contains the token', async () => {
    const { path } = await worktreeWithCommit();
    const host = new GitHubCodeHost({ target, token: 'ghp_supersecret', pushUrl: join(tempDir('rn-none-'), 'missing.git'), fetchImpl: fakeApi({}).fetchImpl, apiBase: GH });
    const err = await host.push({ worktree: path, branch: 'runner/x' }).catch(e => e as CodeHostError);
    expect(err).toBeInstanceOf(CodeHostError);
    expect(err.code).toBe('push_not_found');
    expect(err.message).not.toContain('ghp_supersecret');
    expect(err.message).not.toContain(Buffer.from('x-access-token:ghp_supersecret').toString('base64'));
  });
});

const ADO = 'https://ado.test';

describe('AzureDevOpsCodeHost', () => {
  const target = { provider: 'azure-devops' as const, org: 'acme', project: 'Big Project', repo: 'web' };
  const repoBase = `${ADO}/acme/Big%20Project/_apis/git/repositories/web`;

  it('opens a pull request with refs, a capped description and basic auth', async () => {
    const api = fakeApi({ [`POST ${repoBase}/pullrequests`]: () => ({ status: 201, body: { pullRequestId: 42 } }) });
    const host = new AzureDevOpsCodeHost({ target, token: 'pat', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: ADO });
    const pr = await host.openPullRequest({ branch: 'runner/x', base: 'develop', title: 'T', body: 'x'.repeat(5000) });
    expect(pr).toEqual({ url: 'https://dev.azure.com/acme/Big%20Project/_git/web/pullrequest/42' });
    expect(api.calls[0]!.url).toBe(`${repoBase}/pullrequests?api-version=7.1`);
    expect(api.calls[0]!.headers.authorization).toBe(`Basic ${Buffer.from(':pat').toString('base64')}`);
    const body = api.calls[0]!.body as { sourceRefName: string; targetRefName: string; description: string };
    expect(body.sourceRefName).toBe('refs/heads/runner/x');
    expect(body.targetRefName).toBe('refs/heads/develop');
    expect(body.description).toHaveLength(3999);
  });

  it('returns the active pull request when one already exists', async () => {
    const api = fakeApi({
      [`POST ${repoBase}/pullrequests`]: () => ({ status: 409, body: { message: 'TF401179: An active pull request for the source and target branch already exists.' } }),
      [`GET ${repoBase}/pullrequests?searchCriteria.sourceRefName=refs%2Fheads%2Frunner%2Fx&searchCriteria.status=active`]: () => ({ status: 200, body: { value: [{ pullRequestId: 9 }] } }),
    });
    const host = new AzureDevOpsCodeHost({ target, token: 'pat', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: ADO });
    expect(await host.openPullRequest({ branch: 'runner/x', base: 'main', title: 't', body: '' })).toEqual({ url: 'https://dev.azure.com/acme/Big%20Project/_git/web/pullrequest/9' });
  });

  it('reads a pull request as open, merged (completed) or closed (abandoned), and updates its description in place', async () => {
    const url = 'https://dev.azure.com/acme/Big%20Project/_git/web/pullrequest/42';
    const state = (status: string) => fakeApi({ [`GET ${repoBase}/pullrequests/42?`]: () => ({ status: 200, body: { pullRequestId: 42, status } }) });
    const host = (api: ReturnType<typeof fakeApi>) => new AzureDevOpsCodeHost({ target, token: 'pat', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: ADO });
    expect(await host(state('active')).pullRequestState(url)).toBe('open');
    expect(await host(state('completed')).pullRequestState(url)).toBe('merged');
    expect(await host(state('abandoned')).pullRequestState(url)).toBe('closed');
    const api = fakeApi({ [`PATCH ${repoBase}/pullrequests/42?`]: () => ({ status: 200, body: {} }) });
    await host(api).updatePullRequest({ url, body: 'y'.repeat(5000) });
    expect(api.calls[0]!.url).toBe(`${repoBase}/pullrequests/42?api-version=7.1`);
    expect((api.calls[0]!.body as { description: string }).description).toHaveLength(3999);
  });

  it('an HTML sign-in page instead of JSON means the PAT is not accepted', async () => {
    const api = fakeApi({ [`GET ${ADO}/acme/_apis/ConnectionData`]: () => ({ status: 200, text: '<html>Sign in</html>' }) });
    const host = new AzureDevOpsCodeHost({ target, token: 'pat', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: ADO });
    await expect(host.verify()).rejects.toMatchObject({ code: 'unauthorized' });
  });

  it('verify checks the user and the repository', async () => {
    const api = fakeApi({
      [`GET ${ADO}/acme/_apis/ConnectionData`]: () => ({ status: 200, body: { authenticatedUser: { id: 'u1' } } }),
      [`GET ${repoBase}?`]: () => ({ status: 200, body: { id: 'r1', name: 'web' } }),
    });
    await expect(new AzureDevOpsCodeHost({ target, token: 'pat', pushUrl: '', fetchImpl: api.fetchImpl, apiBase: ADO }).verify()).resolves.toBeUndefined();
  });
});
