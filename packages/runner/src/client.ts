import type { CodexUpdateAnswer } from './codex-update.js';
import type { DesktopAnswer, DesktopRequest, DesktopState } from './desktop.js';
import type { LookWork, AgentAccount, ConnectedMaker, Environment, JobId, JobState, KeptLesson, McpServer, MessageAttachment, ModelInfo, PhaseRunId, RepoProfile, Skill } from '@runner-next/core';
import type { PendingSecret } from './secrets.js';
import type { ConnectorAnswer, ConnectorRequest } from './connector-requests.js';
import type { SessionFile, SessionRequest, SessionWork } from './sessions.js';
import type { ClaudeSetup } from './claude-setup.js';
import type { OperatorWords } from './operator-words.js';

export class ControlPlaneError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) {
    super(message);
    this.name = 'ControlPlaneError';
  }
}

export class StaleLeaseError extends ControlPlaneError {
  constructor(message: string) {
    super('stale_lease', 409, message);
    this.name = 'StaleLeaseError';
  }
}

export interface Claim {
  job: JobState;
  generation: number;
  leaseTtlSeconds: number;
  repo: { id: string; name: string; profile: RepoProfile };
  /** What the job's sandbox may reach now: the domains allowed in all repos and its repo's own. */
  allowedDomains?: string[];
}

export interface Inbox {
  job: JobState;
  messages: Array<{ messageId: string; body: string; attachments?: MessageAttachment[] }>;
  builderSessionId: string | null;
  /** The agent that owns the builder session; null for sessions bound before plan 14. */
  builderProvider?: string | null;
  /** The job's environment with its apps as the repo lists it now, which may be newer than the profile the job was claimed with. */
  preview?: Environment | null;
  /** The domains allowed in all repos and the repo's own, as they are now; a phase, a chat turn or a terminal takes the list when it starts. */
  allowedDomains?: string[];
  /** The job's skill template (the job's, else the repo's); null when the control plane does not know that name. */
  skillTemplate?: { name: string; skills: string[] } | null;
  /** The lessons the operator kept for the job's repo, then those for every repo (plan 39). */
  lessons?: KeptLesson[];
}

export interface LatestArtifact { artifactId: string; revision: number; content: string; seq: number }

export type ActivityItem = { kind: 'text' | 'tool_use' | 'tool_result' | 'fix_offer'; payload: unknown };

export class ControlPlaneClient {
  private readonly base: string;
  constructor(private readonly cfg: { controlPlaneUrl: string; token: string }, private readonly fetchImpl: typeof fetch = fetch) {
    this.base = cfg.controlPlaneUrl.replace(/\/$/, '');
  }

  private async call<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<{ status: number; body: T }> {
    const res = await this.fetchImpl(this.base + path, {
      method,
      headers: { authorization: `Bearer ${this.cfg.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    const parsed = text ? JSON.parse(text) : null;
    if (res.status >= 400) {
      const code = parsed?.code ?? 'http_error';
      const message = `${method} ${path}: ${res.status} ${code}: ${parsed?.message ?? ''}`;
      if (code === 'stale_lease') throw new StaleLeaseError(message);
      throw new ControlPlaneError(code, res.status, message);
    }
    return { status: res.status, body: parsed as T };
  }

  async hello(body: { name: string; repoIds: string[]; capabilities: string[]; toolchain: Record<string, string>; skills?: Skill[]; dataDir?: string; models?: Record<string, ModelInfo[]>; agents?: Record<string, { signedIn: boolean; detail: string; network?: { ok: boolean; detail: string }; account?: AgentAccount }>; envNames?: string[]; repoWeb?: Record<string, { provider: 'github' | 'azure-devops'; web: string }>; claudeSetup?: ClaudeSetup; desktop?: DesktopState | null }): Promise<{ runnerId: string }> {
    return (await this.call<{ runnerId: string }>('POST', '/runner/hello', body)).body;
  }

  /** A token the UI check session uses for the MCP server: this job only, until the session ends. */
  async uiCheckToken(jobId: JobId, generation: number): Promise<{ token: string; tokenId: string }> {
    return (await this.call<{ token: string; tokenId: string }>('POST', `/runner/jobs/${jobId}/ui-check-token`, { generation })).body;
  }

  async uiCheckFiles(jobId: JobId, generation: number, files: Array<{ name: string; mimeType: string; base64: string }>): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/ui-check-files`, { generation, files });
  }

  /** The screenshots a Chrome question's session saved, kept with its answer (plan 52). */
  async browserQuestionFiles(jobId: JobId, generation: number, questionId: string, files: Array<{ name: string; mimeType: string; base64: string }>): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/browser-question-files`, { generation, questionId, files });
  }

  async revokeUiCheckToken(jobId: JobId, generation: number, tokenId: string): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/ui-check-token/revoke`, { generation, tokenId });
  }

  /** Skills saved on the web UI; they replace this runner's skills of the same name. */
  async librarySkills(): Promise<Skill[]> {
    return (await this.call<{ skills: Skill[] }>('GET', '/runner/skills')).body.skills;
  }

  /** The enabled servers added on the MCP servers page; each phase takes the ones for its phase and agent. */
  async mcpServers(): Promise<McpServer[]> {
    return (await this.call<{ servers: McpServer[] }>('GET', '/runner/mcp-servers')).body.servers;
  }

  /** Sessions with messages for this runner, or a turn it should stop (plan 66). */
  async sessionWork(repoIds: string[]): Promise<SessionWork[]> {
    return (await this.call<{ sessions: SessionWork[] }>('GET', `/runner/sessions/work?repoIds=${encodeURIComponent(repoIds.join(','))}`)).body.sessions;
  }

  async sessionCommand(id: string, body: unknown): Promise<void> {
    await this.call('POST', `/runner/sessions/${encodeURIComponent(id)}/commands`, body);
  }

  async sessionRequests(): Promise<SessionRequest[]> {
    return (await this.call<{ requests: SessionRequest[] }>('GET', '/runner/session-requests')).body.requests;
  }

  async answerSessionRequest(id: string, body: { answer: unknown } | { error: string }): Promise<void> {
    await this.call('POST', `/runner/session-requests/${encodeURIComponent(id)}`, body);
  }

  /** A file the person sent with a message of this session. */
  async sessionUpload(id: string, uploadId: string): Promise<Buffer> {
    const res = await this.fetchImpl(`${this.base}/runner/sessions/${encodeURIComponent(id)}/uploads/${encodeURIComponent(uploadId)}`, {
      headers: { authorization: `Bearer ${this.cfg.token}` },
    });
    if (!res.ok) throw new ControlPlaneError('upload_failed', res.status, `upload ${uploadId}: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async sessionKey(id: string): Promise<string> {
    return (await this.call<{ token: string }>('POST', `/runner/sessions/${encodeURIComponent(id)}/key`, {})).body.token;
  }

  async sessionFile(id: string, file: SessionFile): Promise<void> {
    await this.call('POST', `/runner/sessions/${encodeURIComponent(id)}/files`, file);
  }

  async claim(repoIds: string[]): Promise<Claim | null> {
    const r = await this.call<Claim>('POST', '/runner/claim', { repoIds });
    return r.status === 204 ? null : r.body;
  }

  async renew(jobId: JobId, generation: number): Promise<boolean> {
    try {
      await this.call('POST', `/runner/jobs/${jobId}/lease/renew`, { generation });
      return true;
    } catch (e) {
      if (e instanceof StaleLeaseError) return false;
      throw e;
    }
  }

  /** The UI check phase's result with its screenshots (base64), stored as the phase's output. */
  async submitUiCheck(jobId: JobId, generation: number, phaseRunId: PhaseRunId, check: Record<string, unknown>): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/ui-check`, { generation, phaseRunId, check });
  }

  /** Agent sign-ins the operator started for this runner that are still open, with a pasted code handed over once. */
  async listSignIns(): Promise<Array<{ id: string; provider: 'claude' | 'codex' | 'pi'; status: string; code: string | null }>> {
    return (await this.call<{ signIns: Array<{ id: string; provider: 'claude' | 'codex' | 'pi'; status: string; code: string | null }> }>('GET', '/runner/sign-ins')).body.signIns;
  }

  async updateSignIn(id: string, body: Record<string, unknown>): Promise<void> {
    await this.call('POST', `/runner/sign-ins/${id}`, body);
  }

  /** Secrets the operator set or deleted for this runner and it has not confirmed, and every variable name the added servers use. */
  async pendingSecrets(): Promise<{ secrets: PendingSecret[]; names: string[] }> {
    return (await this.call<{ secrets: PendingSecret[]; names: string[] }>('GET', '/runner/secrets')).body;
  }

  async confirmSecret(name: string, body: { outcome: 'stored' | 'deleted' | 'failed'; revision: number; detail?: string }): Promise<void> {
    await this.call('POST', `/runner/secrets/${name}`, body);
  }

  async makers(): Promise<ConnectedMaker[]> {
    return (await this.call<{ makers: ConnectedMaker[] }>('GET', '/runner/makers')).body.makers;
  }

  /** What the Connectors page asked of this runner since the last poll: a test, a scan or an import (plan 58). */
  async codexUpdates(): Promise<Array<{ id: string }>> {
    return (await this.call<{ requests: Array<{ id: string }> }>('GET', '/runner/codex-updates')).body.requests;
  }

  async answerCodexUpdate(id: string, body: CodexUpdateAnswer): Promise<void> {
    await this.call('POST', `/runner/codex-updates/${encodeURIComponent(id)}`, body);
  }

  async desktopRequests(): Promise<DesktopRequest[]> {
    return (await this.call<{ requests: DesktopRequest[] }>('GET', '/runner/desktop-requests')).body.requests;
  }

  async answerDesktopRequest(id: string, body: DesktopAnswer): Promise<void> {
    await this.call('POST', `/runner/desktop-requests/${encodeURIComponent(id)}`, body);
  }

  async connectorRequests(): Promise<ConnectorRequest[]> {
    return (await this.call<{ requests: ConnectorRequest[] }>('GET', '/runner/connector-requests')).body.requests;
  }

  async answerConnectorRequest(id: string, body: { answer: ConnectorAnswer } | { error: string }): Promise<void> {
    await this.call('POST', `/runner/connector-requests/${id}`, body);
  }

  /** Done or cancelled jobs whose worktree this runner should remove now. */
  async cleanupList(): Promise<Array<{ jobId: string; repoPath: string }>> {
    return (await this.call<{ jobs: Array<{ jobId: string; repoPath: string }> }>('GET', '/runner/cleanup')).body.jobs;
  }

  async markCleaned(jobId: string): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/cleaned`, {});
  }

  async release(jobId: JobId, generation: number, reason: 'released' | 'handover'): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/lease/release`, { generation, reason });
  }

  async startPhase(jobId: JobId, generation: number, phaseId: string, phaseRunId: PhaseRunId): Promise<{ job: JobState; started: boolean }> {
    return (await this.call<{ job: JobState; started: boolean }>('POST', `/runner/jobs/${jobId}/phase/start`, { generation, phaseId, phaseRunId })).body;
  }

  async report(jobId: JobId, generation: number, phaseRunId: PhaseRunId | null, events: Array<Record<string, unknown> & { type: string }>): Promise<JobState> {
    return (await this.call<{ job: JobState }>('POST', `/runner/jobs/${jobId}/report`, { generation, phaseRunId, events })).body.job;
  }

  /** A lesson the job's agent proposes; false when the same lesson is already there. */
  async proposeLesson(jobId: JobId, generation: number, p: { text: string; source: 'answer' | 'sent_back'; why: string }): Promise<boolean> {
    return (await this.call<{ stored: boolean }>('POST', `/runner/jobs/${jobId}/lessons`, { generation, ...p })).body.stored;
  }

  /** The next look for lessons on finished jobs (plan 84), or null. */
  async claimLook(repoIds: string[]): Promise<LookWork | null> {
    const r = await this.call<LookWork>('POST', '/runner/lesson-looks/claim', { repoIds });
    return r.status === 204 ? null : r.body;
  }

  async answerLook(id: string, answer: unknown): Promise<void> {
    await this.call('POST', `/runner/lesson-looks/${encodeURIComponent(id)}/answer`, answer);
  }

  async endLook(id: string, end: { usd: number | null; error?: string }): Promise<void> {
    await this.call('POST', `/runner/lesson-looks/${encodeURIComponent(id)}/end`, end);
  }

  async inbox(jobId: JobId, generation: number): Promise<Inbox> {
    return (await this.call<Inbox>('GET', `/runner/jobs/${jobId}/inbox?generation=${generation}`)).body;
  }

  /** The builder phases' agent transcript, oldest first, for handing the job to another agent. */
  async transcript(jobId: JobId, generation: number): Promise<Array<{ seq: number; phaseId: string; kind: 'text' | 'tool_use' | 'tool_result'; payload: Record<string, unknown> }>> {
    return (await this.call<{ items: Array<{ seq: number; phaseId: string; kind: 'text' | 'tool_use' | 'tool_result'; payload: Record<string, unknown> }> }>('GET', `/runner/jobs/${jobId}/transcript?generation=${generation}`)).body.items;
  }

  /** What the operator wrote on the job, oldest first (plan 80). */
  async operatorWords(jobId: JobId, generation: number): Promise<OperatorWords[]> {
    return (await this.call<{ words: OperatorWords[] }>('GET', `/runner/jobs/${jobId}/words?generation=${generation}`)).body.words;
  }

  async activity(jobId: JobId, generation: number, phaseRunId: PhaseRunId | null, items: ActivityItem[]): Promise<void> {
    await this.call('POST', `/runner/jobs/${jobId}/activity`, { generation, phaseRunId, items });
  }

  async attachment(jobId: JobId, attachmentId: string): Promise<{ data: Buffer; mimeType: string }> {
    const res = await this.fetchImpl(`${this.base}/runner/jobs/${jobId}/attachments/${encodeURIComponent(attachmentId)}`, {
      headers: { authorization: `Bearer ${this.cfg.token}` },
    });
    if (!res.ok) throw new ControlPlaneError('attachment_failed', res.status, `attachment ${attachmentId}: ${res.status}`);
    return { data: Buffer.from(await res.arrayBuffer()), mimeType: res.headers.get('content-type') ?? 'application/octet-stream' };
  }

  /** A file the operator sent with a message of this job. */
  async upload(jobId: JobId, uploadId: string): Promise<Buffer> {
    const res = await this.fetchImpl(`${this.base}/runner/jobs/${jobId}/uploads/${encodeURIComponent(uploadId)}`, {
      headers: { authorization: `Bearer ${this.cfg.token}` },
    });
    if (!res.ok) throw new ControlPlaneError('upload_failed', res.status, `upload ${uploadId}: ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  }

  async artifact(artifactId: string): Promise<{ kind: string; revision: number; content: string }> {
    return (await this.call<{ kind: string; revision: number; content: string }>('GET', `/runner/artifacts/${artifactId}`)).body;
  }

  async latestArtifact(jobId: JobId, kind: string): Promise<LatestArtifact | null> {
    try {
      return (await this.call<LatestArtifact>('GET', `/runner/jobs/${jobId}/artifacts/latest?kind=${encodeURIComponent(kind)}`)).body;
    } catch (e) {
      if (e instanceof ControlPlaneError && e.status === 404) return null;
      throw e;
    }
  }
}
