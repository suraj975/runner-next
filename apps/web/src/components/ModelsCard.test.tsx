// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { MakerView } from '../lib/api';

const deepseek: MakerView = { id: 'deepseek', label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', secret: 'MODEL_KEY_DEEPSEEK', models: [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', images: false }], repoIds: ['repo-1'], updatedAt: '', keyMissingOn: [] };
let makers: MakerView[] = [];
let codex = { newest: '0.180.0' as string | null, runners: [{ id: 'mac', name: 'my-mac', version: '0.180.0', old: false }] };
const api = {
  runners: vi.fn(async () => [{ id: 'mac', name: 'my-mac', agents: { claude: { signedIn: true, detail: '' }, codex: { signedIn: true, detail: '' } }, signIns: [], secrets: [] }]),
  models: vi.fn(async () => [{ provider: 'claude', source: 'runner', models: [{ id: 'opus' }, { id: 'sonnet' }] }, { provider: 'codex', source: 'runner', models: [{ id: 'gpt-6.3-astra' }] }]),
  codex: vi.fn(async () => codex),
  updateCodex: vi.fn(async (_id: string) => 'ask-1'),
  codexUpdate: vi.fn(async (_id: string): Promise<unknown> => ({ status: 'done', result: { version: '0.180.0' } })),
  makers: vi.fn(async () => makers),
  repos: vi.fn(async () => [{ id: 'repo-1', name: 'Demo shop' }, { id: 'repo-2', name: 'Admin portal' }]),
  saveMaker: vi.fn(async (_id: string, _body: unknown) => [deepseek]),
  removeMaker: vi.fn(async (_id: string): Promise<MakerView[]> => []),
};
vi.mock('../lib/api', () => ({ api: new Proxy({}, { get: (_, k: string) => (api as Record<string, unknown>)[k] }) }));

import { ModelsCard } from './ModelsCard';

beforeEach(() => { makers = []; codex = { newest: '0.180.0', runners: [{ id: 'mac', name: 'my-mac', version: '0.180.0', old: false }] }; });
afterEach(() => { cleanup(); vi.clearAllMocks(); });
const row = (name: string) => within(screen.getByRole('listitem', { name }));

describe('the Models card (plan 73, board 49)', () => {
  it('lists Claude, Codex and the makers, each with where it stands', async () => {
    makers = [{ ...deepseek, keyMissingOn: ['my-mac'] }];
    render(<ModelsCard />);
    expect(await screen.findByText('Your Claude plan · 2 models')).toBeTruthy();
    expect(row('Codex (OpenAI)').getByText('Signed in')).toBeTruthy();
    expect(row('DeepSeek').getByText('1 model · used in 1 project')).toBeTruthy();
    expect(row('DeepSeek').getByRole('status').textContent).toContain('The key is not on my-mac');
    for (const name of ['Kimi', 'GLM', 'Qwen', 'OpenRouter', 'On this computer', 'Another one']) expect(row(name).getByRole('button')).toBeTruthy();
    expect(screen.queryByText(/an older one/)).toBeNull();
  });

  it('shows as whom each agent is signed in: the email and plan, or that it is a key or a saved token (plan 76)', async () => {
    const mac = (id: string, claude: unknown, codex: unknown) => ({ id, name: id, agents: { claude: { signedIn: true, detail: '', account: claude }, codex: { signedIn: true, detail: '', account: codex } }, signIns: [], secrets: [] });
    api.runners.mockResolvedValueOnce([mac('my-mac', { method: 'account', email: 'sara@example.com', plan: 'Max plan' }, { method: 'api_key' })] as never);
    render(<ModelsCard />);
    expect(await screen.findByText('sara@example.com')).toBeTruthy();
    expect(row('Claude').getByText(/Max plan · 2 models/)).toBeTruthy();
    expect(row('Codex (OpenAI)').getByText('API key · 1 model')).toBeTruthy();
    cleanup();
    api.runners.mockResolvedValueOnce([mac('my-mac', { method: 'account', email: 'sara@example.com', plan: 'Max plan' }, { method: 'token' }), mac('office', { method: 'account', email: 'omar@example.com' }, undefined)] as never);
    render(<ModelsCard />);
    expect((await screen.findByRole('group', { name: 'Claude on office' })).textContent).toContain('omar@example.com');
    expect(screen.getByRole('group', { name: 'Claude on my-mac' }).textContent).toContain('sara@example.com, Max plan');
    expect(screen.getByRole('group', { name: 'Codex on my-mac' }).textContent).toContain('Saved token');
    expect(row('Claude').getByText('Your Claude plan · 2 models')).toBeTruthy();
  });

  it('says when Codex is old, updates it, and shows why when that fails', async () => {
    codex = { newest: '0.180.0', runners: [{ id: 'mac', name: 'my-mac', version: '0.160.1', old: true }] };
    api.codexUpdate.mockResolvedValueOnce({ status: 'failed', code: 'codex_in_use', error: 'Codex is at work in a job' });
    render(<ModelsCard pollMs={5} />);
    expect((await screen.findByText(/This Codex is version 0.160.1/)).textContent).toContain('The newest is 0.180.0');
    fireEvent.click(screen.getByRole('button', { name: 'Update Codex' }));
    expect(await screen.findByText('Codex is at work in a job')).toBeTruthy();
    codex = { newest: '0.180.0', runners: [{ id: 'mac', name: 'my-mac', version: '0.180.0', old: false }] };
    fireEvent.click(screen.getByRole('button', { name: 'Update Codex' }));
    await waitFor(() => expect(screen.queryByText(/This Codex is version/)).toBeNull());
    expect(api.updateCodex).toHaveBeenCalledWith('mac');
  });

  it('connects a maker with a key, its models and the projects ticked, after saying where the code goes', async () => {
    render(<ModelsCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect: DeepSeek' }));
    const d = within(await screen.findByRole('dialog', { name: 'Connect DeepSeek' }));
    expect(d.getByRole('link', { name: /Create a key at DeepSeek/ }).getAttribute('href')).toMatch(/^https:/);
    expect(d.getByText('Your code and tickets go to DeepSeek')).toBeTruthy();
    expect(d.getByText('Sends one short test message')).toBeTruthy();
    const connect = d.getByRole('button', { name: 'Connect' }) as HTMLButtonElement;
    expect(connect.disabled).toBe(true);
    fireEvent.change(d.getByLabelText(/API key/), { target: { value: ' made-up ' } });
    fireEvent.click(await d.findByLabelText('Demo shop'));
    fireEvent.click(d.getByRole('button', { name: 'Add a model' }));
    fireEvent.change(d.getByLabelText('Model 3'), { target: { value: 'new-one[1m]' } });
    fireEvent.click(connect);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.saveMaker).toHaveBeenCalledWith('deepseek', { key: 'made-up', repoIds: ['repo-1'], models: [
      { id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', images: false }, { id: 'deepseek-flash[1m]', label: 'DeepSeek Flash', images: true }, { id: 'new-one[1m]', label: 'new-one', images: false }] });
    expect(row('DeepSeek').getByText('Connected')).toBeTruthy();
  });

  it('keeps the dialog and what was typed when the maker refuses, with its reason', async () => {
    api.saveMaker.mockRejectedValueOnce(new Error('DeepSeek refused the key: no such key'));
    render(<ModelsCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect: DeepSeek' }));
    const d = within(await screen.findByRole('dialog'));
    fireEvent.change(d.getByLabelText(/API key/), { target: { value: 'made-up' } });
    fireEvent.click(d.getByRole('button', { name: 'Connect' }));
    expect(await d.findByText('DeepSeek refused the key: no such key')).toBeTruthy();
    expect((d.getByLabelText(/API key/) as HTMLInputElement).value).toBe('made-up');
  });

  it('changes the projects of a connected maker without its key again, and disconnects it', async () => {
    makers = [deepseek];
    render(<ModelsCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Change: DeepSeek' }));
    let d = within(await screen.findByRole('dialog', { name: 'Change DeepSeek' }));
    expect(d.queryByText('Sends one short test message')).toBeNull();
    fireEvent.click(await d.findByLabelText('Admin portal'));
    fireEvent.click(d.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.saveMaker).toHaveBeenCalledWith('deepseek', { models: deepseek.models, repoIds: ['repo-1', 'repo-2'] }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change: DeepSeek' }));
    d = within(await screen.findByRole('dialog'));
    fireEvent.click(d.getByRole('button', { name: 'Disconnect' }));
    expect(await screen.findByRole('button', { name: 'Connect: DeepSeek' })).toBeTruthy();
  });

  it('asks for no key for models on this computer, and says nothing about code leaving it', async () => {
    render(<ModelsCard />);
    fireEvent.click(await screen.findByRole('button', { name: 'Connect: On this computer' }));
    const d = within(await screen.findByRole('dialog', { name: 'Connect Ollama on this computer' }));
    expect(d.queryByLabelText(/API key/)).toBeNull();
    expect(d.queryByText(/Your code and tickets go to/)).toBeNull();
    fireEvent.change(d.getByLabelText('Address'), { target: { value: 'http://big-machine:11434' } });
    expect(d.getByText(/Your code and tickets go to/)).toBeTruthy();
  });
});
