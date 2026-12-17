import { describe, it, expect, vi } from 'vitest';
import { getTemplate, getPhase, type JobState } from '@runner-next/core';
import { buildPhasePrompt, buildSystemPrompt, type PhaseContext } from '../src/prompts.js';
import { pullRequestBody, pullRequestTitle, ticketKeys } from '../src/push.js';
import { ensureAttachments } from '../src/attachments.js';
import { jobs } from './fakes.js';
import { tempDir } from './gitutil.js';

const std = getTemplate('standard');
const covering = (job: JobState): JobState => ({ ...job, alsoCovers: ['ABC-8', 'XYZ-3'] });
const ctx = (job: JobState, phaseId: string): PhaseContext => ({
  job, phase: getPhase(std, phaseId), attemptNo: 1, repoName: 'app', ticket: 'Refunds', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
} as PhaseContext);

describe('a job that covers several tickets, in the runner (plan 64)', () => {
  it('every phase is told the tickets it works on', () => {
    const job = covering(jobs.analysisRunning());
    expect(buildSystemPrompt(ctx(job, 'analysis'))).toContain(`You are working on tickets ${job.ticketKey}, ABC-8 and XYZ-3 together, as one change,`);
    expect(buildSystemPrompt(ctx(jobs.analysisRunning(), 'analysis'))).toContain(`You are working on ticket ${jobs.analysisRunning().ticketKey} in`);
  });

  it('the analysis plans them as one and keeps every ticket\'s acceptance criteria, each marked with its key', () => {
    const job = covering(jobs.analysisRunning());
    const p = buildPhasePrompt(ctx(job, 'analysis'));
    expect(p).toContain('every acceptance criterion of every ticket');
    expect(p).toContain(`[ABC-8]`);
    expect(buildPhasePrompt(ctx(jobs.analysisRunning(), 'analysis'))).not.toContain('every acceptance criterion of every ticket');
  });

  it('the pull request title starts with every key and the body links each ticket', () => {
    const job = covering(jobs.analysisRunning());
    expect(ticketKeys(job)).toBe(`${job.ticketKey}, ABC-8, XYZ-3`);
    expect(pullRequestTitle('ABC-7, ABC-8', JSON.stringify({ summary: 'Refund list' }))).toBe('ABC-7, ABC-8: Refund list');
    const ticket = JSON.stringify({ url: 'https://acme.test/browse/ABC-7', summary: 'Refund list', also: [{ key: 'ABC-8', url: 'https://acme.test/browse/ABC-8', summary: 'Refund filters' }] });
    const body = pullRequestBody({ ticketKey: 'ABC-7', ticket, jobId: 'j1', plan: null, verification: null });
    expect(body).toContain('- [ABC-7](https://acme.test/browse/ABC-7): Refund list\n- [ABC-8](https://acme.test/browse/ABC-8): Refund filters');
  });

  it('a ticket added later brings its files at the next phase; the ones already here are not fetched again', async () => {
    const jobDir = tempDir('rn-att-');
    const file = (id: string, ticket: string) => ({ id, ticket, source: 'ticket', filename: `${id}.png`, mimeType: 'image/png', size: 10 });
    let context = { artifactId: 'c1', revision: 1, seq: 1, content: JSON.stringify({ attachments: [file('1', 'ABC-7')] }) };
    const c = {
      latestArtifact: vi.fn(async () => context),
      attachment: vi.fn(async (_j: string, id: string) => ({ data: Buffer.from(id), mimeType: 'image/png' })),
    };
    await ensureAttachments(c as never, 'j' as never, jobDir, () => {}, async () => {});
    await ensureAttachments(c as never, 'j' as never, jobDir, () => {}, async () => {});
    expect(c.attachment.mock.calls.map(x => x[1])).toEqual(['1']);
    context = { artifactId: 'c2', revision: 2, seq: 2, content: JSON.stringify({ attachments: [file('1', 'ABC-7'), file('2', 'ABC-8')] }) };
    const files = await ensureAttachments(c as never, 'j' as never, jobDir, () => {}, async () => {});
    expect(c.attachment.mock.calls.map(x => x[1])).toEqual(['1', '2']);
    expect(files.map(f => [f.name, f.ticket])).toEqual([['1.png', 'ABC-7'], ['2.png', 'ABC-8']]);
  });
});
