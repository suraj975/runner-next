// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { configure, render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';

// The lookup waits for a pause in the typing, which a busy machine makes longer.
configure({ asyncUtilTimeout: 5000 });

globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const createJob = vi.fn(async (_body: unknown) => ({ job: { id: 'j1' } }));
const tools = (...on: string[]) => ({ tools: ['jira', 'asana', 'notion', 'linear', 'github'].map(id => ({ id, connected: on.includes(id) })), nextName: 'TASK-7' });
const FOUND = { state: 'found', tool: 'jira', key: 'ABC-1', nextName: 'TASK-7', url: 'u', title: 'Refund totals are cut off', status: 'In progress', subtasks: 2, comments: 3, images: 1, files: 0 };
const ticketTools = vi.fn(async (): Promise<unknown> => tools('jira'));
const lookupTicket = vi.fn(async (_t: string, _tool?: string): Promise<unknown> => FOUND);
const connectTicketTool = vi.fn(async (_tool: string, _v: string): Promise<unknown> => ({ ...tools('notion'), as: 'Sam' }));
const uploadPending = vi.fn(async (f: File) => ({ id: `id-${f.name}` }));
vi.mock('../lib/api', () => ({
  api: {
    repos: vi.fn(async () => [
      { id: 'web-app', name: 'Web-App', profileRevision: 1, profile: { defaultBase: 'develop', environments: [], skillTemplate: 'team' } },
      { id: 'admin-app', name: 'Admin-App', profileRevision: 1, profile: { defaultBase: 'develop', skillTemplate: 'team', defaultEnvironment: 'UAT', defaultTemplate: 'standard-ui',
        environments: [{ name: 'UAT', apps: [{ name: 'admin', command: 'npm run admin:uat', port: 5055, path: '/' }, { name: 'portal', command: 'npm run portal:uat', port: 5056, path: '/' }] }, { name: 'Dev', apps: [{ name: 'admin', command: 'npm run admin:dev', port: 5055, path: '/' }] }] } },
      { id: 'opus-app', name: 'Opus-App', profileRevision: 1, profile: { defaultBase: 'main', environments: [], skillTemplate: 'team',
        jobDefaults: { agent: 'claude:opus', review: 'codex:gpt-6.2-sol', autopilot: true, subagents: true } } },
    ]),
    skillTemplates: vi.fn(async () => [
      { name: 'team', title: 'Team workflow', description: '', skills: ['a'], source: 'shipped' },
      { name: 'starter', title: 'Starter', description: '', skills: ['b'], source: 'shipped' },
    ]),
    templates: vi.fn(async () => [{ id: 'standard', phases: [] }, { id: 'quick', phases: [] }, { id: 'standard-ui', phases: [] }]),
    models: vi.fn(async () => { throw new Error('no runner'); }),
    createJob: (b: unknown) => createJob(b),
    uploadPending: (f: File) => uploadPending(f),
    ticketTools: () => ticketTools(),
    lookupTicket: (t: string, tool?: string) => lookupTicket(t, tool),
    connectTicketTool: (tool: string, v: string) => connectTicketTool(tool, v),
  },
}));
const go = vi.fn();
vi.mock('../lib/router', () => ({ go: (to: string) => go(to) }));

const { NewJobPage } = await import('./NewJobPage');
const { FakeRecognition, installFakeSpeech } = await import('../lib/fake-speech');

afterEach(() => { cleanup(); localStorage.clear(); createJob.mockReset(); createJob.mockImplementation(async () => ({ job: { id: 'j1' } })); uploadPending.mockClear(); go.mockClear(); lookupTicket.mockReset(); lookupTicket.mockImplementation(async () => FOUND); connectTicketTool.mockClear(); });

const ticketField = () => screen.getByRole('textbox', { name: 'What needs to be done' });
const openMore = () => fireEvent.click(screen.getByRole('button', { name: 'More' }));

const pick = (label: string, option: RegExp) => {
  fireEvent.keyDown(screen.getByRole('button', { name: label }), { key: 'Enter' });
  fireEvent.click(screen.getByRole('menuitemradio', { name: option }));
};

describe('New job', () => {
  it('the ticket field is filled from the address', async () => {
    render(<NewJobPage ticket="SHOP-4502" />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect((ticketField() as HTMLInputElement).value).toBe('SHOP-4502');
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'SHOP-4502' });
  });

  it('creates the job with the agent and model picked, not the pre-selected one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-3811' } });
    pick('Agent and model', /Opus 5\.6/);
    expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Opus 5.6');
    openMore();
    pick('Review agent and model', /GPT-6\.2 Sol/);
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'ABC-3811', config: { provider: 'claude', model: 'opus', phaseModels: { review: 'codex:gpt-6.2-sol' } } });
  });

  it('where it runs: the repo\'s environments with its default picked, a start branch, and a skill template for this job', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-6420' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'admin-app' } });
    openMore();
    const envs = await screen.findByRole('radiogroup', { name: 'Environment' });
    expect(within(envs).getByRole('radio', { name: /UAT/ }).getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/The preview and the browser check can run admin \(localhost:5055\) and portal \(localhost:5056\)/)).toBeTruthy();
    fireEvent.click(within(envs).getByRole('radio', { name: /Dev/ }));
    const branch = screen.getByRole('textbox', { name: 'Start from branch' }) as HTMLInputElement;
    expect(branch.placeholder).toBe('develop');
    fireEvent.change(branch, { target: { value: 'release/29' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Skill template' }), { target: { value: 'starter' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ repoId: 'admin-app', baseBranch: 'release/29', config: { environment: 'Dev', skillTemplate: 'starter' } });
  });

  it('the repo defaults are not pinned on the job, and a repo without environments says how to add one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    openMore();
    expect(screen.getByText(/No environments yet/)).toBeTruthy();
    fireEvent.change(ticketField(), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    const body = createJob.mock.calls[0]![0] as { baseBranch?: string; config: Record<string, unknown> };
    expect(body.baseBranch).toBeUndefined();
    expect(body.config.environment).toBeUndefined();
    expect(body.config.skillTemplate).toBeUndefined();
  });

  it('preselects the repo\'s default pipeline and follows the repo, until the operator picks one', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    openMore();
    const pipeline = () => (screen.getByRole('combobox', { name: 'Pipeline' }) as HTMLSelectElement).value;
    expect(pipeline()).toBe('standard');
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'admin-app' } });
    expect(pipeline()).toBe('standard-ui');
    fireEvent.change(ticketField(), { target: { value: 'ABC-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ repoId: 'admin-app', templateId: 'standard-ui' });

    fireEvent.change(screen.getByRole('combobox', { name: 'Pipeline' }), { target: { value: 'quick' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'web-app' } });
    expect(pipeline()).toBe('quick');
  });

  it('a Codex job is created on Codex with the Codex model picked', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-1' } });
    pick('Agent and model', /GPT-6\.1 Terra/);
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { provider: 'codex', model: 'gpt-6.1-terra' } });
  });

  it('without a pick it says so: the job uses the pre-selected Claude Sonnet', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Sonnet 5.6');
  });
});

describe('Files on New job', () => {
  const png = (name = 'shot.png') => new File([new Uint8Array(2048)], name, { type: 'image/png' });
  const md = (name = 'notes.md') => new File(['# notes'], name, { type: 'text/markdown' });
  const chips = () => screen.getByRole('list', { name: 'Attached files' });
  const ready = async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-9' } });
  };
  beforeEach(() => {
    URL.createObjectURL = vi.fn(() => 'blob:thumb');
    URL.revokeObjectURL = vi.fn();
  });

  it('takes files from the paperclip, pasted into the description, and dropped on the Files area, as chips', async () => {
    await ready();
    const files = screen.getByRole('region', { name: 'Files' });
    fireEvent.change(within(files).getByLabelText('Choose files'), { target: { files: [png()] } });
    fireEvent.paste(ticketField(), { clipboardData: { files: [new File([new Uint8Array(4)], 'image.png', { type: 'image/png' })], getData: () => '' } });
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
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/jobs/j1'));
    expect(order).toEqual(['upload shot.png', 'upload notes.md', 'create']);
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'ABC-9', attachmentIds: ['id-shot.png', 'id-notes.md'] });
  });

  it('without files it sends no attachmentIds', async () => {
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).not.toHaveProperty('attachmentIds');
    expect(uploadPending).not.toHaveBeenCalled();
  });

  it('a refused job keeps the form and the chips, and a retry does not upload the files again', async () => {
    createJob.mockImplementationOnce(async () => { throw Object.assign(new Error('Jira has no ABC-9'), { code: 'ticket_not_found' }); });
    await ready();
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: [png(), md()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    expect((await screen.findByRole('alert', { name: 'Ticket problem' })).textContent).toBe('Jira has no ABC-9');
    expect((ticketField() as HTMLInputElement).value).toBe('ABC-9');
    expect(chips().querySelectorAll('li')).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(go).toHaveBeenCalledWith('/jobs/j1'));
    expect(uploadPending).toHaveBeenCalledTimes(2);
    expect(createJob.mock.calls[1]![0]).toMatchObject({ attachmentIds: ['id-shot.png', 'id-notes.md'] });
  });

  it('a failed upload creates no job and keeps the chips; the retry uploads only what is missing', async () => {
    let fail = true;
    uploadPending.mockImplementation(async (f: File) => { if (f.name === 'notes.md' && fail) throw new Error('attachment_type: not text'); return { id: `id-${f.name}` }; });
    await ready();
    fireEvent.change(screen.getByLabelText('Choose files'), { target: { files: [png(), md()] } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/notes.md was not uploaded: attachment_type/));
    expect(createJob).not.toHaveBeenCalled();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(uploadPending.mock.calls.map(c => c[0].name)).toEqual(['shot.png', 'notes.md', 'notes.md']);
  });

  it('the mic puts spoken text in the Description at the cursor, and Start job stops listening', async () => {
    installFakeSpeech();
    render(<NewJobPage />);
    const description = await screen.findByRole('textbox', { name: 'What needs to be done' }) as HTMLTextAreaElement;
    fireEvent.change(description, { target: { value: 'Add a filter.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start voice input' }));
    FakeRecognition.last.hear({ interim: 'by status' });
    expect(screen.getByLabelText('Heard so far').textContent).toBe('by status');
    FakeRecognition.last.hear({ final: ['By status and owner.'] });
    expect(description.value).toBe('Add a filter. By status and owner.');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Start job' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalledWith(expect.objectContaining({ ticketText: 'Add a filter. By status and owner.' })));
    expect(FakeRecognition.last.aborted).toBe(true);
  });
});

describe('New job starts from the repo\'s defaults', () => {
  it('fills agent, review, autopilot and subagents from the repo, and back to the built-in ones for a repo without', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Opus-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'opus-app' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Opus 5.6'));
    const approvals = () => (screen.getByRole('combobox', { name: 'Approvals' }) as HTMLSelectElement).value;
    expect(approvals()).toBe('auto');
    openMore();
    expect(screen.getByRole('button', { name: 'Review agent and model' }).textContent).toContain('GPT-6.2 Sol');
    expect((screen.getByRole('switch', { name: /^Subagents/ }) as HTMLInputElement).getAttribute('aria-checked')).toBe('true');
    fireEvent.change(ticketField(), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { provider: 'claude', model: 'opus', phaseModels: { review: 'codex:gpt-6.2-sol' }, autoApprovePlan: true, autoPush: true, subagents: true } });

    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'web-app' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Agent and model' }).textContent).toContain('Sonnet'));
    expect(approvals()).toBe('ask');
  });

  it('sends what the operator turned off, so the repo\'s default does not come back', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Opus-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'opus-app' } });
    openMore();
    await waitFor(() => expect(screen.getByRole('switch', { name: /^Subagents/ }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(screen.getByRole('switch', { name: /^Subagents/ }));
    fireEvent.change(ticketField(), { target: { value: 'ABC-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ config: { subagents: false } });
  });

  it('says Codex cannot use subagents when Codex is the agent', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    openMore();
    expect(screen.queryByText(/Codex cannot use subagents/)).toBeNull();
    pick('Agent and model', /GPT-6\.2 Sol/);
    expect(screen.getByText(/Codex cannot use subagents/)).toBeTruthy();
  });

  it('a key Jira does not have in its project is shown under the box', async () => {
    createJob.mockImplementation(async () => { throw Object.assign(new Error('ABC has no issue ABC-9999; check the key'), { code: 'ticket_not_found' }); });
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-9999' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    const alert = await screen.findByRole('alert', { name: 'Ticket problem' });
    expect(alert.textContent).toBe('ABC has no issue ABC-9999; check the key');
    expect(go).not.toHaveBeenCalled();
    fireEvent.change(ticketField(), { target: { value: 'ABC-999' } });
    expect(screen.queryByRole('alert', { name: 'Ticket problem' })).toBeNull();
  });

  it('a job can cover more tickets: each key added under Also covers goes with the job, and one can be taken off (plan 64)', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    fireEvent.change(ticketField(), { target: { value: 'ABC-7' } });
    openMore();
    const also = screen.getByRole('textbox', { name: 'Also covers' });
    for (const k of ['abc-8', 'ABC-9', 'ABC-10']) {
      fireEvent.change(also, { target: { value: k } });
      fireEvent.keyDown(also, { key: 'Enter' });
    }
    fireEvent.change(also, { target: { value: 'ABC-7' } });
    fireEvent.keyDown(also, { key: 'Enter' });
    expect(screen.getByRole('alert').textContent).toContain('ABC-7 is already in this job');
    fireEvent.click(screen.getByRole('button', { name: 'Remove ABC-9' }));
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'ABC-7', alsoCovers: ['ABC-8', 'ABC-10'] });
  });
});

describe('Where the task is (plan 72)', () => {
  const link = 'https://www.notion.so/acme/Dark-mode-1a2b3c4d5e6f708192a3b4c5d6e7f809';
  const create = () => screen.getByRole('button', { name: 'Start job' }) as HTMLButtonElement;
  const typeTicket = async (value: string) => { fireEvent.change(await screen.findByRole('textbox', { name: 'What needs to be done' }), { target: { value } }); };

  it('with no tool connected a written task goes with its text and no ticket, though it starts with a key', async () => {
    ticketTools.mockResolvedValueOnce(tools());
    render(<NewJobPage />);
    const text = await screen.findByRole('textbox', { name: 'What needs to be done' });
    await screen.findByRole('option', { name: 'Web-App' });
    openMore();
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('TASK-7');
    expect(screen.queryByRole('textbox', { name: 'Also covers' })).toBeNull();
    fireEvent.change(text, { target: { value: 'ABC-3 right-align the totals' } });
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    const body = createJob.mock.calls[0]![0] as object;
    expect(body).toMatchObject({ ticketText: 'ABC-3 right-align the totals' });
    expect(body).not.toHaveProperty('ticket');
    // The next free name is the server's to give; only one typed here is sent.
    expect(body).not.toHaveProperty('name');
  });

  it('a name typed for a written task goes with it, and a key searched on the board is its name', async () => {
    ticketTools.mockResolvedValueOnce(tools());
    render(<NewJobPage ticket="SHOP-9" />);
    await screen.findByRole('option', { name: 'Web-App' });
    openMore();
    const name = await screen.findByRole('textbox', { name: 'Name' }) as HTMLInputElement;
    await waitFor(() => expect((ticketField() as HTMLTextAreaElement).value).toBe(''));
    expect(name.value).toBe('SHOP-9');
    fireEvent.change(screen.getByRole('textbox', { name: 'What needs to be done' }), { target: { value: 'x' } });
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ name: 'SHOP-9' });
  });

  it('shows what it found before the job is made; a ticket with its own number needs no name', async () => {
    render(<NewJobPage />);
    await typeTicket('ABC-1');
    const box = await screen.findByRole('region', { name: 'Ticket found' });
    expect(box.textContent).toContain('ABC-1 in Jira: Refund totals are cut off');
    expect(box.textContent).toContain('In progress · 2 subtasks · 3 comments · 1 image');
    expect(within(box).getByRole('link', { name: 'See it' }).getAttribute('href')).toBe('u');
    openMore();
    expect(screen.queryByRole('textbox', { name: 'Name' })).toBeNull();
  });

  it('typing a key looks it up once, when the typing pauses', async () => {
    render(<NewJobPage />);
    for (const v of ['ABC-1', 'ABC-12', 'ABC-123']) await typeTicket(v);
    await screen.findByRole('region', { name: 'Ticket found' });
    expect(lookupTicket.mock.calls.map(c => c[0])).toEqual(['ABC-123']);
  });

  it('a link to a tool that is not connected is connected there and read; until then no job can be made', async () => {
    lookupTicket.mockResolvedValueOnce({ state: 'connect', tool: 'notion' }).mockResolvedValueOnce({ ...FOUND, tool: 'notion', key: null });
    render(<NewJobPage />);
    await typeTicket(link);
    const box = await screen.findByRole('region', { name: 'Connect Notion' });
    expect(box.textContent).toContain('This is a Notion page. Connect Notion once to read it.');
    expect(create().disabled).toBe(true);
    fireEvent.change(within(box).getByLabelText('Notion token'), { target: { value: 'ntn-secret' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Connect and read' }));
    expect((await screen.findByRole('region', { name: 'Ticket found' })).textContent).toContain('Notion: Refund totals are cut off');
    openMore();
    expect(connectTicketTool).toHaveBeenCalledWith('notion', 'ntn-secret');
    expect((screen.getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('TASK-7');
    expect(create().disabled).toBe(false);
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: link });
  });

  it('a refused token is said in the box, and the task can be written instead with the notes kept', async () => {
    lookupTicket.mockResolvedValueOnce({ state: 'connect', tool: 'notion' });
    connectTicketTool.mockRejectedValueOnce(new Error('Notion rejected the token (401)'));
    render(<NewJobPage />);
    await typeTicket(`${link} dark mode`);
    const box = await screen.findByRole('region', { name: 'Connect Notion' });
    fireEvent.change(within(box).getByLabelText('Notion token'), { target: { value: 'bad' } });
    fireEvent.keyDown(within(box).getByLabelText('Notion token'), { key: 'Enter' });
    expect((await within(box).findByRole('alert')).textContent).toBe('Notion rejected the token (401)');
    expect(createJob).not.toHaveBeenCalled();
    fireEvent.click(within(box).getByRole('button', { name: 'use it as plain text' }));
    expect(screen.queryByRole('region', { name: 'Connect Notion' })).toBeNull();
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticketText: `${link} dark mode` });
    expect(createJob.mock.calls[0]![0]).not.toHaveProperty('ticket');
  });

  it('a key two tools could have asks which, and the job says so', async () => {
    lookupTicket.mockResolvedValueOnce({ state: 'choose', tools: ['jira', 'linear'] }).mockResolvedValueOnce({ ...FOUND, tool: 'linear', key: 'ENG-7' });
    render(<NewJobPage />);
    await typeTicket('eng-7');
    const box = await screen.findByRole('region', { name: 'Choose the tool' });
    expect(create().disabled).toBe(true);
    fireEvent.click(within(box).getByRole('button', { name: 'Linear' }));
    await screen.findByRole('region', { name: 'Ticket found' });
    expect(lookupTicket).toHaveBeenLastCalledWith('eng-7', 'linear');
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'eng-7', tool: 'linear' });
  });

  it('says why a ticket could not be read', async () => {
    lookupTicket.mockRejectedValueOnce(new Error('Notion has no such ticket for this token (404): in Notion open the page'));
    render(<NewJobPage />);
    await typeTicket(link);
    expect((await screen.findByRole('alert', { name: 'Ticket problem' })).textContent).toContain('in Notion open the page');
  });

  it('what follows the ticket goes with it as the note, and typing it does not look the ticket up again', async () => {
    render(<NewJobPage />);
    await typeTicket('ABC-1');
    await screen.findByRole('region', { name: 'Ticket found' });
    await typeTicket('ABC-1 the export should match the grid');
    fireEvent.click(create());
    await waitFor(() => expect(createJob).toHaveBeenCalled());
    expect(createJob.mock.calls[0]![0]).toMatchObject({ ticket: 'ABC-1', ticketText: 'the export should match the grid' });
    expect(lookupTicket).toHaveBeenCalledTimes(1);
  });

  it('nothing to do yet: Start job waits for a task or a file', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Web-App' });
    expect(create().disabled).toBe(true);
    await typeTicket('Right-align the totals');
    expect(create().disabled).toBe(false);
  });
});

describe('what is filled in for you (plan 74)', () => {
  it('one line says what More is set to, and it goes when More is open', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'admin-app' } });
    const line = await screen.findByText(/browser check · UAT · from develop · Team workflow skills/);
    openMore();
    expect(line.isConnected).toBe(false);
  });

  it('opens on the project of the last job started here', async () => {
    render(<NewJobPage />);
    await screen.findByRole('option', { name: 'Admin-App' });
    fireEvent.change(screen.getByRole('combobox', { name: 'Project' }), { target: { value: 'admin-app' } });
    fireEvent.change(ticketField(), { target: { value: 'Right-align the totals' } });
    fireEvent.click(screen.getByRole('button', { name: 'Start job' }));
    await waitFor(() => expect(go).toHaveBeenCalled());
    cleanup();
    render(<NewJobPage />);
    await waitFor(() => expect((screen.getByRole('combobox', { name: 'Project' }) as HTMLSelectElement).value).toBe('admin-app'));
  });
});
