import { describe, it, expect, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCUMENT_TEXT_LIMIT, getPhase, getTemplate, type MessageAttachment } from '@runner-next/core';
import { FakeAdapter } from '@runner-next/providers';
import { ensureAttachments, fetchMessageFiles } from '../src/attachments.js';
import { capText } from '../src/document-text.js';
import { runDiscussionTurn, type AgentPhaseDeps } from '../src/agent-phase.js';
import { buildPhasePrompt } from '../src/prompts.js';
import { ImplementationReportSchema } from '../src/phase-tools.js';
import { FakeClient, jobs, profile } from './fakes.js';
import { tempDir } from './gitutil.js';
import { loadSkills, BUNDLED_SKILLS_DIR } from '../src/skills.js';

const fixture = (name: string) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'fixtures', name));
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const att = (id: string, filename: string, mimeType: string, size = 600) => ({ id, ticket: 'ABC-7', source: 'ticket', filename, mimeType, size });

function client(attachments: ReturnType<typeof att>[], bytes: Record<string, Buffer>) {
  return {
    latestArtifact: vi.fn(async (_j: string, kind: string) => kind === 'ticket_context' ? { artifactId: 'a', revision: 1, seq: 1, content: JSON.stringify({ attachments }) } : null),
    attachment: vi.fn(async (_j: string, id: string) => ({ data: bytes[id]!, mimeType: 'x' })),
  };
}

describe('PDF and Word attachments', () => {
  it('are downloaded with their text written beside them; a file with no text is kept and says so', async () => {
    const jobDir = tempDir('rn-doc-');
    const log = vi.fn();
    const c = client([att('1', 'contract.pdf', 'application/pdf'), att('2', 'template.docx', DOCX), att('3', 'scan.pdf', 'application/pdf')],
      { 1: fixture('contract.pdf'), 2: fixture('template.docx'), 3: fixture('scan.pdf') });
    const report = vi.fn(async () => {});
    const files = await ensureAttachments(c as never, 'j' as never, jobDir, log, report);
    expect(report).toHaveBeenCalledWith({ downloaded: ['1', '2', '3'], failed: [], noText: ['3'] });
    expect(files.map(f => [f.name, f.kind, f.textPath ? f.textPath.slice(jobDir.length).replaceAll('\\', '/') : null])).toEqual([
      ['contract.pdf', 'document', '/attachments/contract.pdf.txt'],
      ['template.docx', 'document', '/attachments/template.docx.txt'],
      ['scan.pdf', 'document', null],
    ]);
    expect(readFileSync(files[0]!.textPath!, 'utf8')).toContain('API contract: status is an enum');
    expect(readFileSync(files[1]!.textPath!, 'utf8')).toContain('Dear customer, your refund was approved.');
    expect(existsSync(join(jobDir, 'attachments', 'scan.pdf'))).toBe(true);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('scan.pdf: no text could be read'));
  });

  it('a file the library cannot open is kept without text, and the rest go on', async () => {
    const jobDir = tempDir('rn-doc-');
    const c = client([att('1', 'broken.pdf', 'application/pdf'), att('2', 'contract.pdf', 'application/pdf')], { 1: Buffer.from('%PDF-1.4 broken'), 2: fixture('contract.pdf') });
    const files = await ensureAttachments(c as never, 'j' as never, jobDir, () => {}, async () => {});
    expect(files.map(f => [f.name, Boolean(f.textPath)])).toEqual([['broken.pdf', false], ['contract.pdf', true]]);
  });

  it('caps the text, with a last line saying it was cut', () => {
    expect(capText('short')).toBe('short');
    const long = capText('x'.repeat(DOCUMENT_TEXT_LIMIT + 10));
    expect(long.length).toBeLessThan(DOCUMENT_TEXT_LIMIT + 200);
    expect(long.endsWith('[The text was cut here: it is longer than 512 kB.]')).toBe(true);
  });

  it('the phase prompt names the document and where its text is', () => {
    const job = jobs.implementationRunning();
    const prompt = buildPhasePrompt({
      job, phase: getPhase(getTemplate('standard'), 'analysis'), attemptNo: 1, repoName: 'app', ticket: 't', plan: null, verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
      attachments: [
        { name: 'contract.pdf', path: '/j/attachments/contract.pdf', mimeType: 'application/pdf', kind: 'document', ticket: 'ABC-7', source: 'ticket', textPath: '/j/attachments/contract.pdf.txt' },
        { name: 'scan.pdf', path: '/j/attachments/scan.pdf', mimeType: 'application/pdf', kind: 'document', ticket: 'ABC-1', source: 'parent', textPath: null },
      ],
    });
    expect(prompt).toContain('- /j/attachments/contract.pdf (document; its text is in /j/attachments/contract.pdf.txt, from the ticket ABC-7)');
    expect(prompt).toContain('- /j/attachments/scan.pdf (document; no text could be read from it, from the parent ABC-1)');
  });

  it('a PDF the operator sends in the chat is read the same way', async () => {
    const job = jobs.implementationRunning();
    const fc = new FakeClient(job);
    fc.uploads = { 'up-9': fixture('contract.pdf') };
    const jobDir = tempDir('rn-doc-');
    const spec: MessageAttachment = { id: 'up-9', name: 'spec.pdf', kind: 'document', size: 600, mimeType: 'application/pdf' };
    const text = await fetchMessageFiles(fc.asClient(), job.id, jobDir, [spec], () => {});
    const path = join(jobDir, 'attachments', 'messages', 'up-9-spec.pdf');
    expect(text).toContain(`- ${path} (document; its text is in ${path}.txt)`);
    expect(readFileSync(`${path}.txt`, 'utf8')).toContain('API contract');
  });
});

describe('files in the chat', () => {
  it('the chat is told which files the job has, with the text of its documents', async () => {
    const job = jobs.planGate();
    const fc = new FakeClient(job);
    const adapter = new FakeAdapter(() => [{ say: 'ok' }]);
    const worktree = join(tempDir('rn-job-'), 'worktree');
    const jobDir = dirname(worktree);
    mkdirSync(join(jobDir, 'attachments'), { recursive: true });
    writeFileSync(join(jobDir, 'attachments.json'), JSON.stringify([
      { name: 'contract.pdf', path: join(jobDir, 'attachments', 'contract.pdf'), mimeType: 'application/pdf', kind: 'document', ticket: 'ABC-7', source: 'ticket', textPath: join(jobDir, 'attachments', 'contract.pdf.txt') },
      { name: 'flow.png', path: join(jobDir, 'attachments', 'flow.png'), mimeType: 'image/png', kind: 'image', ticket: 'ABC-8', source: 'child' },
    ]));
    const deps: AgentPhaseDeps = { client: fc.asClient(), adapter, pollMs: 5, sessions: new Map(), dataDir: '/data/runner', allowApiKey: false, skills: loadSkills([BUNDLED_SKILLS_DIR]) };
    fc.queue('did you read the contract?', 'm1');
    await runDiscussionTurn(deps, { job: fc.job, generation: 1, phaseRunId: null, allowedDomains: [], profile, worktree, messages: fc.messages, builderSessionId: null });
    const prompt = adapter.sessions[0]!.opts.systemPrompt;
    expect(prompt).toContain('Files of this job');
    expect(prompt).toContain(`- ${join(jobDir, 'attachments', 'contract.pdf')} (document; its text is in ${join(jobDir, 'attachments', 'contract.pdf.txt')}, from the ticket ABC-7)`);
    expect(prompt).toContain(`- ${join(jobDir, 'attachments', 'flow.png')} (image, from sub-task ABC-8)`);
  });
});

describe('tests in the implementation report', () => {
  it('lists the tests added and run, and needs a reason when none was added', () => {
    const base = { steps: [], deviations: [] };
    expect(ImplementationReportSchema.parse({ ...base, tests: { added: ['src/a.test.ts'], ran: ['npm test'] } })).toMatchObject({ tests: { added: ['src/a.test.ts'] }, setAside: [] });
    expect(ImplementationReportSchema.safeParse({ ...base, tests: { added: [], ran: ['npm test'], noneAddedBecause: 'Only a label changed.' } }).success).toBe(true);
    const missing = ImplementationReportSchema.safeParse({ ...base, tests: { added: [], ran: [] } });
    expect(missing.success).toBe(false);
    expect(missing.error!.issues[0]!.message).toContain('noneAddedBecause');
    expect(ImplementationReportSchema.safeParse(base).success).toBe(false);
  });

  it('records a skill instruction set aside, with why', () => {
    const r = ImplementationReportSchema.parse({ steps: [], deviations: [], tests: { added: ['a.test.ts'], ran: [] }, setAside: [{ skill: 'tdd-vertical-slices', why: 'no test setup' }] });
    expect(r.setAside).toEqual([{ skill: 'tdd-vertical-slices', why: 'no test setup' }]);
  });

  it('review sees the tests and the set-aside skills as claims to check', () => {
    const job = jobs.implementationRunning();
    const prompt = buildPhasePrompt({
      job, phase: getPhase(getTemplate('standard'), 'review'), attemptNo: 1, repoName: 'app', ticket: 't', plan: '{}', verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
      implementationReport: JSON.stringify({ steps: [], deviations: [], tests: { added: [], ran: ['npm test'], noneAddedBecause: 'Only a label changed.' }, setAside: [{ skill: 'tdd-vertical-slices', why: 'no setup' }] }),
    });
    expect(prompt).toContain('## Tests and skills, as the implementation reports them');
    expect(prompt).toContain('No test added or changed: Only a label changed.');
    expect(prompt).toContain('Test commands run: npm test');
    expect(prompt).toContain('Skill set aside: tdd-vertical-slices: no setup');
  });
});
