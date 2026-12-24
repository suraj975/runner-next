// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, cleanup, within } from '@testing-library/react';

const stub = (name: string) => () => <p>{name}</p>;
vi.mock('./ReposPage', () => ({ ReposPage: stub('the projects') }));
vi.mock('./SkillsPage', () => ({ SkillsPage: stub('the skills') }));
vi.mock('./LessonsPage', () => ({ LessonsPage: stub('the lessons') }));
vi.mock('./McpServersPage', () => ({ McpServersPage: stub('the connectors') }));
vi.mock('./ComputerPage', () => ({ ComputerPage: stub('the runners') }));
vi.mock('../components/ModelsCard', () => ({ ModelsCard: stub('the models') }));
vi.mock('../components/Connections', () => ({ TicketToolsCard: stub('the ticket tools'), CodeHostCard: stub('the code host') }));
vi.mock('../components/LinkRules', () => ({ LinkRules: stub('the links') }));
vi.mock('../components/AnotherDevice', () => ({ AnotherDevice: stub('another device') }));
vi.mock('../components/AllowedDomains', () => ({ AllowedDomains: stub('the domains') }));

const { SettingsPage } = await import('./SettingsPage');
afterEach(cleanup);
const menu = () => within(screen.getByRole('navigation', { name: 'Settings' }));

describe('Settings in sections (plan 74)', () => {
  it('lists every section in the menu, each with its own address', () => {
    render(<SettingsPage section={null} attention={{}} />);
    expect(menu().getAllByRole('link').map(a => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Projects', '#/settings/projects'], ['Models and sign-in', '#/settings/models'], ['Ticket tools', '#/settings/ticket-tools'], ['Code host', '#/settings/code-host'],
      ['Connectors', '#/settings/connectors'], ['Skills and lessons', '#/settings/skills'], ['Access and links', '#/settings/access'], ['This computer', '#/settings/computer'],
    ]);
  });

  it('shows one section at a time, and Projects when none is named', () => {
    render(<SettingsPage section={null} attention={{}} />);
    expect(screen.getByText('the projects')).toBeTruthy();
    expect(screen.queryByText('the models')).toBeNull();
    cleanup();
    render(<SettingsPage section="models" attention={{}} />);
    expect(screen.getByText('the models')).toBeTruthy();
    expect(screen.queryByText('the projects')).toBeNull();
    expect(menu().getByRole('link', { name: 'Models and sign-in' }).getAttribute('aria-current')).toBe('page');
    cleanup();
    render(<SettingsPage section="access" attention={{}} />);
    for (const t of ['the links', 'another device', 'the domains']) expect(screen.getByText(t)).toBeTruthy();
  });

  it('skills and lessons are two views of one section', () => {
    render(<SettingsPage section="lessons" attention={{}} />);
    expect(screen.getByText('the lessons')).toBeTruthy();
    expect(menu().getByRole('link', { name: 'Skills and lessons' }).getAttribute('aria-current')).toBe('page');
    const views = within(screen.getByRole('navigation', { name: 'Skills and lessons' }));
    expect(views.getByRole('link', { name: 'Skills' }).getAttribute('href')).toBe('#/settings/skills');
    expect(views.getByRole('link', { name: 'Lessons' }).getAttribute('aria-current')).toBe('page');
  });

  it('marks the section that needs the person, and says what it needs', () => {
    render(<SettingsPage section="projects" attention={{ models: 'Codex is old', skills: '2 lessons to read' }} />);
    expect(menu().getByRole('link', { name: 'Models and sign-in: Codex is old' })).toBeTruthy();
    expect(menu().getByRole('link', { name: 'Skills and lessons: 2 lessons to read' })).toBeTruthy();
  });
});
