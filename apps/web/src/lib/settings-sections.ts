/** The sections of Settings (plan 74), in the order of its menu. `find` is what else a person may call one, for Find. */
export const SECTIONS = [
  { id: 'projects', label: 'Projects', find: 'repos repository environments checks branch pipeline preview browser check' },
  { id: 'models', label: 'Models and sign-in', find: 'claude codex openai deepseek kimi glm qwen openrouter ollama agent login api key' },
  { id: 'ticket-tools', label: 'Ticket tools', find: 'jira asana notion linear github issues token' },
  { id: 'code-host', label: 'Code host', find: 'github azure devops token pull request test login password' },
  { id: 'connectors', label: 'Connectors', find: 'mcp servers figma sentry tools' },
  { id: 'skills', label: 'Skills and lessons', find: 'skill template lesson guidance' },
  { id: 'access', label: 'Access and links', find: 'allowed domains sandbox network phone another device link rules' },
  { id: 'computer', label: 'This computer', find: 'runner secrets desktop app sessions plugins' },
] as const;

/** Lessons are the second view of Skills and lessons, with an address of their own. */
export type SettingsSection = (typeof SECTIONS)[number]['id'] | 'lessons';

export const settingsSection = (id: string): SettingsSection | null =>
  id === 'lessons' ? id : SECTIONS.find(s => s.id === id)?.id ?? null;

/** What each section needs from the person, in a few words; nothing for a section that needs nothing. */
export type SettingsAttention = Partial<Record<(typeof SECTIONS)[number]['id'], string>>;
