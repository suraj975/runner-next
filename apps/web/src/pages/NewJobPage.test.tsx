// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const createJob = vi.fn(async (_body: unknown) => ({ job: { id: 'j1' } }));
const uploadPending = vi.fn(async (f: File) => ({ id: `id-${f.name}` }));
vi.mock('../lib/api', () => ({
  api: {
    repos: vi.fn(async () => [
      { id: 'web-app', name: 'Web-App', profileRevision: 1, profile: { defaultBase: 'develop', environments: [], skillTemplate: 'team' } },
      { id: 'admin-app', name: 'Admin-App', profileRevision: 1, profile: { defaultBase: 'develop', skillTemplate: 'team', defaultEnvironment: 'UAT', defaultTemplate: 'standard-ui',
        environments: [{ name: 'UAT', apps: [{ name: 'admin', command: 'npm run admin:uat', port: 5055, path: '/' }, { name: 'portal', command: 'npm run portal:uat', port: 5056, path: '/' }] }, { name: 'Dev', apps: [{ name: 'admin', command: 'npm run admin:dev', port: 5055, path: '/' }] }] } },
      { id: 'opus-app', name: 'Opus-App', profileRevision: 1, profile: { defaultBase: 'main', environments: [], skillTemplate: 'team',
        jobDefaults: { agent: 'claude:opus', review: 'codex:gpt-6.1-sol', autopilot: true, subagents: true } } },
    ]),
    skillTemplates: vi.fn(async () => [
      { name: 'team', title: 'Team workflow', description: '', skills: ['a'], source: 'shipped' },
      { name: 'starter', title: 'Starter', description: '', skills: ['b'], source: 'shipped' },
    ]),
    templates: vi.fn(async () => [{ id: 'standard', phases: [] }, { id: 'quick', phases: [] }, { id: 'standard-ui', phases: [] }]),
    models: vi.fn(async () => { throw new Error('no runner'); }),
    createJob: (b: unknown) => createJob(b),
    uploadPending: (f: File) => uploadPending(f),
  },
}));
const go = vi.fn();
vi.mock('../lib/router', () => ({ go: (to: string) => go(to) }));

const { NewJobPage } = await import('./NewJobPage');
const { FakeRecognition, installFakeSpeech } = await import('../lib/fake-speech');

afterEach(() => { cleanup(); createJob.mockReset(); createJob.mockImplementation(async () => ({ job: { id: 'j1' } })); uploadPending.mockClear(); go.mockClear(); });

const pick = (label: string, option: RegExp) => {
  fireEvent.keyDown(screen.getByRole('button', { name: label }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitemradio', { name: option }));
};

describe('New job', () => {
  it('the ticket field is filled from the address', async () => {
    render(<NewJobPage ticket="SHOP-4502" />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect((screen.getByPlaceholderText('ABC-123') as HTMLInputElement).value).toBe('SHOP-4502');
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticketKey: 'SHOP-4502' });
  });

  it('creates the job with the agent and model picked, not the pre-selected one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-3811' } });
    pick('Agent and model', /Opus 5\.6/);
    expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Claude · Opus 5.6');
    pick('Review agent and model', /GPT-6\.1 Sol/);
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticketKey: 'ABC-3811', config: { provider: 'claude', model: 'opus', phaseModels: { review: 'codex:gpt-6.1-sol' } } });
  });

  it('where it runs: the repo\'s environments with its default picked, a start branch, and a skill template for this job', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-6420' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'admin-app' } });
    const envs = await screen.findByRole('radiogroup', { name: 'Environment' });
    expect(within(envs).getByRole('radio', { name: /UAT/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/The preview and the browser check can run admin \(localhost:5055\) and portal \(localhost:5056\)/)).toBeTruthy();
    fireEvent.click(within(envs).getByRole('radio', { name: /Dev/ }));
    const branch = screen.getByRole('textbox', { name: 'Start from branch' }) as HTMLInputElement;
    expect(branch.placeholder).toBe('develop');
    fireEvent.change(branch, { target: { value: 'release/29' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Skill template' }), { target: { value: 'starter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ repoId: 'admin-app', baseBranch: 'release/29', config: { environment: 'Dev', skillTemplate: 'starter' } });
  });

  it('the repo defaults are not pinned on the job, and a repo without environments says how to add one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect(screen.getByText(/No environments yet/)).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    const body = createJob.mock.calls[0]![0] as { baseBranch?: string; config: Record<string, unknown> };
    expect(body.baseBranch).toBeUndefined();
    expect(body.config.environment).toBeUndefined();
    expect(body.config.skillTemplate).toBeUndefined();
  });

  it('preselects the repo\'s default pipeline and follows the repo, until the operator picks one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    const pipeline = () => (screen.getByRole('combobox', { name: 'Pipeline' }) as HTMLSelectElement).value;
    expect(pipeline()).toBe('standard');
    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'admin-app' } });
    expect(pipeline()).toBe('standard-ui');
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ repoId: 'admin-app', templateId: 'standard-ui' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Pipeline' }), { target: { value: 'quick' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'web-app' } });
    expect(pipeline()).toBe('quick');
  });

  it('a Codex job is created on Codex with the Codex model picked', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-1' } });
    pick('Agent and model', /GPT-6\.1 Terra/);
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { provider: 'codex', model: 'gpt-6.1-terra' } });
  });

  it('without a pick it says so: the job uses the pre-selected Claude Sonnet', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect(within(screen.getByRole('region', { name: 'Agent' })).getByRole('button', { name: 'Agent and model' }).textContent).toContain('Claude · Sonnet 5.6');
  });
});

describe('Files on New job', () => {
  const png = (name = 'shot.png') => new File([new Uint8Array(2048)], name, { type: 'image/png' });
  const md = (name = 'notes.md') => new File(['# notes'], name, { type: 'text/markdown' });
  const chips = () => screen.getByRole('list', { name: 'Attached files' });
  const ready = async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-9' } });
  };
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:thumb');
    URL.revokeObjectURL = vi.fn();
  });

  it('takes files from the paperclip, pasted into the description, and dropped on the Files area, as chips', async () => {
    await ready();
    const files = screen.getByRole('region', { name: 'Files' });
    fireEvent.change(within(files).getByLabelText('Choose files'), { target: { files: [png()] } });
    fireEvent.paste(screen.getByRole('textbox', { name: 'Description' }), { clipboardData: { files: [new File([new Uint8Array(4)], 'image.png', { type: 'image/png' })], getData: () => '' } });
    const zone = files.closest('[data-dropzone]')!;
    fireEvent.dragOver(zone, { dataTransfer: { types: ['Files'], files: [] } });
    fireEvent.drop(zone, { dataTransfer: { types: ['Files'], files: [md()] } });
    expect([...chips().querySelectorAll('li')].map(li => li.textContent)).toEqual([expect.stringContaining('shot.png'), expect.stringContaining('image.png'), expect.stringContaining('notes.md')]);
    fireEvent.change(within(files).getByLabelText('Choose files'), { target: { files: [new File(['PK'], 'data.zip', { type: 'application/zip' })] } });
    expect(within(files).getByRole('alert').textContent).toMatch(/data.zip: attach images/);
    fireEvent.click(screen.getByRole('button', { name: 'Remove image.png' }));
    expect(chips().querySelectorAll('li')).toHaveLength(2);
  });

  it('uploads the files first, in order, then creates the job with their ids', async () => {
    const order: string[] = [];
    uploadPending.mockImplementation(async (f: File) => { order.push(`upload ${f.name}`); return { id: `id-${f.name}` }; });
    createJob.mockImplementation(async () => { order.push('create'); return { job: { id: 'j1' } }; });
    await ready();
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: [png(), md()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/jobs/j1'));
    expect(order).toEqual(['upload shot.png', 'upload notes.md', 'create']);
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticketKey: 'ABC-9', attachmentIds: ['id-shot.png', 'id-notes.md'] });
  });

  it('without files it sends no attachmentIds', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).not.toHaveProperty('attachmentIds');
    expect(uploadPending).not.toHaveBeenCalled();
  });

  it('a refused job keeps the form and the chips, and a retry does not upload the files again', async () => {
    createJob.mockImplementationOnce(async () => { throw Object.assign(new Error('Jira has no ABC-9'), { code: 'ticket_not_found' }); });
    await ready();
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: [png(), md()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    expect((await screen.findByRole('alert', { name: 'Ticket key problem' })).textContent).toBe('Jira has no ABC-9');
    expect((screen.getByPlaceholderText('ABC-123') as HTMLInputElement).value).toBe('ABC-9');
    expect(chips().querySelectorAll('li')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/jobs/j1'));
    expect(uploadPending).toHaveBeenCalledTimes(2);
    expect(createJob.mock.calls[1]![0]).toMatchObject({ attachmentIds: ['id-shot.png', 'id-notes.md'] });
  });

  it('a failed upload creates no job and keeps the chips; the retry uploads only what is missing', async () => {
    let fail = true;
    uploadPending.mockImplementation(async (f: File) => { if (f.name === 'notes.md' && fail) throw new Error('attachment_type: not text'); return { id: `id-${f.name}` }; });
    await ready();
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: [png(), md()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/notes.md was not uploaded: attachment_type/));
    expect(createJob).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(uploadPending.mock.calls.map(c => c[0].name)).toEqual(['shot.png', 'notes.md', 'notes.md']);
  });

  it('the mic puts spoken text in the Description at the cursor, and Create job stops listening', async () => {
    installFakeSpeech();
    render(<NewJobPage />);
    const description = screen.getByRole('textbox', { name: 'Description' }) as HTMLTextAreaElement;
    fireEvent.change(description, { target: { value: 'Add a filter.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));
    FakeRecognition.last.hear({ interim: 'by status' });
    expect(screen.getByLabelText('Heard so far').textContent).toBe('by status');
    FakeRecognition.last.hear({ final: ['By status and owner.'] });
    expect(description.value).toBe('Add a filter. By status and owner.');
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-1' } });
    await waitFor(() => expect((screen.getByRole('button', { name: 'Create job' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ ticketText: 'Add a filter. By status and owner.' })));
    expect(FakeRecognition.last.aborted).toBe(true);
  });
});

describe('New job starts from the repo\'s defaults', () => {
  it('fills agent, review, autopilot and subagents from the repo, and back to the built-in ones for a repo without', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Opus-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'opus-app' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Opus 5.6'));
    expect(screen.getByRole('button', { name: 'Review agent and model' }).textContent).toContain('GPT-6.1 Sol');
    expect((screen.getByRole('switch', { name: /^Autopilot/ }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByRole('switch', { name: /^Subagents/ }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { provider: 'claude', model: 'opus', phaseModels: { review: 'codex:gpt-6.1-sol' }, autoApprovePlan: true, autoPush: true, subagents: true } });

    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'web-app' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Sonnet'));
    expect(screen.getByRole('switch', { name: /^Autopilot/ }).getAttribute('aria-checked')).toBe('false');
  });

  it('sends what the operator turned off, so the repo\'s default does not come back', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Opus-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Repo' }), { target: { value: 'opus-app' } });
    await waitFor(() => expect(screen.getByRole('switch', { name: /^Subagents/ }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('switch', { name: /^Subagents/ }));
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { subagents: false } });
  });

  it('says Codex cannot use subagents when Codex is the agent', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect(screen.queryByText(/Codex cannot use subagents/)).toBeNull();
    pick('Agent and model', /GPT-6\.1 Sol/);
    expect(screen.getByText(/Codex cannot use subagents/)).toBeTruthy();
  });

  it('a key Jira does not have in its project is shown under the key field', async () => {
    createJob.mockImplementation(async () => { throw Object.assign(new Error('ABC has no issue ABC-9999; check the key'), { code: 'ticket_not_found' }); });
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    const alert = await screen.findByRole('alert', { name: 'Ticket key problem' });
    expect(alert.textContent).toBe('ABC has no issue ABC-9999; check the key');
    expect(go).not.toHaveBeenCalled();
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-999' } });
    expect(screen.queryByRole('alert', { name: 'Ticket key problem' })).toBeNull();
  });

  it('a job can cover more tickets: each key added under Also covers goes with the job, and one can be taken off (plan 64)', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(screen.getByPlaceholderText('ABC-123'), { target: { value: 'ABC-7' } });
    const also = screen.getByRole('textbox', { name: 'Also covers' });
    for (const k of ['abc-8', 'ABC-9', 'ABC-10']) {
      fireEvent.change(also, { target: { value: k } });
      fireEvent.keyDown(also, { key: 'Enter' });
    }
    fireEvent.change(also, { target: { value: 'ABC-7' } });
    fireEvent.keyDown(also, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('ABC-7 is already in this job');
    fireEvent.click(screen.getByRole('button', { name: 'Remove ABC-9' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticketKey: 'ABC-7', alsoCovers: ['ABC-8', 'ABC-10'] });
  });
});
