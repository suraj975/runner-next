import { describe, it, expect } from 'vitest';
import { azureOrganisationOf, buildConnector, CONNECTORS, ConnectorError, connectorCatalog, enabledTools, parseMcpServer, secretNameFor, secretNamesOf, toolsFromListing, McpServerError } from '../src/index.js';

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64');
const base = { transport: 'http', url: 'https://x.example.com/mcp', phases: ['analysis'], providers: ['claude'] };

describe('the connector catalog (plan 58)', () => {
  it('lists the ready-made connectors without their code, and says which cannot be connected yet', () => {
    const catalog = connectorCatalog();
    expect(catalog.map(c => c.id)).toEqual(['jira', 'azure-devops', 'github', 'sentry', 'figma']);
    expect(catalog.find(c => c.id === 'figma')).toMatchObject({ available: false });
    expect(catalog.find(c => c.id === 'jira')!.fields.map(f => [f.key, !!f.secret])).toEqual([['site', false], ['email', false], ['token', true]]);
    expect(catalog.every(c => !('build' in c))).toBe(true);
  });

  it('Jira: the Atlassian server with the email and token as one Basic value', () => {
    const c = buildConnector('jira', { site: 'https://acme.atlassian.net/', email: 'a@acme.test', token: 't0k' });
    expect(c.name).toBe('jira');
    expect(c.secrets).toEqual({ JIRA_AUTH: b64('a@acme.test:t0k') });
    expect(parseMcpServer(c.name, { ...c.server, phases: ['analysis'], providers: ['claude'] })).toMatchObject({
      transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'], connector: 'jira',
    });
    expect(c.server.description).toContain('acme.atlassian.net');
  });

  it('Azure DevOps: Microsoft\'s server started on the runner for one organisation', () => {
    const c = buildConnector('azure-devops', { organisation: 'Acme', email: 'a@acme.test', token: 'pat' });
    expect(c.name).toBe('azure-devops-acme');
    expect(c.server).toMatchObject({ transport: 'stdio', command: 'npx', args: ['-y', '@azure-devops/mcp', 'Acme', '--authentication', 'pat'], env: ['PERSONAL_ACCESS_TOKEN'] });
    expect(c.secrets).toEqual({ PERSONAL_ACCESS_TOKEN: b64('a@acme.test:pat') });
  });

  it('GitHub and Sentry: a token in the header each one asks for', () => {
    expect(buildConnector('github', { token: 'ghp' })).toMatchObject({ name: 'github', secrets: { GITHUB_MCP_TOKEN: 'ghp' }, server: { url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' } } });
    expect(buildConnector('sentry', { token: 'sn' })).toMatchObject({ name: 'sentry', secrets: { SENTRY_MCP_TOKEN: 'sn' }, server: { url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Sentry-Bearer ${SENTRY_MCP_TOKEN}' } } });
  });

  it('refuses an unknown connector, a missing field, and one that needs a browser sign-in', () => {
    expect(() => buildConnector('nope', {})).toThrow(expect.objectContaining({ code: 'unknown_connector' }));
    expect(() => buildConnector('jira', { site: 'acme.atlassian.net', email: '', token: 't' })).toThrow(expect.objectContaining({ code: 'connector_field_missing', message: expect.stringContaining('Email') }));
    expect(() => buildConnector('figma', {})).toThrow(expect.objectContaining({ code: 'connector_not_available' }));
    expect(new ConnectorError('x', 'unknown_connector')).toBeInstanceOf(Error);
    expect(CONNECTORS.every(c => c.fields.filter(f => f.secret).length <= 1)).toBe(true);
  });

  it('a secret name is made from the server name', () => {
    expect(secretNameFor('ado-acme', 'Authorization')).toBe('ADO_ACME_AUTHORIZATION');
    expect(secretNameFor('9lives', 'x-api-key')).toBe('S_9LIVES_X_API_KEY');
  });
});

describe('access to a server\'s tools (plan 58)', () => {
  const tools = [{ name: 'getIssue', changes: false }, { name: 'search', changes: false }, { name: 'transition', changes: true }];

  it('a tool reads only when the server marks it read-only', () => {
    expect(toolsFromListing([
      { name: 'getIssue', annotations: { readOnlyHint: true } }, { name: 'transition', annotations: { readOnlyHint: false } }, { name: 'unmarked' },
    ])).toEqual([{ name: 'getIssue', changes: false }, { name: 'transition', changes: true }, { name: 'unmarked', changes: true }]);
  });

  it('read gives the reading tools, write all of them, and a tool switched off is left out', () => {
    const s = (extra: object) => parseMcpServer('jira', { ...base, tools, ...extra });
    expect(enabledTools(s({ access: 'read' }))).toEqual(['getIssue', 'search']);
    expect(enabledTools(s({ access: 'write' }))).toBeNull();
    expect(enabledTools(s({ access: 'write', toolsOff: ['search'] }))).toEqual(['getIssue', 'transition']);
    expect(enabledTools(s({ access: 'read', toolsOff: ['search'] }))).toEqual(['getIssue']);
  });

  it('a server saved before this plan has no list and keeps every tool', () => {
    const old = parseMcpServer('figma', base);
    expect(old).toMatchObject({ access: 'write', toolsOff: [] });
    expect(enabledTools(old)).toBeNull();
  });

  it('a read-only server cannot be turned on before it was tested, and a tool switched off must be one it has', () => {
    expect(() => parseMcpServer('jira', { ...base, access: 'read', enabled: true })).toThrow(McpServerError);
    expect(() => parseMcpServer('jira', { ...base, access: 'read', enabled: true })).toThrow(/test it first/);
    expect(parseMcpServer('jira', { ...base, access: 'read', enabled: false }).enabled).toBe(false);
    expect(() => parseMcpServer('jira', { ...base, tools, toolsOff: ['nope'] })).toThrow(/nope is not one of the server's tools/);
  });
});

describe('a connector that uses the sign-in Settings has (plan 61)', () => {
  it('the catalog names what Settings can supply and which fields fall away, without code', () => {
    const settings = Object.fromEntries(connectorCatalog().map(c => [c.id, c.settings]));
    expect(settings).toEqual({
      jira: { secret: 'JIRA_API_TOKEN', label: 'the Jira sign-in', omit: ['site', 'email', 'token'], fills: ['site', 'email'] },
      'azure-devops': { secret: 'AZURE_DEVOPS_EXT_PAT', label: 'the Azure DevOps token', omit: ['email', 'token'] },
      github: { secret: 'GITHUB_TOKEN', label: 'the GitHub token', omit: ['token'] },
      sentry: undefined, figma: undefined,
    });
  });

  it('Jira: the runner makes the header from the email and the token Settings holds; no secret is built', () => {
    const built = buildConnector('jira', { site: 'https://acme.atlassian.net/', email: 'a@acme.test' }, 'settings');
    expect(built.secrets).toEqual({});
    expect(built.server).toMatchObject({
      url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'], connector: 'jira',
      basicFrom: { JIRA_AUTH: { user: 'a@acme.test', secret: 'JIRA_API_TOKEN' } }, description: 'Jira and Confluence on acme.atlassian.net',
    });
  });

  it('Azure DevOps asks only for the organisation; GitHub for nothing', () => {
    const ado = buildConnector('azure-devops', { organisation: 'Acme Org' }, 'settings');
    expect(ado.name).toBe('azure-devops-acme-org');
    expect(ado.secrets).toEqual({});
    expect(ado.server).toMatchObject({ env: ['PERSONAL_ACCESS_TOKEN'], basicFrom: { PERSONAL_ACCESS_TOKEN: { user: 'runner-next', secret: 'AZURE_DEVOPS_EXT_PAT' } } });
    const gh = buildConnector('github', {}, 'settings');
    expect(gh.server).toMatchObject({ headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' }, env: ['GITHUB_TOKEN'] });
    expect(gh.server.basicFrom).toBeUndefined();
    expect(gh.secrets).toEqual({});
  });

  it('refuses a missing field and a connector Settings has nothing for, by name', () => {
    expect(() => buildConnector('azure-devops', {}, 'settings')).toThrow(expect.objectContaining({ code: 'connector_field_missing' }));
    expect(() => buildConnector('sentry', {}, 'settings')).toThrow(expect.objectContaining({ code: 'connector_not_available' }));
  });

  it('a built server is one the store accepts; a variable made from a secret must be one of the server\'s own', () => {
    const { name, server } = buildConnector('azure-devops', { organisation: 'acme' }, 'settings');
    const parsed = parseMcpServer(name, { ...server, phases: ['analysis'], providers: ['claude'] });
    expect(secretNamesOf(parsed)).toEqual(['AZURE_DEVOPS_EXT_PAT']);
    expect(secretNamesOf(parseMcpServer('docs', { transport: 'stdio', command: 'x', env: ['A', 'B'], phases: ['analysis'], providers: ['claude'] }))).toEqual(['A', 'B']);
    expect(() => parseMcpServer(name, { ...server, env: [], phases: ['analysis'], providers: ['claude'] })).toThrow(/PERSONAL_ACCESS_TOKEN is not one of the server's env names/);
  });

  it('reads the organisation from an Azure DevOps repository address', () => {
    expect(azureOrganisationOf('https://dev.azure.com/Acme/Some%20Project/_git/api')).toBe('Acme');
    expect(azureOrganisationOf('https://acme@dev.azure.com/Acme/p/_git/api')).toBe('Acme');
    expect(azureOrganisationOf('https://acme.visualstudio.com/p/_git/api')).toBe('acme');
    expect(azureOrganisationOf('https://github.com/acme/api.git')).toBeNull();
  });
});
