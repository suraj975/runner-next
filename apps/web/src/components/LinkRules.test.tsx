// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import type { LinkRule } from '@runner-next/core';

let saved: LinkRule[] = [];
const saves: LinkRule[][] = [];
let refuse: string | null = null;
vi.mock('../lib/api', async original => ({
  ...await original<typeof import('../lib/api')>(),
  api: {
    linkRules: async () => ({ rules: saved, updatedBy: 'alex', updatedAt: '2026-12-10T09:00:00Z' }),
    saveLinkRules: async (rules: LinkRule[]) => {
      saves.push(rules);
      if (refuse) throw new Error(refuse);
      saved = rules;
      return { rules, updatedBy: 'alex', updatedAt: '2026-12-11T09:00:00Z' };
    },
  },
}));
const { LinkRules } = await import('./LinkRules');
afterEach(() => { cleanup(); saves.length = 0; refuse = null; });

const incident = { name: 'Incidents', pattern: 'INC{number}', url: 'https://desk.example.com/incident/{number}' };
const wiki = { name: 'Confluence', pattern: 'CONF-{id}', url: 'https://wiki.example.com/pages/{id}' };
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('Settings → Links (plan 51)', () => {
  it('lists the rules and adds one, showing what a sample text becomes before saving', async () => {
    saved = [incident];
    render(<LinkRules />);
    const table = await screen.findByRole('table', { name: 'Link rules' });
    expect(within(table).getByText('Incidents')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add a link rule' }));
    type('Name', 'Confluence');
    type('Text to look for', 'CONF-{id}');
    type('Opens', 'https://wiki.example.com/pages/{id}');
    type('Try it', 'See CONF-PAY-12 and CONFX');
    const preview = within(screen.getByRole('status', { name: 'Preview' }));
    expect(preview.getByRole('link', { name: 'CONF-PAY-12' }).getAttribute('href')).toBe('https://wiki.example.com/pages/PAY-12');
    expect(preview.getByText('1 match')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves).toEqual([[incident, wiki]]));
    expect(await within(screen.getByRole('table', { name: 'Link rules' })).findByText('Confluence')).toBeTruthy();
  });

  it('says why a rule cannot be saved, before and after asking the control plane', async () => {
    saved = [];
    render(<LinkRules />);
    fireEvent.click(await screen.findByRole('button', { name: 'Add a link rule' }));
    type('Name', 'Desk');
    type('Text to look for', 'INC{number}');
    type('Opens', 'http://desk.example.com/{number}');
    expect(screen.getByRole('alert').textContent).toMatch(/https:\/\//);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    type('Opens', 'https://desk.example.com/{number}');
    refuse = 'At most 30 link rules.';
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toBe('At most 30 link rules.');
  });

  it('edits, moves and removes a rule, saving the whole list each time', async () => {
    saved = [incident, wiki];
    render(<LinkRules />);
    fireEvent.click(await screen.findByRole('button', { name: 'Move Confluence up' }));
    await waitFor(() => expect(saves.at(-1)).toEqual([wiki, incident]));
    fireEvent.click(screen.getByRole('button', { name: 'Edit Incidents' }));
    type('Name', 'Service desk');
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(saves.at(-1)).toEqual([wiki, { ...incident, name: 'Service desk' }]));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Confluence' }));
    await waitFor(() => expect(saves.at(-1)).toEqual([{ ...incident, name: 'Service desk' }]));
  });
});
