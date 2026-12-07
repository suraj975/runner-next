// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { Skill } from '@runner-next/core';

const skills: Skill[] = [
  { name: 'plan-from-ticket', description: 'Plan well.', phases: ['analysis'], default: true, content: '# Plan\nBODY-PLAN', path: '/s/plan', source: 'bundled' },
  { name: 'frontend-quality', description: 'UI checks.', phases: ['implementation', 'review'], default: false, content: '# UI', path: '/s/ui', source: 'bundled' },
  { name: 'tdd', description: 'Tests first.', phases: ['implementation', 'fix'], default: true, content: 'OURS', path: 'library:tdd@1', source: 'library' },
];

const saveSkill = vi.fn(async (_n: string, _m: string, _keep?: boolean) => ({ skill: skills[0]! }));
const updateRepo = vi.fn(async (_id: string, _b: unknown) => ({}));
const templates = [
  { name: 'ours', title: 'Our workflow', description: 'Ours.', skills: ['plan-from-ticket', 'tdd', 'frontend-quality'], source: 'shipped' },
  { name: 'starter', title: 'Starter', description: 'General.', skills: ['plan-from-ticket', 'ghost'], source: 'shipped' },
  { name: 'team', title: 'Team A', description: 'Team skills.', skills: ['tdd'], source: 'library', updatedBy: 'alice', updatedAt: '2026-11-24T00:00:00Z' },
];
const saveSkillTemplate = vi.fn(async (_n: string, _b: unknown) => ({ template: templates[2]! }));
const deleteSkillTemplate = vi.fn(async (n: string) => ({ removed: n }));
const repo = { id: 'web-app', name: 'Web-App', profileRevision: 1, profile: { path: '/r', repoSkills: [], skillSwitches: { 'frontend-quality': true }, skillTemplate: 'ours' } };
vi.mock('../lib/api', () => ({
  api: {
    skills: vi.fn(async () => ({ phases: ['analysis', 'implementation', 'fix', 'review', 'discussion'], effective: skills, library: ['tdd'], runners: [{ id: 'r', name: 'mac', lastSeenAt: null }] })),
    skill: vi.fn(async (name: string) => ({ skill: skills.find(s => s.name === name) ?? null, history: [{ revision: 1, actor: 'alice', createdAt: '2026-11-24T00:00:00Z', deleted: false }] })),
    saveSkill: (n: string, m: string, keep?: boolean) => keep ? saveSkill(n, m, keep) : saveSkill(n, m),
    resetSkill: vi.fn(),
    repos: vi.fn(async () => [repo]),
    updateRepo: (id: string, b: unknown) => updateRepo(id, b),
    skillTemplates: vi.fn(async () => templates),
    saveSkillTemplate: (n: string, b: unknown) => saveSkillTemplate(n, b),
    deleteSkillTemplate: (n: string) => deleteSkillTemplate(n),
  },
}));

const { SkillsPage } = await import('./SkillsPage');
const { api } = await import('../lib/api');

afterEach(() => { cleanup(); saveSkill.mockClear(); saveSkillTemplate.mockClear(); deleteSkillTemplate.mockClear(); vi.mocked(api.skill).mockClear(); });

describe('SkillsPage', () => {
  it('is one view: no project picker and no second grid of every skill', async () => {
    render(<SkillsPage />);
    await screen.findByRole('region', { name: 'Our workflow by phase' });
    expect(screen.queryByLabelText('Project')).toBeNull();
    expect(screen.queryByRole('region', { name: 'implementation' })).toBeNull();
  });

  it('shows the picked template\'s skills by phase with source and opt-in, and opens a skill\'s text', async () => {
    render(<SkillsPage />);
    const byPhase = await screen.findByRole('region', { name: 'Our workflow by phase' });
    expect(within(within(byPhase).getByRole('group', { name: 'implementation' })).getAllByRole('button').map(b => b.textContent)).toEqual(['tddlibrary', 'frontend-quality (opt-in)bundled']);
    fireEvent.click(within(within(byPhase).getByRole('group', { name: 'analysis' })).getByRole('button', { name: /plan-from-ticket/ }));
    expect(await screen.findByText(/BODY-PLAN/)).toBeTruthy();
    expect(screen.getByText(/revision 1 · saved by alice/)).toBeTruthy();
  });

  it('each template card says which projects use it', async () => {
    render(<SkillsPage />);
    const cards = await screen.findByRole('region', { name: 'Skill templates' });
    expect((await within(cards).findByRole('button', { name: /Our workflow/ })).textContent).toContain('Used by Web-App');
    expect(within(cards).getByRole('button', { name: /Team A/ }).textContent).toContain('Used by no project');
  });

  it('lists the library skills a template leaves out, and adds one to it', async () => {
    render(<SkillsPage />);
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Skill templates' })).findByRole('button', { name: /Team A/ }));
    const others = await screen.findByRole('region', { name: 'Other skills in the library' });
    expect(within(others).getAllByRole('listitem').map(li => li.textContent)).toEqual(['frontend-quality · implementation, reviewAdd', 'plan-from-ticket · analysisAdd']);
    fireEvent.click(within(others).getByRole('button', { name: 'Add plan-from-ticket to Team A' }));
    await waitFor(() => expect(saveSkillTemplate).toHaveBeenCalledWith('team', { title: 'Team A', description: 'Team skills.', skills: ['tdd', 'plan-from-ticket'] }));
  });

  it('edits a skill and saves it to the library as SKILL.md', async () => {
    render(<SkillsPage />);
    const byPhase = await screen.findByRole('region', { name: 'Our workflow by phase' });
    fireEvent.click(within(within(byPhase).getByRole('group', { name: 'analysis' })).getByRole('button', { name: /plan-from-ticket/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const box = screen.getByLabelText('SKILL.md') as HTMLTextAreaElement;
    expect(box.value).toMatch(/^---\nname: plan-from-ticket\n/);
    fireEvent.change(box, { target: { value: box.value.replace('BODY-PLAN', 'BETTER PLAN') } });
    fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
    await waitFor(() => expect(saveSkill).toHaveBeenCalledOnce());
    await waitFor(() => expect(api.skill).toHaveBeenCalledTimes(2));
    expect(saveSkill.mock.calls[0]![0]).toBe('plan-from-ticket');
    expect(saveSkill.mock.calls[0]![1]).toContain('BETTER PLAN');
  });

  it('the editor shows clashes as you type and saves a clashing skill only when asked', async () => {
    render(<SkillsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'New skill' }));
    fireEvent.change(screen.getByLabelText('SKILL.md'), { target: { value: '---\nname: chatty\ndescription: d\nphases: [analysis]\n---\nWait for the developer to approve each section.\n' } });
    expect(screen.getByRole('list', { name: 'Clashes in chatty' }).textContent).toContain('waits_for_person');
    const save = screen.getByRole('button', { name: 'Save to library' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /Save as written anyway/ }));
    fireEvent.click(save);
    await waitFor(() => expect(saveSkill).toHaveBeenCalledWith('chatty', expect.stringContaining('Wait for the developer'), true));
  });

  it('a new skill from an uploaded file is saved under the name in its frontmatter', async () => {
    render(<SkillsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'New skill' }));
    const file = new File(['---\nname: api-contracts\ndescription: d\nphases: [review]\n---\nCheck DTOs.\n'], 'SKILL.md', { type: 'text/markdown' });
    fireEvent.change(screen.getByLabelText('Upload SKILL.md'), { target: { files: [file] } });
    await waitFor(() => expect((screen.getByLabelText('SKILL.md') as HTMLTextAreaElement).value).toContain('Check DTOs.'));
    fireEvent.click(screen.getByRole('button', { name: 'Save to library' }));
    await waitFor(() => expect(saveSkill).toHaveBeenCalledWith('api-contracts', expect.stringContaining('Check DTOs.')));
  });
});

const inFolder = (path: string, text: string) => {
  const f = new File([text], path.split('/').at(-1)!, { type: 'text/markdown' });
  Object.defineProperty(f, 'webkitRelativePath', { value: path });
  return f;
};

describe('SkillsPage skill templates', () => {
  it('shows one card per template and the selected template\'s skills by phase, flagging a skill that does not exist', async () => {
    render(<SkillsPage />);
    const cards = await screen.findByRole('region', { name: 'Skill templates' });
    expect((await within(cards).findByRole('button', { name: /Our workflow/ })).textContent).toContain('3 skills · shipped');
    expect(within(cards).getByRole('button', { name: /Team A/ }).textContent).toContain('1 skill · library');
    fireEvent.click(within(cards).getByRole('button', { name: /Starter/ }));
    const byPhase = await screen.findByRole('region', { name: 'Starter by phase' });
    expect(within(within(byPhase).getByRole('group', { name: 'analysis' })).getByText('plan-from-ticket')).toBeTruthy();
    expect(within(byPhase).getByText(/Not in the catalog: ghost/)).toBeTruthy();
    expect(within(byPhase).queryByRole('button', { name: 'Delete template' })).toBeNull();
  });

  it('a new template saves its name, title, description and ticked skills', async () => {
    render(<SkillsPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'New template' }));
    const form = await screen.findByRole('form', { name: 'New template' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'team-b' } });
    fireEvent.change(within(form).getByLabelText('Title'), { target: { value: 'Team B' } });
    fireEvent.change(within(form).getByLabelText('Description'), { target: { value: 'For team B.' } });
    fireEvent.click(within(form).getByLabelText('tdd'));
    fireEvent.click(within(form).getByRole('button', { name: 'Save template' }));
    await waitFor(() => expect(saveSkillTemplate).toHaveBeenCalledWith('team-b', { title: 'Team B', description: 'For team B.', skills: ['tdd'] }));
  });

  it('a library template can be deleted', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<SkillsPage />);
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Skill templates' })).findByRole('button', { name: /Team A/ }));
    fireEvent.click(within(await screen.findByRole('region', { name: 'Team A by phase' })).getByRole('button', { name: 'Delete template' }));
    await waitFor(() => expect(deleteSkillTemplate).toHaveBeenCalledWith('team'));
  });

  it('uploads a folder of SKILL.md files, asking phases for one without, then offers a template of them', async () => {
    render(<SkillsPage />);
    const files = [
      inFolder('team/api-contracts/SKILL.md', '---\nname: api-contracts\ndescription: Check DTOs.\nphases: [review]\ndefault: true\n---\nCheck DTOs.\n'),
      inFolder('team/new-page/SKILL.md', '---\nname: new-page\ndescription: Build pages with PageShell.\n---\nUse PageShell.\n'),
      inFolder('team/README.md', '# not a skill'),
    ];
    fireEvent.change(await screen.findByLabelText('Upload folder'), { target: { files } });
    const upload = await screen.findByRole('region', { name: 'Upload' });
    await within(upload).findByText('new-page');
    expect(within(upload).queryByText('README.md')).toBeNull();
    const save = within(upload).getByRole('button', { name: 'Save 2 skills' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(upload).getByLabelText('new-page: implementation'));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(saveSkill).toHaveBeenCalledTimes(2));
    expect(saveSkill).toHaveBeenCalledWith('api-contracts', expect.stringContaining('Check DTOs.'));
    expect(saveSkill).toHaveBeenCalledWith('new-page', expect.stringMatching(/phases: \[implementation\][\s\S]*Use PageShell/));
    fireEvent.click(await within(upload).findByRole('button', { name: 'Create a template from these 2 skills' }));
    const form = await screen.findByRole('form', { name: 'New template' });
    expect((within(form).getByLabelText('api-contracts') as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText('new-page') as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText('tdd') as HTMLInputElement).checked).toBe(false);
  });

  it('an upload says it was not checked by an AI agent, lists each clash with its fix, and saves a clashing skill only when asked', async () => {
    render(<SkillsPage />);
    const files = [
      inFolder('team/fine/SKILL.md', '---\nname: fine\ndescription: d\nphases: [review]\n---\nCheck permission wiring first.\n'),
      inFolder('team/chatty/SKILL.md', '---\nname: chatty\ndescription: d\nphases: [analysis]\n---\nAsk questions one at a time. Then git commit the spec.\n'),
    ];
    fireEvent.change(await screen.findByLabelText('Upload folder'), { target: { files } });
    const upload = await screen.findByRole('region', { name: 'Upload' });
    expect(within(upload).getByRole('alert').textContent).toMatch(/not checked by an AI agent/i);
    const clashes = within(upload).getByRole('list', { name: 'Clashes in chatty' });
    expect(clashes.textContent).toContain('waits_for_person');
    expect(clashes.textContent).toContain('decisions');
    expect(clashes.textContent).toContain('commits');
    expect(within(upload).queryByRole('list', { name: 'Clashes in fine' })).toBeNull();
    const save = within(upload).getByRole('button', { name: 'Save 2 skills' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(upload).getByRole('checkbox', { name: /Save as written anyway/ }));
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(saveSkill).toHaveBeenCalledTimes(2));
  });

  it('the guide to writing a skill for the runner is on the page', async () => {
    render(<SkillsPage />);
    fireEvent.click(await screen.findByText('How to write a skill that works here'));
    expect(screen.getByText(/submit_plan/)).toBeTruthy();
  });

  it('accepts several .md files picked one by one', async () => {
    render(<SkillsPage />);
    const file = new File(['---\nname: solo\ndescription: d\nphases: [fix]\n---\nbody\n'], 'solo.md', { type: 'text/markdown' });
    fireEvent.change(await screen.findByLabelText('Upload .md files'), { target: { files: [file] } });
    fireEvent.click(await within(await screen.findByRole('region', { name: 'Upload' })).findByRole('button', { name: 'Save 1 skill' }));
    await waitFor(() => expect(saveSkill).toHaveBeenCalledWith('solo', expect.stringContaining('body')));
  });
});
