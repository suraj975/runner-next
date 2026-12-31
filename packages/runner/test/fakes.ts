import type { OperatorWords } from '../src/operator-words.js';
import { replay, type MessageAttachment, type McpServer, type Skill, type JobState, type JobId, type PhaseRunId, type RepoProfile, RepoProfileSchema } from '@runner-next/core';
import { ControlPlaneError, StaleLeaseError, type ActivityItem, type Inbox, type LatestArtifact } from '../src/client.js';
import type { ControlPlaneClient } from '../src/client.js';
import { standardRun, upTo } from '../../core/test/fixtures.js';

type Report = { phaseRunId: PhaseRunId | null; event: Record<string, unknown> & { type: string } };

/** In-memory stand-in for the control plane, driven by the test. */
export class FakeClient {
  job: JobState;
  messages: Array<{ messageId: string; body: string; attachments?: MessageAttachment[] }> = [];
  /** Bytes of the operator's uploads the runner may download, by upload id. */
  uploads: Record<string, Buffer> = {};
  reports: Report[] = [];
  activityBatches: ActivityItem[][] = [];
  activityFailures = 0;
  activityCalls = 0;
  stale = false;
  /** The phase run was superseded (a rewind): every report is refused with stale_phase_run. */
  staleRun = false;
  builderSessionId: string | null = null;
  artifacts: Record<string, LatestArtifact> = {};
  onReport: (r: Report, c: FakeClient) => void = () => {};
  library: Skill[] = [];
  mcp: McpServer[] = [];

  constructor(job: JobState) {
    this.job = job;
  }

  asClient(): ControlPlaneClient {
    return this as unknown as ControlPlaneClient;
  }

  types(): string[] {
    return this.reports.map(r => r.event.type);
  }

  queue(body: string, messageId = `m${this.messages.length + 1}-${body.length}`, attachments?: MessageAttachment[]): void {
    this.messages.push({ messageId, body, ...(attachments ? { attachments } : {}) });
  }

  async upload(_jobId: JobId, uploadId: string): Promise<Buffer> {
    const data = this.uploads[uploadId];
    if (!data) throw new ControlPlaneError('upload_not_found', 404, `upload ${uploadId}: 404`);
    return data;
  }

  async report(_jobId: JobId, _gen: number, phaseRunId: PhaseRunId | null, events: Array<Record<string, unknown> & { type: string }>): Promise<JobState> {
    if (this.stale) throw new StaleLeaseError('stale');
    if (this.staleRun) throw new ControlPlaneError('stale_phase_run', 409, 'phase run is not current');
    for (const event of events) {
      const r = { phaseRunId, event };
      this.reports.push(r);
      if (event.type === 'question.asked') {
        this.job = { ...this.job, status: 'needs_input', reason: 'question', pendingQuestionId: String(event.questionId), askedBack: null };
      }
      if (event.type === 'message.delivered') this.messages = this.messages.filter(m => m.messageId !== event.messageId);
      this.onReport(r, this);
    }
    return this.job;
  }

  answer(answer: string, attachments?: MessageAttachment[]): void {
    const q = this.job.pendingQuestionId!;
    this.job = { ...this.job, status: 'running', reason: null, pendingQuestionId: null };
    this.messages.push({ messageId: `answer-${q}`, body: answer, ...(attachments ? { attachments } : {}) });
  }

  /** The operator asks back about the pending question (plan 75). */
  askBack(body: string): void {
    const messageId = `back-${this.messages.length}-${this.reports.length}`;
    this.job = { ...this.job, askedBack: messageId };
    this.messages.push({ messageId, body });
  }

  async librarySkills(): Promise<Skill[]> {
    return this.library;
  }

  async mcpServers(): Promise<McpServer[]> {
    return this.mcp;
  }

  lessonsProposed: Array<{ text: string; source: string; why: string }> = [];
  async proposeLesson(_j: JobId, _g: number, p: { text: string; source: string; why: string }): Promise<boolean> {
    this.lessonsProposed.push(p);
    return true;
  }

  async operatorWords(): Promise<OperatorWords[]> {
    return [];
  }

  async inbox(): Promise<Inbox> {
    if (this.stale) throw new StaleLeaseError('stale');
    return { job: this.job, messages: [...this.messages], builderSessionId: this.builderSessionId };
  }

  async activity(_j: JobId, _g: number, _p: PhaseRunId | null, items: ActivityItem[]): Promise<void> {
    this.activityCalls++;
    if (this.activityFailures > 0) {
      this.activityFailures--;
      throw new Error('activity down');
    }
    this.activityBatches.push(items);
  }

  async latestArtifact(_j: JobId, kind: string): Promise<LatestArtifact | null> {
    return this.artifacts[kind] ?? null;
  }
}

export const profile: RepoProfile = RepoProfileSchema.parse({ path: '/src/app', verify: [{ name: 'test', command: 'true' }] });

/** Standard-template job states from the core fixtures. */
export const jobs = {
  analysisRunning: () => replay(upTo(3)),
  planGate: () => replay(upTo(5)),
  implementationRunning: () => replay(upTo(7)),
  reviewRunning: () => replay(upTo(12)),
  pushGate: () => replay(upTo(13)),
  prGate: () => replay(standardRun()),
};
