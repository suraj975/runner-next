import type { Links } from './links';
import type { ContinuableAgent, LinkRule, SessionCommand, SessionEvent, SessionState } from '@runner-next/core';

/** A job a session made (board 38), as its card in the chat shows it. */
export interface SessionJob { id: string; ticketKey: string; alsoCovers: string[]; repoId: string; title: string | null; status: string; phase: string | null }

/** What a runner's Claude Code has, for the Skills list of a session (board 39). */
export interface ClaudeSetup { skills: string[]; plugins: Array<{ id: string; name: string; skills: number }>; claudeMd: boolean }
export interface SessionSetup { runners: Array<{ id: string; name: string; lastSeenAt: string | null; setup: ClaudeSetup | null }>; defaults: { skillsOff: string[] } }
/** A session the person had with an agent on a runner's computer, to continue in Runner Next. */
export interface PastSession { provider: ContinuableAgent; id: string; title: string; cwd: string | null; branch: string | null; lastModified: string; size: number | null }
export type SessionRequestState = { status: 'pending' } | { status: 'done'; result: { sessions?: PastSession[] } } | { status: 'failed'; code: string; error: string };

export interface SessionFileInfo { path: string; size: number; modifiedAt: string }

export interface LinkRuleListing { rules: LinkRule[]; updatedBy: string | null; updatedAt: string | null }
import type { AgentAccount, ActionName, ConnectedMaker, ConnectorListing, JobConfig, JobEvent, JobState, ExtraRound, Lesson, LessonLook, LessonPhase, SettingSuggestion, Maker, MakerModel, McpServer, MessageAttachment, ModelInfo, OperatorCommand, ProviderName, RepoProfile, Skill, SkillPhase, Template } from '@runner-next/core';
import type { AttentionEntry, NewsEntry, NotificationSettings, NotificationsView } from './attention';

export interface PhaseRun { id: string; phaseId: string; attemptNo: number; state: string; sessionId: string | null; startedAt: string; endedAt: string | null; endReason: string | null }
export interface JobView {
  job: JobState;
  allowedActions: ActionName[];
  gateSubject: string | null;
  phaseRuns: PhaseRun[];
  lease: { holderId: string; driver: string; generation: number; expiresAt: string } | null;
  /** Whether the runner still holds the job's working copy; it goes a minute after the job is done or cancelled. */
  workingCopy: 'kept' | 'removed';
  worktree: { runner: string; path: string } | null;
  /** When the runner removed a finished job's worktree; its records stay. */
  worktreeRemovedAt: string | null;
  /** The session of yours that made the job (board 38); GET /jobs/:id only. */
  fromSession?: { id: string; title: string } | null;
  /** What links in the page are built from (plan 46); GET /jobs/:id only. */
  links?: Omit<Links, 'branch'>;
}
/** GET /jobs extras for the board and the job list: the ticket's title, the tool in use while running, and the diff size. */
export interface JobCard {
  title: string | null;
  now: { tool: string; target: string | null } | null;
  diff: { files: number; additions: number; deletions: number } | null;
  /** The job's open terminal: since when, and when it last printed; null with none open. */
  terminal?: { agent: string; openedAt: string; lastOutputAt: string | null } | null;
  /** When the job's last event happened. */
  movedAt?: string;
}
export interface StoredEvent { seq: number; event: JobEvent }
export interface ActivityItem { seq: number; phaseRunId: string | null; kind: 'text' | 'tool_use' | 'tool_result' | 'fix_offer'; payload: Record<string, unknown>; at: string }
export interface ArtifactMeta { artifactId: string; kind: string; revision: number; sha256: string; createdAt: string }
export interface SkillsView { phases: SkillPhase[]; effective: Skill[]; library: string[]; runners: Array<{ id: string; name: string; lastSeenAt: string | null }> }
export interface SkillHistory { revision: number; actor: string; createdAt: string; deleted: boolean }
export type McpServerBody = Omit<McpServer, 'name'>;
export type ServerTools = NonNullable<McpServer['tools']>;
export type ConnectorCheck = { ok: true; tools: ServerTools } | { ok: false; error: string };
/** A server set up in Codex or Claude Code on a runner's machine; never with a value. */
export interface FoundServer { source: 'codex' | 'claude-code'; name: string; saveAs: string; where: string; secrets: number; importable: boolean; why?: string }
export interface ImportedServer { source: 'codex' | 'claude-code'; name: string; saveAs: string; saved: boolean; enabled: boolean; tools: number; error: string | null }
/** A sign-in Settings already holds that a connector can use on one runner: what to show and suggest, never a token. */
export interface SettingsSignIn { shows: Record<string, string>; suggests: Record<string, string> }
export interface PreparedConnector { name: string; server: Partial<McpServerBody>; secrets: string[] }
type ConnectorRequestState<T> = { status: 'pending' } | { status: 'done'; result: T } | { status: 'failed'; code: string; error: string };
export interface McpServerView extends McpServer {
  revision: number; updatedBy: string; updatedAt: string;
  history: Array<{ revision: number; actor: string; createdAt: string; deleted: boolean; enabled: boolean }>;
}
export interface McpServersListing {
  builtIn: Array<{ name: string; title: string; where: string; detail: string }>;
  servers: McpServerView[]; phases: SkillPhase[]; providers: Array<'claude' | 'codex'>;
}
export interface SkillTemplateView { name: string; title: string; description: string; skills: string[]; source: 'shipped' | 'library'; updatedBy?: string; updatedAt?: string }
/** The models one agent offers: the runner's own list, or the built-in one until a runner reports. */
/** What the page may ask of a session (plan 66); the runner's commands are its own. */
/** A message names its files by the ids `uploadSessionFile` gave them. */
export type SessionUserCommand = Extract<SessionCommand, { type: 'configure' | 'rename' | 'stop' | 'archive' }> | { type: 'send'; text: string; files?: string[] };
/** `repoIds`: a connected maker works only in these projects; an agent without it works in all of them. */
export interface AgentModels { provider: ProviderName; source: 'runner' | 'builtin' | 'maker'; label?: string; models: ModelInfo[]; repoIds?: string[] }
/** A connected maker, and the runners its key has not reached. */
export interface MakerView extends ConnectedMaker { keyMissingOn: string[] }
export interface CodexVersions { newest: string | null; runners: Array<{ id: string; name: string; version: string; old: boolean }> }
/** `network`: whether the agent holds commands to the allowed domains on that runner; when not, its jobs run with the network off. */
export interface AgentStatus { signedIn: boolean; detail: string; network?: { ok: boolean; detail: string }; account?: AgentAccount }
export interface SignIn {
  id: string; runnerId: string; provider: 'claude' | 'codex'; status: 'pending' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'expired';
  url: string | null; userCode: string | null; needsCode: boolean; detail: string | null;
}
/** A named value kept on one runner for the added MCP servers that name it; the value itself never comes back. */
export interface RunnerSecret {
  name: string; status: 'set' | 'pending' | 'not_delivered'; source: 'saved' | 'environment';
  setBy: string | null; setAt: string | null; usedBy: string[]; deleting: boolean; detail: string | null;
}
export type TicketToolId = 'jira' | 'asana' | 'notion' | 'linear' | 'github';
/** The tools a job's ticket can come from (plan 72), and the next free name for a job with no key of its own. */
export interface TicketToolsView { tools: Array<{ id: TicketToolId; connected: boolean }>; nextName: string }
export type TicketLookup =
  | { state: 'found'; tool: TicketToolId; key: string | null; nextName: string; url: string; title: string; status: string; subtasks: number; comments: number; images: number; files: number }
  | { state: 'connect'; tool: TicketToolId }
  | { state: 'choose'; tools: TicketToolId[] };
export interface JiraConnection {
  site: { baseUrl: string; email: string; from: 'config' | 'settings' } | null;
  token: 'saved' | 'environment' | 'missing';
}
export interface RunnerView {
  id: string; name: string; lastSeenAt: string | null; agents: Partial<Record<'claude' | 'codex' | 'pi', AgentStatus>>; signIns: SignIn[]; secrets: RunnerSecret[];
  /** Its desktop app (board 42); null on a runner that cannot open it. */
  desktop: { open: boolean; atSignIn: boolean | null } | null;
}
export type DesktopAsk = { kind: 'open' } | { kind: 'atSignIn'; on: boolean };
export interface Repo { id: string; name: string; profile: RepoProfile; profileRevision: number }
/** The domains the agent's sandbox may reach: `shared` in all repos, `repos` each repo's own list from its profile. */
/** How often a job was built, why again, and the look for lessons it led to (plan 84). */
export interface JobRounds { builds: number; rounds: ExtraRound[]; look: LessonLook | null }
export type LessonChange = { text?: string; repoId?: string | null; phases?: LessonPhase[] };
export interface AllowedDomainListing { shared: Array<{ host: string; addedBy: string; addedAt: string }>; repos: Array<{ repoId: string; hosts: string[] }> }
/** An operator's comment on lines of the change: a draft until sent to Fix, then answered by the agent. */
export interface OperatorComment {
  id: string; jobId: string;
  file: string; startLine: number; endLine: number; commit: string; quote: string; body: string;
  status: 'draft' | 'sent' | 'answered';
  batchId: string | null;
  answer: { outcome: 'addressed' | 'not_changed'; note: string; commit: string | null } | null;
  createdBy: string; createdAt: string; updatedBy: string; updatedAt: string;
}
export type CommentDraft = Pick<OperatorComment, 'file' | 'startLine' | 'endLine' | 'commit' | 'quote' | 'body'>;
/** Commands the UI sends; the server fills in a message id, and attaches the drafts named in commentIds. */
/** `attachmentIds`: files uploaded with api.upload; the server attaches them. */
export type Command = Exclude<OperatorCommand, { type: 'createJob' | 'message' | 'sendBackToFix' | 'updatePlan' | 'continueJob' | 'answer' | 'askBack' | 'addTicket' }>
  | { type: 'message'; body: string; attachmentIds?: string[] } | { type: 'updatePlan'; body: string; then: 'approve' | 'fix' } | { type: 'sendBackToFix'; body: string; commentIds?: string[]; attachmentIds?: string[] }
  | { type: 'continueJob'; body: string; attachmentIds?: string[]; prCommentIds?: string[]; replyOnPr?: boolean } | { type: 'answer'; questionId: string; answer: string; attachmentIds?: string[] }
  | { type: 'askBack'; questionId: string; body: string; attachmentIds?: string[] };

const KEY = 'runner-next.settings';

export interface Settings { url: string; token: string }

export function loadSettings(): Settings | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? JSON.parse(raw) as Settings : null;
  } catch {
    return null;
  }
}

export function saveSettings(s: Settings | null): void {
  if (s) localStorage.setItem(KEY, JSON.stringify(s));
  else localStorage.removeItem(KEY);
}

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

/** Where the control plane probably is: the host the page was opened on (a phone's view of the Mac), at port 4100. */
export function defaultControlPlaneUrl(loc: { protocol: string; hostname: string }): string {
  const host = loc.hostname === 'localhost' ? '127.0.0.1' : loc.hostname;
  return `${loc.protocol}//${host}:4100`;
}

export async function request<T>(method: string, path: string, body?: unknown, settings = loadSettings()): Promise<T> {
  if (!settings) throw new ApiError(401, 'unauthorized', 'not signed in');
  const res = await fetch(settings.url.replace(/\/$/, '') + path, {
    method,
    headers: { authorization: `Bearer ${settings.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: { code?: string; message?: string } | null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    // Usually the web app's own address given as the control plane's.
    throw new ApiError(res.status, 'not_control_plane', `${settings.url.replace(/\/$/, '')} is not the control plane: it answered with a web page. The control plane usually runs on port 4100.`);
  }
  if (!res.ok) throw new ApiError(res.status, data?.code ?? 'http_error', data?.message ?? res.statusText);
  return data as T;
}

/** A stored file (a UI check screenshot) as an object URL; images cannot send the token themselves. */
export async function fileObjectUrl(artifactId: string, fileId: string, settings = loadSettings()): Promise<string> {
  if (!settings) throw new ApiError(401, 'unauthorized', 'not signed in');
  const res = await fetch(`${settings.url.replace(/\/$/, '')}/artifacts/${artifactId}/files/${fileId}`, { headers: { authorization: `Bearer ${settings.token}` } });
  if (!res.ok) throw new ApiError(res.status, 'file_not_found', res.statusText);
  return URL.createObjectURL(await res.blob());
}

/** A file a session made (plan 66), as an object URL; a frame cannot send the token itself. */
export async function sessionFileUrl(sessionId: string, path: string, settings = loadSettings()): Promise<string> {
  if (!settings) throw new ApiError(401, 'unauthorized', 'not signed in');
  const res = await fetch(`${settings.url.replace(/\/$/, '')}/sessions/${encodeURIComponent(sessionId)}/files/content?path=${encodeURIComponent(path)}`, { headers: { authorization: `Bearer ${settings.token}` } });
  if (!res.ok) throw new ApiError(res.status, 'session_file_not_found', res.statusText);
  return URL.createObjectURL(await res.blob());
}

/** A file the operator sent with a message, as an object URL; images cannot send the token themselves. */
export async function uploadObjectUrl(jobId: string, uploadId: string, settings = loadSettings()): Promise<string> {
  if (!settings) throw new ApiError(401, 'unauthorized', 'not signed in');
  const res = await fetch(`${settings.url.replace(/\/$/, '')}/jobs/${jobId}/uploads/${uploadId}`, { headers: { authorization: `Bearer ${settings.token}` } });
  if (!res.ok) throw new ApiError(res.status, 'upload_not_found', res.statusText);
  return URL.createObjectURL(await res.blob());
}

/** A file the person uploaded, as an object URL: the files they sent in a session. */
export async function ownUploadObjectUrl(uploadId: string, settings = loadSettings()): Promise<string> {
  if (!settings) throw new ApiError(401, 'unauthorized', 'not signed in');
  const res = await fetch(`${settings.url.replace(/\/$/, '')}/uploads/${uploadId}`, { headers: { authorization: `Bearer ${settings.token}` } });
  if (!res.ok) throw new ApiError(res.status, 'upload_not_found', res.statusText);
  return URL.createObjectURL(await res.blob());
}

/** Uploads a file for the next message of a session (plan 66). */
export async function uploadSessionFile(sessionId: string, file: File, settings = loadSettings()): Promise<MessageAttachment> {
  const r = await request<{ upload: MessageAttachment }>('POST', `/sessions/${encodeURIComponent(sessionId)}/uploads`, { name: file.name, type: file.type, dataBase64: await base64Of(file) }, settings);
  return r.upload;
}

function base64Of(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error ?? new Error('the file could not be read'));
    r.readAsDataURL(file);
  });
}

/**
 * Uploads a file and returns it with its id: for the chat box, a job's upload for a command's attachmentIds; without a
 * job, the operator's pending upload for New job's attachmentIds.
 */
export async function uploadFile(jobId: string | null, file: File, settings = loadSettings()): Promise<MessageAttachment> {
  const r = await request<{ upload: MessageAttachment }>('POST', jobId === null ? '/uploads' : `/jobs/${jobId}/uploads`, { name: file.name, type: file.type, dataBase64: await base64Of(file) }, settings);
  return r.upload;
}

export type Outcome = 'merged' | 'open' | 'closed' | 'stopped' | 'no_pr' | 'going';

export interface TimelineJob {
  jobId: string; ticketKey: string; from: string; outcome: 'merged' | 'open' | 'closed';
  openMinutes: number; workMinutes: number;
  /** Minutes after the start, as each step's `at`. */
  prAt: number | null;
  files: number; additions: number; deletions: number; usd: number; sentBack: number;
  steps: Array<{ kind: 'analysis' | 'implementation' | 'verification' | 'browser' | 'review' | 'push' | 'chat'; at: number; minutes: number }>;
}

/** Plan 67: the person's work on this board over a period. */
export interface Dashboard {
  from: string; to: string;
  tokens: { input: number; output: number; cached: number; usd: number; unpriced: number };
  models: string[];
  /** Every model ever used, the first first. */
  everyModel: string[];
  daily: Array<{ day: string; output: Record<string, number>; usd: number; finished: number }>;
  jobs: { started: number; planned: number; withPr: number; merged: number; done: number; cancelled: number; open: number; hoursToDone: number | null };
  agent: { runs: number; minutes: number };
  sessions: { count: number; turns: number; usd: number };
  stages: Array<{ stage: string; usd: number; output: number }>;
  repos: Array<{ id: string; name: string; started: number; done: number; usd: number }>;
  /** Monday first; eight three-hour slots from midnight, in the page's time zone. */
  heat: number[][];
  quality: { firstPlans: number; plans: number; sendBacks: number; criteria: Record<string, number> };
  top: Array<{ jobId: string; ticketKey: string; status: string; usd: number; output: number }>;
  /** Middle values in minutes over the period's finished jobs; null when none finished (plan 81). */
  usual: {
    jobs: number; steps: Record<'analysis' | 'plan' | 'implementation' | 'verification' | 'browser' | 'review', number | null>;
    workMinutes: number; openMinutes: number; toPrMinutes: number | null; prToDoneMinutes: number | null; files: number | null;
  } | null;
  files: { files: number; additions: number; deletions: number; kinds: Partial<Record<'modified' | 'added' | 'deleted' | 'renamed', number>> };
  /** Minutes by when they happened, and the files of the pull requests first made that day; the days of `daily` (plan 83). */
  calendar: Array<{ day: string; work: number; browser: number; files: number }>;
  /** What came of the period's jobs, with their agents' minutes by kind; only those with a job (plan 83). */
  outcomes: Array<{ outcome: Outcome; jobs: number; minutes: Partial<Record<TimelineJob['steps'][number]['kind'], number>> }>;
  /** The jobs with a pull request, the first started first (plan 82). */
  timeline: TimelineJob[];
  browser: {
    minutes: number; checks: number; looks: number; usualCheck: number | null; longChecks: number; longMinutes: number; usd: number;
    daily: Array<{ day: string; checks: number; looks: number }>;
    tickets: Array<{ ticketKey: string; usd: number }>;
    stops: Array<{ reason: string; n: number }>;
  };
}

export const api = {
  dashboard: (q: { days: number; repoId?: string; tz: number }) =>
    request<Dashboard>('GET', `/dashboard?${new URLSearchParams({ days: String(q.days), tz: String(q.tz), ...(q.repoId ? { repoId: q.repoId } : {}) })}`),
  templates: () => request<{ templates: Template[] }>('GET', '/templates').then(r => r.templates),
  signInCode: () => request<{ code: string }>('POST', '/auth/codes').then(r => r.code),
  ticketTools: () => request<TicketToolsView>('GET', '/connections/tickets'),
  connectTicketTool: (tool: TicketToolId, value: string) => request<TicketToolsView & { as: string }>('PUT', `/connections/tickets/${tool}/token`, { value }),
  disconnectTicketTool: (tool: TicketToolId) => request<TicketToolsView>('DELETE', `/connections/tickets/${tool}/token`),
  lookupTicket: (ticket: string, tool?: TicketToolId) => request<TicketLookup>('POST', '/tickets/lookup', { ticket, ...(tool ? { tool } : {}) }),
  jira: () => request<JiraConnection>('GET', '/connections/jira'),
  saveJiraSite: (site: { baseUrl: string; email: string }) => request<JiraConnection>('PUT', '/connections/jira/site', site),
  saveJiraToken: (value: string) => request<JiraConnection>('PUT', '/connections/jira/token', { value }),
  removeJiraToken: () => request<JiraConnection>('DELETE', '/connections/jira/token'),
  testJira: () => request<{ ok: true; as: string }>('POST', '/connections/jira/test'),
  models: () => request<{ agents: AgentModels[] }>('GET', '/models').then(r => r.agents),
  codex: () => request<CodexVersions>('GET', '/codex'),
  updateCodex: (runnerId: string) => request<{ requestId: string }>('POST', `/runners/${encodeURIComponent(runnerId)}/codex-update`, {}).then(r => r.requestId),
  codexUpdate: (id: string) => request<{ status: 'pending' } | { status: 'done'; result: { version: string } } | { status: 'failed'; code: string; error: string }>('GET', `/codex-updates/${encodeURIComponent(id)}`),
  makers: () => request<{ makers: MakerView[] }>('GET', '/makers').then(r => r.makers),
  saveMaker: (id: Maker, body: { key?: string; baseUrl?: string; label?: string; models: MakerModel[]; repoIds: string[] }) => request<{ makers: MakerView[] }>('PUT', `/makers/${id}`, body).then(r => r.makers),
  removeMaker: (id: Maker) => request<{ makers: MakerView[] }>('DELETE', `/makers/${id}`).then(r => r.makers),
  runners: () => request<{ runners: RunnerView[] }>('GET', '/runners').then(r => r.runners),
  desktopRequest: (runnerId: string, ask: DesktopAsk) => request<{ requestId: string }>('POST', `/runners/${encodeURIComponent(runnerId)}/desktop`, ask).then(r => r.requestId),
  desktopRequestState: (id: string) => request<{ status: 'pending' } | { status: 'done' } | { status: 'failed'; code: string; error: string }>('GET', `/desktop-requests/${encodeURIComponent(id)}`),
  startSignIn: (runnerId: string, provider: 'claude' | 'codex') => request<{ signIn: SignIn }>('POST', `/runners/${runnerId}/sign-ins`, { provider }).then(r => r.signIn),
  signIn: (id: string) => request<{ signIn: SignIn }>('GET', `/sign-ins/${id}`).then(r => r.signIn),
  sendSignInCode: (id: string, code: string) => request<{ signIn: SignIn }>('POST', `/sign-ins/${id}/code`, { code }).then(r => r.signIn),
  setSecret: (runnerId: string, name: string, value: string) => request<{ secret: RunnerSecret }>('PUT', `/runners/${encodeURIComponent(runnerId)}/secrets/${encodeURIComponent(name)}`, { value }).then(r => r.secret),
  deleteSecret: (runnerId: string, name: string) => request<{ deleting: string }>('DELETE', `/runners/${encodeURIComponent(runnerId)}/secrets/${encodeURIComponent(name)}`),
  cancelSignIn: (id: string) => request<{ signIn: SignIn }>('POST', `/sign-ins/${id}/cancel`, {}).then(r => r.signIn),
  attention: () => request<{ attention: AttentionEntry[]; news: NewsEntry[] }>('GET', '/attention'),
  notifications: () => request<NotificationsView>('GET', '/me/notifications'),
  saveNotifications: (settings: NotificationSettings) => request<NotificationsView>('PUT', '/me/notifications', settings),
  setNotificationWebhook: (url: string) => request<NotificationsView>('PUT', '/me/notifications/webhook', { url }),
  removeNotificationWebhook: () => request<NotificationsView>('DELETE', '/me/notifications/webhook'),
  testNotification: () => request<{ sent: true }>('POST', '/me/notifications/test', {}),
  jobs: () => request<{ jobs: JobState[]; cards: Record<string, JobCard> }>('GET', '/jobs'),
  jobsByKey: (key: string) => request<{ jobs: JobState[]; cards: Record<string, JobCard> }>('GET', `/jobs?ticketKey=${encodeURIComponent(key)}`),
  job: (id: string) => request<JobView>('GET', `/jobs/${id}`),
  events: (id: string) => request<{ events: StoredEvent[] }>('GET', `/jobs/${id}/events?limit=1000`).then(r => r.events),
  activity: (id: string) => request<{ items: ActivityItem[] }>('GET', `/jobs/${id}/activity?limit=1000`).then(r => r.items),
  command: (id: string, command: Command) => request<{ job: JobState }>('POST', `/jobs/${id}/commands`, command),
  addLookToEvidence: (id: string, questionId: string) => request<{ job: JobState; artifactId: string }>('POST', `/jobs/${id}/browser-questions/${encodeURIComponent(questionId)}/evidence`),
  artifacts: (id: string) => request<{ artifacts: ArtifactMeta[] }>('GET', `/jobs/${id}/artifacts`).then(r => r.artifacts),
  artifact: (artifactId: string) => request<{ kind: string; revision: number; content: string }>('GET', `/artifacts/${artifactId}`),
  comments: (id: string) => request<{ comments: OperatorComment[] }>('GET', `/jobs/${id}/comments`).then(r => r.comments),
  createComment: (id: string, draft: CommentDraft) => request<{ comment: OperatorComment }>('POST', `/jobs/${id}/comments`, draft).then(r => r.comment),
  updateComment: (id: string, commentId: string, body: string) => request<{ comment: OperatorComment }>('PUT', `/jobs/${id}/comments/${commentId}`, { body }).then(r => r.comment),
  deleteComment: (id: string, commentId: string) => request<null>('DELETE', `/jobs/${id}/comments/${commentId}`),
  revisePlan: (id: string, content: string) => request<{ job: JobState }>('POST', `/jobs/${id}/plan`, { content }),
  /** At the plan approval: the control plane reads the ticket from its tool and the agent revises the plan to cover it (plan 64). */
  addTicket: (id: string, ticketKey: string) => request<{ job: JobState }>('POST', `/jobs/${id}/tickets`, { ticketKey }),
  createJob: (body: { ticket?: string; tool?: TicketToolId; name?: string; repoId: string; templateId: string; ticketText?: string; config?: Partial<JobConfig>; attachmentIds?: string[]; alsoCovers?: string[] }) =>
    request<{ job: JobState }>('POST', '/jobs', body),
  uploadPending: (file: File) => uploadFile(null, file),
  repos: () => request<{ repos: Repo[] }>('GET', '/repos').then(r => r.repos),
  sessions: (archived = false) => request<{ sessions: SessionState[] }>('GET', `/sessions${archived ? '?archived=1' : ''}`).then(r => r.sessions),
  newSession: (body: { continue?: { runnerId: string; provider: ContinuableAgent; agentSessionId: string; path: string; title: string } } = {}) => request<{ session: SessionState }>('POST', '/sessions', body).then(r => r.session),
  deleteSession: (id: string) => request<{ deleted: string }>('DELETE', `/sessions/${encodeURIComponent(id)}`),
  sessionSetup: () => request<SessionSetup>('GET', '/sessions/setup'),
  setSessionDefaults: (skillsOff: string[]) => request<{ skillsOff: string[] }>('PUT', '/sessions/defaults', { skillsOff }),
  askAgentSessions: (runnerId: string) => request<{ requestId: string }>('POST', '/sessions/agent-sessions', { runnerId }).then(r => r.requestId),
  sessionRequest: (id: string) => request<SessionRequestState>('GET', `/session-requests/${encodeURIComponent(id)}`),
  session: (id: string) => request<{ session: SessionState; events: SessionEvent[]; links: Links; jobs: SessionJob[] }>('GET', `/sessions/${encodeURIComponent(id)}`),
  sessionFiles: (id: string) => request<{ files: SessionFileInfo[] }>('GET', `/sessions/${encodeURIComponent(id)}/files`).then(r => r.files),
  sessionCommand: (id: string, command: SessionUserCommand) => request<{ session: SessionState }>('POST', `/sessions/${encodeURIComponent(id)}/commands`, command).then(r => r.session),
  createRepo: (body: unknown) => request<Repo>('POST', '/repos', body),
  updateRepo: (id: string, body: unknown) => request<Repo>('PUT', `/repos/${id}`, body),
  skills: () => request<SkillsView>('GET', '/skills'),
  skill: (name: string) => request<{ skill: Skill | null; history: SkillHistory[] }>('GET', `/skills/${encodeURIComponent(name)}`),
  saveSkill: (name: string, markdown: string, keepAsWritten?: boolean) => request<{ skill: Skill }>('PUT', `/skills/${encodeURIComponent(name)}`, { markdown, ...(keepAsWritten ? { keepAsWritten } : {}) }),
  resetSkill: (name: string) => request<{ removed: string }>('DELETE', `/skills/${encodeURIComponent(name)}`),
  skillTemplates: () => request<{ templates: SkillTemplateView[] }>('GET', '/skill-templates').then(r => r.templates),
  saveSkillTemplate: (name: string, body: { title: string; description: string; skills: string[] }) =>
    request<{ template: SkillTemplateView }>('PUT', `/skill-templates/${encodeURIComponent(name)}`, body),
  deleteSkillTemplate: (name: string) => request<{ removed: string }>('DELETE', `/skill-templates/${encodeURIComponent(name)}`),
  mcpServers: () => request<McpServersListing>('GET', '/mcp-servers'),
  saveMcpServer: (name: string, body: Partial<McpServerBody>) => request<{ server: McpServerView }>('PUT', `/mcp-servers/${encodeURIComponent(name)}`, body),
  deleteMcpServer: (name: string) => request<{ removed: string }>('DELETE', `/mcp-servers/${encodeURIComponent(name)}`),
  connectors: () => request<{ connectors: ConnectorListing[] }>('GET', '/connectors'),
  prepareConnector: (runnerId: string, connector: string, values: Record<string, string>, fromSettings?: true) =>
    request<PreparedConnector>('POST', `/runners/${encodeURIComponent(runnerId)}/connectors/prepare`, { connector, values, ...(fromSettings ? { fromSettings } : {}) }),
  connectorSettings: (runnerId: string) => request<{ signIns: Record<string, SettingsSignIn> }>('GET', `/runners/${encodeURIComponent(runnerId)}/connectors/settings`),
  testConnector: (runnerId: string, server: Partial<McpServerBody> & { name: string }) =>
    request<{ requestId: string }>('POST', `/runners/${encodeURIComponent(runnerId)}/connectors/test`, { server }),
  scanConnectors: (runnerId: string) => request<{ requestId: string }>('POST', `/runners/${encodeURIComponent(runnerId)}/connectors/scan`, {}),
  importConnectors: (runnerId: string, body: { items: Array<{ source: string; name: string }>; access: 'read' | 'write'; phases: string[]; providers: string[] }) =>
    request<{ requestId: string }>('POST', `/runners/${encodeURIComponent(runnerId)}/connectors/import`, body),
  /** Waits for a runner's answer to a test, a scan or an import; the control plane gives up after 90 seconds. */
  connectorResult: async <T,>(requestId: string): Promise<T> => {
    for (;;) {
      const state = await request<ConnectorRequestState<T>>('GET', `/connector-requests/${encodeURIComponent(requestId)}`);
      if (state.status === 'done') return state.result;
      if (state.status === 'failed') throw new ApiError(504, state.code, state.error);
      await new Promise(r => setTimeout(r, 700));
    }
  },
  lessons: (q: { state?: Lesson['state']; repoId?: string; jobId?: string } = {}) =>
    request<{ lessons: Lesson[] }>('GET', `/lessons${Object.keys(q).length ? `?${new URLSearchParams(q as Record<string, string>)}` : ''}`).then(r => r.lessons),
  keepLesson: (id: string, edit: LessonChange = {}) => request<Lesson>('POST', `/lessons/${encodeURIComponent(id)}/keep`, edit),
  dropLesson: (id: string) => request<Lesson>('POST', `/lessons/${encodeURIComponent(id)}/drop`),
  editLesson: (id: string, edit: LessonChange) => request<Lesson>('PATCH', `/lessons/${encodeURIComponent(id)}`, edit),
  removeLesson: (id: string) => request<Lesson>('DELETE', `/lessons/${encodeURIComponent(id)}`),
  writeLesson: (body: { text: string; repoId: string | null; phases: LessonPhase[] }) => request<Lesson>('POST', '/lessons', body),
  /** The last look through all past jobs (plan 84), or null. */
  pastLook: () => request<{ past: LessonLook | null }>('GET', '/lesson-looks').then(r => r.past),
  lookThroughPast: () => request<LessonLook>('POST', '/lesson-looks'),
  jobRounds: (id: string) => request<JobRounds>('GET', `/jobs/${encodeURIComponent(id)}/rounds`),
  settingSuggestions: () => request<{ suggestions: SettingSuggestion[] }>('GET', '/setting-suggestions').then(r => r.suggestions),
  applySetting: (key: string) => request<{ changed: string[] }>('POST', `/setting-suggestions/${encodeURIComponent(key)}/apply`),
  hideSetting: (key: string) => request<unknown>('POST', `/setting-suggestions/${encodeURIComponent(key)}/hide`),
  allowedDomains: () => request<AllowedDomainListing>('GET', '/settings/allowed-domains'),
  linkRules: () => request<LinkRuleListing>('GET', '/settings/link-rules'),
  saveLinkRules: (rules: LinkRule[]) => request<LinkRuleListing>('PUT', '/settings/link-rules', { rules }),
  addAllowedDomain: (host: string, repoId?: string) => request<{ host: string; repoId: string | null }>('POST', '/settings/allowed-domains', { host, ...(repoId ? { repoId } : {}) }),
  removeAllowedDomain: (host: string, repoId?: string) =>
    request<{ removed: string; repoId: string | null; stillAllowedIn: string[] }>('DELETE', '/settings/allowed-domains', { host, ...(repoId ? { repoId } : {}) }),
};
