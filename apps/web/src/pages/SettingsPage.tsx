import type { ReactNode } from 'react';
import { AllowedDomains } from '../components/AllowedDomains';
import { AnotherDevice } from '../components/AnotherDevice';
import { CodeHostCard, TicketToolsCard } from '../components/Connections';
import { LinkRules } from '../components/LinkRules';
import { ModelsCard } from '../components/ModelsCard';
import { Card, PageHeader } from '../components/ui';
import { SECTIONS, type SettingsAttention, type SettingsSection } from '../lib/settings-sections';
import { ComputerPage } from './ComputerPage';
import { LessonsPage } from './LessonsPage';
import { McpServersPage } from './McpServersPage';
import { ReposPage } from './ReposPage';
import { SkillsPage } from './SkillsPage';

const content: Record<SettingsSection, () => ReactNode> = {
  projects: () => <ReposPage />,
  models: () => <ModelsCard />,
  'ticket-tools': () => <TicketToolsCard />,
  'code-host': () => <CodeHostCard />,
  connectors: () => <McpServersPage />,
  skills: () => <><SkillsOrLessons at="skills" /><SkillsPage /></>,
  lessons: () => <><SkillsOrLessons at="lessons" /><LessonsPage /></>,
  access: () => (
    <div className="space-y-4">
      <PageHeader title="Access and links" subtitle="What agents may reach, what opens a link, and other devices that sign in as you." />
      <AllowedDomains />
      <LinkRules />
      <Card title="Sign in another device" description="A link that signs a phone or another browser in as you, without a token.">
        <AnotherDevice origin={window.location.origin} />
      </Card>
    </div>
  ),
  computer: () => <ComputerPage />,
};

/** Everything that is set once, one section at a time (plan 74). On a phone the menu is a page of its own. */
export function SettingsPage({ section, attention }: { section: SettingsSection | null; attention: SettingsAttention }) {
  const shown = section ?? 'projects';
  const inMenu = shown === 'lessons' ? 'skills' : shown;
  return (
    <div className="gap-8 md:grid md:grid-cols-[200px_minmax(0,1fr)]">
      <div className={section ? 'hidden md:block' : ''}>
        <p className="mb-3 text-xl font-semibold tracking-tight text-ink-900 md:px-2.5 md:text-[13px] md:font-medium md:tracking-normal md:text-ink-500">Settings</p>
        <nav aria-label="Settings" className="overflow-hidden rounded-xl border border-ink-200 max-md:divide-y max-md:divide-ink-200 max-md:bg-white md:sticky md:top-20 md:space-y-0.5 md:rounded-none md:border-0">
          {SECTIONS.map(s => {
            const needs = attention[s.id];
            const here = inMenu === s.id;
            return (
              <a key={s.id} href={`#/settings/${s.id}`} aria-current={here ? 'page' : undefined} aria-label={needs ? `${s.label}: ${needs}` : undefined} title={needs}
                className={`flex min-h-12 items-center gap-2 px-4 text-[15px] text-ink-900 md:min-h-8 md:rounded-md md:px-2.5 md:text-[13px] md:font-medium ${here ? 'md:bg-ink-100 md:text-ink-900' : 'md:text-ink-600 md:hover:text-ink-900'}`}>
                {s.label}{needs && <span aria-hidden className="size-2 rounded-full bg-amber-500" />}
              </a>
            );
          })}
        </nav>
      </div>
      <div className={`min-w-0 ${section ? '' : 'hidden md:block'}`}>
        {section && <a href="#/settings" className="mb-4 inline-block text-[13px] font-medium text-brand-text hover:underline md:hidden">‹ Settings</a>}
        {content[shown]()}
      </div>
    </div>
  );
}

function SkillsOrLessons({ at }: { at: 'skills' | 'lessons' }) {
  return (
    <nav aria-label="Skills and lessons" className="mb-5 inline-flex gap-1 rounded-lg bg-ink-100 p-1 text-[13px]">
      {([['skills', 'Skills'], ['lessons', 'Lessons']] as const).map(([id, label]) => (
        <a key={id} href={`#/settings/${id}`} aria-current={at === id ? 'page' : undefined}
          className={`rounded-md px-3 py-1 font-medium ${at === id ? 'bg-white text-ink-900 shadow-sm' : 'text-ink-500 hover:text-ink-900'}`}>{label}</a>
      ))}
    </nav>
  );
}
