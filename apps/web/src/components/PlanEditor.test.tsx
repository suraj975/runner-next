// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { planProblems } from '@runner-next/core';
import { PlanEditor } from './PlanEditor';

afterEach(cleanup);

const plan = {
  summary: 'Add a greeting', acceptanceCriteria: ['Shows hello'], outOfScope: [], verification: [],
  steps: [{ title: 'Write component', detail: 'in src/Hello.tsx', files: ['src/Hello.tsx'] }], risks: [],
  decisions: [{ question: 'Which language?', options: ['English', 'Arabic'], recommended: 'English' }], readiness: 'needs_decision',
};

describe('PlanEditor', () => {
  it('saves a valid plan with the edited fields and an added step', async () => {
    const onSave = vi.fn(async (_c: string) => {});
    render(<PlanEditor content={JSON.stringify(plan)} revision={1} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: 'Add a greeting in two languages' } });
    fireEvent.change(screen.getByLabelText('Acceptance criteria (one per line)'), { target: { value: 'Shows hello\nShows marhaba' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add step' }));
    fireEvent.change(screen.getAllByLabelText('Step title')[1]!, { target: { value: 'Add Arabic text' } });
    fireEvent.change(screen.getByLabelText('Which language?'), { target: { value: 'Arabic' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as revision 2' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    const saved = onSave.mock.calls[0]![0];
    expect(planProblems(saved)).toBeNull();
    const p = JSON.parse(saved);
    expect(p).toMatchObject({ summary: 'Add a greeting in two languages', readiness: 'ready', decisions: [] });
    expect(p.acceptanceCriteria).toEqual(['Shows hello', 'Shows marhaba', 'Decision: Which language? → Arabic']);
    expect(p.steps.map((s: { title: string }) => s.title)).toEqual(['Write component', 'Add Arabic text']);
  });

  it('shows the problems and does not save an invalid plan', async () => {
    const onSave = vi.fn(async (_c: string) => {});
    render(<PlanEditor content={JSON.stringify(plan)} revision={1} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Summary'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as revision 2' }));
    expect(await screen.findByText(/summary/)).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it('keeps the options of a risk whose line is still there, wherever it moved to (plan 76)', async () => {
    const onSave = vi.fn(async (_c: string) => {});
    const riskOptions = [{ risk: 1, options: ['a', 'b'] }, { risk: 2, options: ['c', 'd'] }];
    render(<PlanEditor content={JSON.stringify({ ...plan, risks: ['One', 'Two'], riskOptions })} revision={1} onSave={onSave} onCancel={() => {}} />);
    fireEvent.change(screen.getByLabelText('Risks (one per line)'), { target: { value: 'New\nTwo\nOne, reworded' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save as revision 2' }));
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(JSON.parse(onSave.mock.calls[0]![0]).riskOptions).toEqual([{ risk: 2, options: ['c', 'd'] }]);
  });
});
