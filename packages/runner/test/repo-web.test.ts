import { describe, it, expect } from 'vitest';
import { repoWeb } from '../src/code-hosts.js';

describe('repoWeb', () => {
  it('is the repository page on GitHub or Azure DevOps, without any user in the remote', () => {
    expect(repoWeb('https://github.com/acme/app.git')).toEqual({ provider: 'github', web: 'https://github.com/acme/app' });
    expect(repoWeb('https://acme@dev.azure.com/acme/Refunds%20Team/_git/admin')).toEqual({ provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds%20Team/_git/admin' });
    expect(repoWeb('https://acme.visualstudio.com/Refunds/_git/admin')).toEqual({ provider: 'azure-devops', web: 'https://dev.azure.com/acme/Refunds/_git/admin' });
  });

  it('is null for a remote that is neither', () => {
    expect(repoWeb('git@github.com:acme/app.git')).toBeNull();
    expect(repoWeb('https://gitlab.com/acme/app')).toBeNull();
  });
});

describe('repoWebOf', () => {
  it('reads the profile remote, else the checkout origin; a local code host has none', async () => {
    const { repoWebOf } = await import('../src/code-hosts.js');
    const { RepoProfileSchema } = await import('@runner-next/core');
    const { tempRepo, sh } = await import('./gitutil.js');
    const repo = tempRepo();
    sh(repo, 'remote', 'add', 'origin', 'https://github.com/acme/app.git');
    const profile = (codeHost: unknown) => RepoProfileSchema.parse({ path: repo, verify: [{ name: 't', command: 'true' }], codeHost });
    expect(await repoWebOf(profile({ type: 'github' }))).toEqual({ provider: 'github', web: 'https://github.com/acme/app' });
    expect(await repoWebOf(profile({ type: 'azure-devops', remote: 'https://dev.azure.com/a/b/_git/c' }))).toEqual({ provider: 'azure-devops', web: 'https://dev.azure.com/a/b/_git/c' });
    expect(await repoWebOf(profile({ type: 'local' }))).toBeNull();
  });
});
