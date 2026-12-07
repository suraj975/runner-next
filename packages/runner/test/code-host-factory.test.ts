import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { RepoProfileSchema } from '@runner-next/core';
import { createCodeHost, GitHubCodeHost, AzureDevOpsCodeHost, CodeHostError } from '../src/code-hosts.js';
import { LocalCodeHost } from '../src/push.js';
import { tempRepo } from './gitutil.js';

const profile = (codeHost: unknown, path = '/src/app') => RepoProfileSchema.parse({ path, verify: [{ name: 't', command: 'true' }], codeHost });
const noGh = async () => null;

describe('createCodeHost', () => {
  it('local profiles get the local host', async () => {
    expect(await createCodeHost(profile({ type: 'local' }), {}, { ghToken: noGh })).toBeInstanceOf(LocalCodeHost);
  });

  it('a GitHub profile uses its remote and GITHUB_TOKEN, then GH_TOKEN, then gh auth token', async () => {
    const p = profile({ type: 'github', remote: 'https://github.com/acme/api.git' });
    const h = await createCodeHost(p, { GITHUB_TOKEN: 'a' }, { ghToken: noGh });
    expect(h).toBeInstanceOf(GitHubCodeHost);
    expect((h as unknown as { o: { token: string; pushUrl: string } }).o).toMatchObject({ token: 'a', pushUrl: 'https://github.com/acme/api.git' });
    expect((await createCodeHost(p, { GH_TOKEN: 'b' }, { ghToken: noGh }) as unknown as { o: { token: string } }).o.token).toBe('b');
    expect((await createCodeHost(p, {}, { ghToken: async () => 'c' }) as unknown as { o: { token: string } }).o.token).toBe('c');
    expect((await createCodeHost(p, {}, { ghToken: noGh }) as unknown as { o: { token: string | null } }).o.token).toBeNull();
  });

  it('without a remote it reads origin from the checkout', async () => {
    const repo = tempRepo();
    execFileSync('git', ['remote', 'add', 'origin', 'https://dev.azure.com/acme/Proj/_git/web'], { cwd: repo });
    const h = await createCodeHost(profile({ type: 'azure-devops' }, repo), { AZURE_DEVOPS_EXT_PAT: 'pat' }, { ghToken: noGh });
    expect(h).toBeInstanceOf(AzureDevOpsCodeHost);
    expect((h as unknown as { o: { target: unknown } }).o.target).toEqual({ provider: 'azure-devops', org: 'acme', project: 'Proj', repo: 'web' });
  });

  it('a remote of the other provider is a bad_remote error', async () => {
    await expect(createCodeHost(profile({ type: 'azure-devops', remote: 'https://github.com/acme/api' }), {}, { ghToken: noGh }))
      .rejects.toMatchObject({ code: 'bad_remote' });
    await expect(createCodeHost(profile({ type: 'github' }, tempRepo()), {}, { ghToken: noGh })).rejects.toBeInstanceOf(CodeHostError);
  });
});
