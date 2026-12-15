export interface TabView { id: string; label: string; url: string; agent: boolean; done: boolean }
export interface TabsState { active: string | null; tabs: TabView[] }

interface Tab { id: string; title: string; url: string; agent: string | null; done: boolean }

const hostOf = (url: string) => { try { return new URL(url).host || url; } catch { return url; } };

/** The app browser's tabs: which exist, which is in front, and what each is called. The window draws what this says. */
export class Tabs {
  private tabs: Tab[] = [];
  private active: string | null = null;

  constructor(private readonly newId: () => string) {}

  /**
   * `agent`: the session the tab was opened for; it names the tab whatever page shows. Such a tab opens behind the
   * one in front, so it never takes the page from under the operator's hands.
   */
  open(a: { url: string; agent?: string }): { id: string } {
    const tab: Tab = { id: this.newId(), title: '', url: a.url, agent: a.agent ?? null, done: false };
    this.tabs.push(tab);
    if (!a.agent || this.active === null) this.active = tab.id;
    return { id: tab.id };
  }

  has(id: string): boolean { return this.tabs.some(t => t.id === id); }

  select(id: string): void { if (this.has(id)) this.active = id; }

  update(id: string, a: { title?: string; url?: string }): void {
    const tab = this.tabs.find(t => t.id === id);
    if (tab) Object.assign(tab, a);
  }

  markDone(id: string): boolean {
    const tab = this.tabs.find(t => t.id === id);
    if (tab) tab.done = true;
    return Boolean(tab);
  }

  /** The finished tabs of the session with this name: its next run opens a new one in their place. */
  finished(agent: string): string[] { return this.tabs.filter(t => t.done && t.agent === agent).map(t => t.id); }

  close(id: string): void {
    const at = this.tabs.findIndex(t => t.id === id);
    if (at < 0) return;
    this.tabs.splice(at, 1);
    if (this.active === id) this.active = (this.tabs[at] ?? this.tabs[at - 1])?.id ?? null;
  }

  state(): TabsState {
    return { active: this.active, tabs: this.tabs.map(t => ({ id: t.id, label: t.agent ?? (t.title || hostOf(t.url)), url: t.url, agent: t.agent !== null, done: t.done })) };
  }
}
