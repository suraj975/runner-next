import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ensureAttachments } from '../src/attachments.js';
import { buildPhasePrompt } from '../src/prompts.js';
import { toClaudeOptions } from '../../providers/src/claude.js';
import { ATTACHMENT_LIMITS, getPhase, getTemplate, replay } from '@runner-next/core';
import { upTo } from '../../core/test/fixtures.js';
import { tempDir } from './gitutil.js';

const att = (id: string, filename: string, mimeType: string, size: number, ticket = 'ABC-7', source = 'ticket') => ({ id, ticket, source, filename, mimeType, size });

function client(attachments: ReturnType<typeof att>[], fail: string[] = []) {
  return {
    latestArtifact: vi.fn(async (_j: string, kind: string) => kind === 'ticket_context' ? { artifactId: 'a', revision: 1, seq: 1, content: JSON.stringify({ attachments }) } : null),
    attachment: vi.fn(async (_j: string, id: string) => {
      if (fail.includes(id)) throw new Error('jira down');
      return { data: Buffer.from(`bytes of ${id}`), mimeType: 'x' };
    }),
  };
}

describe('ensureAttachments', () => {
  it('downloads images, text and documents within the caps into the job folder and skips the rest', async () => {
    const jobDir = tempDir('rn-att-');
    const c = client([
      att('1', 'flow.png', 'image/png', 1000),
      att('2', 'contract.json', 'application/json', 500),
      att('3', 'huge.png', 'image/png', ATTACHMENT_LIMITS.imageBytes + 1),
      att('4', 'big.txt', 'text/plain', ATTACHMENT_LIMITS.textBytes + 1),
      att('5', 'archive.zip', 'application/zip', 10),
      att('6', '../../etc/evil name.md', 'text/markdown', 10),
      att('7', 'spec.pdf', 'application/pdf', 10),
      att('8', 'api.md', 'application/octet-stream', 10, 'ABC-8', 'child'),
      att('9', 'flow.png', 'image/png', 10, 'ABC-1', 'parent'),
    ]);
    const files = await ensureAttachments(c as never, 'job-1' as never, jobDir, () => {}, async () => {});
    expect(files.map(f => [f.name, f.kind, f.source, f.ticket])).toEqual([
      ['flow.png', 'image', 'ticket', 'ABC-7'], ['contract.json', 'text', 'ticket', 'ABC-7'], ['.._.._etc_evil_name.md', 'text', 'ticket', 'ABC-7'],
      ['spec.pdf', 'document', 'ticket', 'ABC-7'], ['api.md', 'text', 'child', 'ABC-8'], ['ABC-1-flow.png', 'image', 'parent', 'ABC-1'],
    ]);
    for (const f of files) {
      expect(f.path.startsWith(join(jobDir, 'attachments') + '/')).toBe(true);
      expect(existsSync(f.path)).toBe(true);
    }
    expect(readFileSync(files[0]!.path, 'utf8')).toBe('bytes of 1');
    expect(c.attachment.mock.calls.map(x => x[1])).toEqual(['1', '2', '6', '7', '8', '9']);
  });

  it('a failed download is skipped, the rest are kept, and the result is reused next time', async () => {
    const jobDir = tempDir('rn-att-');
    const c = client([att('1', 'a.png', 'image/png', 10), att('2', 'b.png', 'image/png', 10)], ['1']);
    const log = vi.fn();
    const report = vi.fn(async () => {});
    expect((await ensureAttachments(c as never, 'j' as never, jobDir, log, report)).map(f => f.name)).toEqual(['b.png']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('a.png'));
    expect(report).toHaveBeenCalledWith({ downloaded: ['2'], failed: [{ id: '1', reason: 'jira down' }] });
    await ensureAttachments(c as never, 'j' as never, jobDir, log, report);
    expect(c.attachment).toHaveBeenCalledTimes(2);
    expect(report).toHaveBeenCalledTimes(1);
  });

  it('downloads the operator\'s files first, through the same route as the ticket\'s', async () => {
    const jobDir = tempDir('rn-att-');
    const c = client([att('100', 'flow.png', 'image/png', 10), att('u1', 'screen.png', 'image/png', 10, 'ABC-7', 'operator')]);
    const report = vi.fn(async () => {});
    const files = await ensureAttachments(c as never, 'j' as never, jobDir, () => {}, report);
    expect(files.map(f => [f.name, f.source])).toEqual([['screen.png', 'operator'], ['flow.png', 'ticket']]);
    expect(readFileSync(files[0]!.path, 'utf8')).toBe('bytes of u1');
    expect(report).toHaveBeenCalledWith({ downloaded: ['u1', '100'], failed: [] });
  });

  it('stops at the file cap and does nothing without a ticket context', async () => {
    const many = Array.from({ length: ATTACHMENT_LIMITS.files + 3 }, (_, i) => att(String(i), `f${i}.png`, 'image/png', 1));
    expect(await ensureAttachments(client(many) as never, 'j' as never, tempDir('rn-att-'), () => {}, async () => {})).toHaveLength(ATTACHMENT_LIMITS.files);
    const none = { latestArtifact: async () => null, attachment: vi.fn() };
    expect(await ensureAttachments(none as never, 'j' as never, tempDir('rn-att-'), () => {}, async () => {})).toEqual([]);
  });
});

describe('attachments reach the agent', () => {
  const files = [
    { name: 'flow.png', path: '/data/jobs/j/attachments/flow.png', mimeType: 'image/png', kind: 'image' as const, ticket: 'ABC-7', source: 'ticket' as const },
    { name: 'api.md', path: '/data/jobs/j/attachments/api.md', mimeType: 'application/octet-stream', kind: 'text' as const, ticket: 'ABC-8', source: 'child' as const },
    { name: 'epic.png', path: '/data/jobs/j/attachments/epic.png', mimeType: 'image/png', kind: 'image' as const, ticket: 'ABC-1', source: 'parent' as const },
  ];
  const prompt = (phaseId: string, job = replay(upTo(3))) => buildPhasePrompt({
    job, phase: getPhase(getTemplate('standard'), phaseId), attemptNo: 1, repoName: 'app', ticket: '# ABC-7', plan: null,
    verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], attachments: files,
  });

  it('the analysis prompt lists the files by absolute path with where each came from, and says to read them before planning', () => {
    const p = prompt('analysis');
    expect(p).toContain('## Ticket attachments');
    expect(p).toContain("Read the images, Markdown files and documents' text before planning");
    expect(p).toContain('- /data/jobs/j/attachments/flow.png (image, from the ticket ABC-7)');
    expect(p).toContain('- /data/jobs/j/attachments/api.md (text, from sub-task ABC-8)');
    expect(p).toContain('- /data/jobs/j/attachments/epic.png (image, from the parent ABC-1)');
  });

  it('implementation and a fix get the same list', () => {
    expect(prompt('implementation')).toContain('- /data/jobs/j/attachments/api.md (text, from sub-task ABC-8)');
    const fix = { ...replay(upTo(3)), fixRequest: { body: 'Use the contract', by: 'op' } };
    const p = prompt('implementation', fix as never);
    expect(p).toContain('## Sent back to fix by the operator');
    expect(p).toContain("Read the images, Markdown files and documents' text before you start");
    expect(p).toContain('- /data/jobs/j/attachments/flow.png (image, from the ticket ABC-7)');
  });

  it('the operator\'s files are listed first as from you, in every phase that reads the ticket', () => {
    const mine = { name: 'screen.png', path: '/data/jobs/j/attachments/screen.png', mimeType: 'image/png', kind: 'image' as const, ticket: 'ABC-7', source: 'operator' as const };
    for (const phaseId of ['analysis', 'implementation', 'review']) {
      const p = buildPhasePrompt({
        job: replay(upTo(3)), phase: getPhase(getTemplate('standard'), phaseId), attemptNo: 1, repoName: 'app', ticket: '# ABC-7', plan: null,
        verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [], attachments: [mine, ...files],
      });
      expect(p).toContain('Files the operator attached to the job, then files from the ticket, its sub-tasks and its parent.');
      expect(p).toContain('- /data/jobs/j/attachments/screen.png (image, from you)\n- /data/jobs/j/attachments/flow.png');
    }
  });

  it('a job whose files were listed before sources were recorded gets the paths alone', () => {
    const old = buildPhasePrompt({
      job: replay(upTo(3)), phase: getPhase(getTemplate('standard'), 'implementation'), attemptNo: 1, repoName: 'app', ticket: '# ABC-7', plan: null,
      verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
      attachments: [{ name: 'flow.png', path: '/data/jobs/j/attachments/flow.png', mimeType: 'image/png' }] as never,
    });
    expect(old).toContain('- /data/jobs/j/attachments/flow.png\n');
    expect(old).not.toContain('undefined');
  });

  it('the Claude session may read the attachment folder', () => {
    const o = toClaudeOptions({
      cwd: '/w', access: 'read', writablePaths: [], deniedReadPaths: [], allowedDomains: [], excludedCommands: [], model: 'm', systemPrompt: '', skills: [],
      tools: [{ name: 't', description: 'd', schema: z.object({}), handler: async () => ({ ok: true, text: '' }) }], resumeSessionId: null, env: {},
      beforeTool: () => ({ allow: true }), readDirs: ['/data/jobs/j/attachments'],
    });
    expect(o.additionalDirectories).toEqual(['/data/jobs/j/attachments']);
  });
});
