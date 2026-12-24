// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { BUILTIN_MODELS } from '@runner-next/core';
import { ModelPicker, type AgentModels } from './ModelPicker';

afterEach(cleanup);
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

const agents: AgentModels[] = [
  { provider: 'claude', source: 'runner', models: [...BUILTIN_MODELS.claude, { id: 'claude-opus-4-8', label: 'Opus 4.8', description: 'Older', efforts: [], isDefault: false }] },
  { provider: 'codex', source: 'builtin', models: BUILTIN_MODELS.codex },
];

function open(name: RegExp) {
  const trigger = screen.getByRole('button', { name });
  fireEvent.keyDown(trigger, { key: 'Enter' });
  return trigger;
}

describe('ModelPicker', () => {
  it('shows the agent and model it is set to, and picks a model of another agent', () => {
    const onChange = vi.fn();
    render(<ModelPicker label="Model" agents={agents} value={{ provider: 'claude', model: 'opus' }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: /Model/ }).textContent).toContain('Claude · Opus 5.6');
    open(/Model/);
    expect(screen.getByText('Built-in list')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitemradio', { name: /GPT-6.1 Terra/ }));
    expect(onChange).toHaveBeenCalledWith({ provider: 'codex', model: 'gpt-6.1-terra' });
  });

  it('keeps older models under "More models"', () => {
    render(<ModelPicker label="Model" agents={agents} value={{ provider: 'claude', model: 'opus' }} onChange={() => {}} />);
    open(/Model/);
    expect(screen.queryByRole('menuitemradio', { name: /Opus 4.8/ })).toBeNull();
    expect(screen.getAllByRole('menuitem', { name: /More models/ }).length).toBeGreaterThan(0);
  });

  it('while a phase runs, says that another agent takes over from the next phase', () => {
    render(<ModelPicker label="Model" agents={agents} value={{ provider: 'claude', model: 'opus' }} liveProvider="claude" onChange={() => {}} />);
    open(/Model/);
    expect(screen.getByRole('menuitemradio', { name: /GPT-6.1 Terra/ }).textContent).toContain('from the next phase');
    expect(screen.getByRole('menuitemradio', { name: /Fable 5.2/ }).textContent).not.toContain('from the next phase');
  });

  it('offers "Same as the job", which clears the choice', () => {
    const onChange = vi.fn();
    render(<ModelPicker label="Review" agents={agents} value={{ provider: 'codex', model: 'gpt-6-luna' }} sameAs={{ provider: 'claude', model: 'opus' }} onChange={onChange} />);
    open(/Review/);
    fireEvent.click(screen.getByRole('menuitemradio', { name: /Same as the job/ }));
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('sets a Codex reasoning effort on the chosen model', () => {
    const onChange = vi.fn();
    render(<ModelPicker label="Model" agents={agents} value={{ provider: 'codex', model: 'gpt-6.1-terra' }} onChange={onChange} />);
    expect(screen.getByRole('button', { name: /Model/ }).textContent).toContain('Codex · GPT-6.1 Terra');
    open(/Model/);
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'high' }));
    expect(onChange).toHaveBeenCalledWith({ provider: 'codex', model: 'gpt-6.1-terra:high' });
  });

  it('shows a model it does not know by its id', () => {
    render(<ModelPicker label="Model" agents={agents} value={{ provider: 'claude', model: 'claude-sonnet-9' }} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /Model/ }).textContent).toContain('Claude · claude-sonnet-9');
  });

  it('shows a connected maker by its name, and does not offer it in a project where it may not work (plan 73)', () => {
    const makers: AgentModels[] = [...agents, { provider: 'deepseek', source: 'maker', models: [{ id: 'deepseek-v4-pro', label: 'DeepSeek V4 Pro', description: 'Cannot see pictures', efforts: [], isDefault: true }], repoIds: ['shop'] },
      { provider: 'custom', source: 'maker', label: 'Our gateway', models: [{ id: 'm1', label: 'm1', description: '', efforts: [], isDefault: true }], repoIds: [] }];
    render(<ModelPicker label="Model" agents={makers} value={{ provider: 'custom', model: 'm1' }} project={{ id: 'admin', name: 'Admin portal' }} onChange={() => {}} />);
    expect(screen.getByRole('button', { name: /Model/ }).textContent).toContain('Our gateway · m1');
    open(/Model/);
    expect(screen.getByRole('group', { name: 'DeepSeek' }).textContent).toContain('not Admin portal');
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek V4 Pro/ }).getAttribute('aria-disabled')).toBe('true');
    cleanup();
    render(<ModelPicker label="Model" agents={makers} value={{ provider: 'claude', model: 'opus' }} project={{ id: 'shop', name: 'Shop' }} onChange={() => {}} />);
    open(/Model/);
    expect(screen.getByRole('menuitemradio', { name: /DeepSeek V4 Pro/ }).getAttribute('aria-disabled')).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Connect another model' }).getAttribute('href')).toBe('#/settings/models');
  });
});
