import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getPhase, getTemplate, RepoProfileSchema, type JobState } from '@runner-next/core';
import { DESIGN_CRITERION, designImages } from '../src/design-check.js';
import { buildPhasePrompt, type PhaseContext } from '../src/prompts.js';
import { claudeTerminal, uiCheckBrief } from '../src/terminal.js';
import type { LocalAttachment } from '../src/attachments.js';

const att = (path: string, kind: 'image' | 'text', source: LocalAttachment['source'] = 'ticket'): LocalAttachment =>
  ({ name: path.split('/').at(-1)!, path, mimeType: kind === 'image' ? 'image/png' : 'text/markdown', kind, ticket: 'ABC-1', source });

describe('design images', () => {
  it('are the ticket and operator images and the images sent with messages', () => {
    const jobDir = mkdtempSync(join(tmpdir(), 'design-'));
    mkdirSync(join(jobDir, 'attachments', 'messages'), { recursive: true });
    for (const f of ['m1-kpi.PNG', 'm2-notes.md', 'm3-card.jpeg']) writeFileSync(join(jobDir, 'attachments', 'messages', f), 'x');
    const images = designImages(jobDir, [att('/a/design.png', 'image'), att('/a/spec.md', 'text'), att('/a/mine.jpg', 'image', 'operator')]);
    expect(images).toEqual(['/a/design.png', '/a/mine.jpg', join(jobDir, 'attachments', 'messages', 'm1-kpi.PNG'), join(jobDir, 'attachments', 'messages', 'm3-card.jpeg')]);
  });

  it('are none without images or a messages folder', () => {
    expect(designImages(mkdtempSync(join(tmpdir(), 'design-')), [att('/a/spec.md', 'text')])).toEqual([]);
  });
});

const t = getTemplate('standard-ui');
const ctx = (over: Partial<PhaseContext> = {}): PhaseContext => ({
  job: { ticketKey: 'ABC-1' } as JobState, phase: getPhase(t, 'ui_check'), attemptNo: 1, repoName: 'app', ticket: 'KPI cards',
  plan: JSON.stringify({ summary: 's', steps: [], risks: [], readiness: 'ready', acceptanceCriteria: ['Cards show totals', 'Period filter works'] }),
  verification: null, review: null, feedbackKind: null, diff: null, changedFiles: [],
  uiCheck: { apps: [{ name: 'app', url: 'http://localhost:5055/', changedPaths: [] }], login: true, tool: 'playwright' }, ...over,
});

describe('the automatic check with design images', () => {
  it('adds the design criterion last and lists the images with how to compare', () => {
    const p = buildPhasePrompt(ctx({ designImages: ['/j/attachments/kpi.png'] }));
    expect(p).toContain('2. Period filter works');
    expect(p).toContain(`3. ${DESIGN_CRITERION}`);
    expect(p).toContain('- /j/attachments/kpi.png');
    expect(p).toMatch(/the design shows .*; the app shows/);
  });

  it('judges each image by what the ticket means it for, not pixel by pixel', () => {
    const p = buildPhasePrompt(ctx({ designImages: ['/j/attachments/kpi.png'] }));
    expect(p).toMatch(/wireframe or sketch: only its parts and their arrangement count/);
    expect(p).toMatch(/example or reference .* only what the ticket says to take from it counts/);
    expect(p).toMatch(/failed only for a difference that matters for what the image is for/);
    expect(p).toMatch(/small spacing or shade differences do not count/);
  });

  it('is unchanged without design images', () => {
    expect(buildPhasePrompt(ctx({ designImages: [] }))).toBe(buildPhasePrompt(ctx()));
    expect(buildPhasePrompt(ctx())).not.toContain(DESIGN_CRITERION);
  });

  it('checks the design even when the plan lists no criteria', () => {
    const p = buildPhasePrompt(ctx({ plan: JSON.stringify({ summary: 's', steps: [], risks: [], readiness: 'ready', acceptanceCriteria: [] }), designImages: ['/j/a.png'] }));
    expect(p).toContain(`1. ${DESIGN_CRITERION}`);
  });
});

describe('the Chrome check with design images', () => {
  it('the brief adds the criterion and the images', () => {
    const b = uiCheckBrief({ ticketKey: 'ABC-1', jobId: 'j1', testLogin: true, apps: [{ name: 'app', url: 'http://localhost:5055/' }], criteria: ['Cards show totals'], designImages: ['/j/attachments/kpi.png'] });
    expect(b).toContain(`2. ${DESIGN_CRITERION}`);
    expect(b).toContain('- /j/attachments/kpi.png');
    expect(b).toMatch(/Read tool/);
    expect(b).toMatch(/job_artifact \(jobId j1, kind ticket_context\) to know what each image is for/);
  });

  it('the session may read the attachments folder and nothing more', () => {
    const spec = claudeTerminal({
      job: { id: 'j1', ticketKey: 'ABC-1', config: { subagents: false } } as unknown as JobState, worktree: '/w', profile: RepoProfileSchema.parse({ path: '/r', verify: [{ name: 't', command: 'true' }] }),
      provider: 'claude', access: 'read', model: 'sonnet', sessionId: null, writablePaths: [], deniedReadPaths: [], env: { PATH: '/bin' },
      purpose: 'ui_check', cwd: '/jobs/j1/ui-check', uiCheck: { mcpConfigPath: '/jobs/j1/ui-check/mcp.json', brief: 'BRIEF', readDir: '/jobs/j1/attachments' },
    });
    const tools = spec.args[spec.args.indexOf('--allowedTools') + 1]!.split(',');
    expect(tools).toContain('Read(//jobs/j1/attachments/**)');
    expect(tools.filter(x => x.startsWith('Read'))).toHaveLength(1);
  });
});
