/**
 * Ready-made connectors (plan 58): what each asks the operator for, and the MCP server spec and runner secrets
 * those answers become. Endpoints and header formats as each publisher's page gave them on 2026-12-17.
 */
export interface ConnectorField { key: string; label: string; secret?: boolean; placeholder?: string; hint?: string }

interface Built {
  name: string;
  /** A body for `parseMcpServer`, without phases and agents: the operator picks those. */
  server: {
    description: string; transport: 'stdio' | 'http'; command?: string; args?: string[]; url?: string; headers?: Record<string, string>; env: string[]; connector: string;
    basicFrom?: Record<string, { user: string; secret: string }>;
  };
  /** Values for the runner's secret store, by name. */
  secrets: Record<string, string>;
}

interface ConnectorDef {
  id: string;
  title: string;
  summary: string;
  fields: ConnectorField[];
  tokenHelp?: { label: string; url: string };
  note?: string;
  /** Absent: its server takes only a browser sign-in, which Runner Next cannot do yet. */
  build?: Build;
  /** Settings already holds a sign-in this connector can use, so it need not be typed again (plan 61). */
  settings?: {
    /** The secret Settings keeps: `JIRA_API_TOKEN` on the control plane, the others on the runner. */
    secret: string;
    label: string;
    /** The fields the operator is not asked for. */
    omit: string[];
    /** Those of them the control plane fills in from Settings itself. */
    fills?: string[];
    build: Build;
  };
}
type Build = (v: Record<string, string>) => Omit<Built, 'server'> & { server: Omit<Built['server'], 'connector'> };

export class ConnectorError extends Error {
  constructor(message: string, readonly code: 'unknown_connector' | 'connector_field_missing' | 'connector_not_available') { super(message); }
}

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const [a, b, c] = [bytes[i]!, bytes[i + 1], bytes[i + 2]];
    out += chars[a >> 2]! + chars[((a & 3) << 4) | ((b ?? 0) >> 4)]!
      + (b === undefined ? '=' : chars[((b & 15) << 2) | ((c ?? 0) >> 6)]!) + (c === undefined ? '=' : chars[c & 63]!);
  }
  return out;
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const host = (site: string) => site.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '');

/** The organisation in an Azure DevOps repository's address, to suggest for its connector. */
export function azureOrganisationOf(remote: string): string | null {
  const m = /^https:\/\/(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\//i.exec(remote) ?? /^https:\/\/([^./@]+)\.visualstudio\.com\//i.exec(remote);
  return m ? decodeURIComponent(m[1]!) : null;
}

/** The secret holding one header or variable of a server that was brought in: unique to the server, a valid variable name. */
export function secretNameFor(server: string, part: string): string {
  const name = `${server}_${part}`.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return /^[0-9]/.test(name) ? `S_${name}` : name;
}

export const CONNECTORS: ConnectorDef[] = [
  {
    id: 'jira', title: 'Jira and Confluence',
    summary: 'Read tickets, comments and pages. With write on: comment, change a status.',
    fields: [
      { key: 'site', label: 'Site', placeholder: 'your-team.atlassian.net' },
      { key: 'email', label: 'Email', placeholder: 'you@example.com' },
      { key: 'token', label: 'API token', secret: true },
    ],
    tokenHelp: { label: 'Create a token at Atlassian', url: 'https://id.atlassian.com/manage-profile/security/api-tokens' },
    note: 'Your Atlassian admin must allow API tokens for the Atlassian MCP server.',
    build: v => ({
      name: 'jira',
      server: { description: `Jira and Confluence on ${host(v.site!)}`, transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'] },
      secrets: { JIRA_AUTH: base64(`${v.email!.trim()}:${v.token!.trim()}`) },
    }),
    settings: {
      secret: 'JIRA_API_TOKEN', label: 'the Jira sign-in', omit: ['site', 'email', 'token'], fills: ['site', 'email'],
      build: v => ({
        name: 'jira',
        server: {
          description: `Jira and Confluence on ${host(v.site!)}`, transport: 'http', url: 'https://mcp.atlassian.com/v2/mcp', headers: { Authorization: 'Basic ${JIRA_AUTH}' }, env: ['JIRA_AUTH'],
          basicFrom: { JIRA_AUTH: { user: v.email!.trim(), secret: 'JIRA_API_TOKEN' } },
        },
        secrets: {},
      }),
    },
  },
  {
    id: 'azure-devops', title: 'Azure DevOps',
    summary: 'Work items, pull requests, builds and wikis of one organisation.',
    fields: [
      { key: 'organisation', label: 'Organisation', placeholder: 'the name in dev.azure.com/<name>' },
      { key: 'email', label: 'Email', placeholder: 'you@example.com' },
      { key: 'token', label: 'Personal access token', secret: true },
    ],
    tokenHelp: { label: 'Create a token in Azure DevOps', url: 'https://learn.microsoft.com/azure/devops/organizations/accounts/use-personal-access-tokens-to-authenticate' },
    note: 'Starts on the runner\'s machine with npx, so the runner needs Node.',
    build: v => ({
      name: `azure-devops-${slug(v.organisation!)}`,
      server: { description: `Azure DevOps, organisation ${v.organisation!.trim()}`, transport: 'stdio', command: 'npx', args: ['-y', '@azure-devops/mcp', v.organisation!.trim(), '--authentication', 'pat'], env: ['PERSONAL_ACCESS_TOKEN'] },
      secrets: { PERSONAL_ACCESS_TOKEN: base64(`${v.email!.trim()}:${v.token!.trim()}`) },
    }),
    settings: {
      secret: 'AZURE_DEVOPS_EXT_PAT', label: 'the Azure DevOps token', omit: ['email', 'token'],
      // The server drops the name before the colon; its page says any name that is not empty will do.
      build: v => ({
        name: `azure-devops-${slug(v.organisation!)}`,
        server: {
          description: `Azure DevOps, organisation ${v.organisation!.trim()}`, transport: 'stdio', command: 'npx', args: ['-y', '@azure-devops/mcp', v.organisation!.trim(), '--authentication', 'pat'], env: ['PERSONAL_ACCESS_TOKEN'],
          basicFrom: { PERSONAL_ACCESS_TOKEN: { user: 'runner-next', secret: 'AZURE_DEVOPS_EXT_PAT' } },
        },
        secrets: {},
      }),
    },
  },
  {
    id: 'github', title: 'GitHub',
    summary: 'Issues, pull requests and checks of the repositories the token allows.',
    fields: [{ key: 'token', label: 'Personal access token', secret: true }],
    tokenHelp: { label: 'Create a token at GitHub', url: 'https://github.com/settings/personal-access-tokens' },
    build: v => ({
      name: 'github',
      server: { description: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_MCP_TOKEN}' }, env: ['GITHUB_MCP_TOKEN'] },
      secrets: { GITHUB_MCP_TOKEN: v.token!.trim() },
    }),
    settings: {
      secret: 'GITHUB_TOKEN', label: 'the GitHub token', omit: ['token'],
      build: () => ({
        name: 'github',
        server: { description: 'GitHub', transport: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_TOKEN}' }, env: ['GITHUB_TOKEN'] },
        secrets: {},
      }),
    },
  },
  {
    id: 'sentry', title: 'Sentry',
    summary: 'Read an error\'s details and where in the code it happened.',
    fields: [{ key: 'token', label: 'User auth token', secret: true }],
    tokenHelp: { label: 'Create a token at Sentry', url: 'https://sentry.io/settings/account/api/auth-tokens/' },
    build: v => ({
      name: 'sentry',
      server: { description: 'Sentry', transport: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Sentry-Bearer ${SENTRY_MCP_TOKEN}' }, env: ['SENTRY_MCP_TOKEN'] },
      secrets: { SENTRY_MCP_TOKEN: v.token!.trim() },
    }),
  },
  {
    id: 'figma', title: 'Figma',
    summary: 'Read a design\'s frames, sizes and colours from its link.',
    fields: [],
    note: 'Figma\'s server takes only a browser sign-in, which Runner Next cannot do yet.',
  },
];

export type ConnectorListing = Omit<ConnectorDef, 'build' | 'settings'> & { available: boolean; settings?: Omit<NonNullable<ConnectorDef['settings']>, 'build'> };

/** The catalog for a page to draw: no code in it. */
export function connectorCatalog(): ConnectorListing[] {
  return CONNECTORS.map(({ build, settings, ...c }) => {
    const { build: _build, ...shown } = settings ?? { build: undefined };
    return { ...c, available: build !== undefined, ...(settings ? { settings: shown as ConnectorListing['settings'] } : {}) };
  });
}

/** `settings`: built on the sign-in Settings holds, asking only for the fields that still matter. */
export function buildConnector(id: string, values: Record<string, unknown>, from: 'typed' | 'settings' = 'typed'): Built {
  const def = CONNECTORS.find(c => c.id === id);
  if (!def) throw new ConnectorError(`no connector ${id}`, 'unknown_connector');
  if (!def.build) throw new ConnectorError(`${def.title} cannot be connected yet: ${def.note ?? 'it needs a browser sign-in'}`, 'connector_not_available');
  if (from === 'settings' && !def.settings) throw new ConnectorError(`Settings has no sign-in ${def.title} can use; type its token`, 'connector_not_available');
  const dropped = from === 'settings' ? def.settings!.omit.filter(k => !def.settings!.fills?.includes(k)) : [];
  const given: Record<string, string> = {};
  for (const f of def.fields.filter(x => !dropped.includes(x.key))) {
    const v = values[f.key];
    if (typeof v !== 'string' || !v.trim()) throw new ConnectorError(`${def.title} needs ${f.label}`, 'connector_field_missing');
    given[f.key] = v;
  }
  const built = (from === 'settings' ? def.settings!.build : def.build)(given);
  return { ...built, server: { ...built.server, connector: def.id } };
}
