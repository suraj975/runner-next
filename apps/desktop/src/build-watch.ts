/**
 * The window keeps the page it loaded, so after Runner Next restarts with a new build it would go on running the
 * old one (plan 59). The build's name is the page's entry script, which `vite build` renames with every build.
 */
export function buildOf(pageOrScript: string | null): string | null {
  return /\/assets\/(index-[\w-]+\.js)/.exec(pageOrScript ?? '')?.[1] ?? null;
}

/** True in the page while a reload would lose something: a focused field with text in it, or a terminal with the keyboard. */
export const TYPING_CHECK = `(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return false;
  if (a.closest('.xterm')) return true;
  return a.isContentEditable ? a.textContent !== '' : (a.tagName === 'TEXTAREA' || a.tagName === 'INPUT') && a.value !== '';
})()`;

export type BuildCheck = 'same' | 'reloaded' | 'waiting' | 'unknown';

export interface BuildWatchDeps {
  /** The page the server serves now; null when it does not answer. */
  served: () => Promise<string | null>;
  /** The entry script of the page the window shows; null when it shows something else. */
  shown: () => Promise<string | null>;
  typing: () => Promise<boolean>;
  reload: () => void;
}

export async function reloadIfNewBuild(d: BuildWatchDeps): Promise<BuildCheck> {
  const [served, shown] = await Promise.all([d.served().then(buildOf, () => null), d.shown().then(buildOf, () => null)]);
  if (!served || !shown) return 'unknown';
  if (served === shown) return 'same';
  if (await d.typing().catch(() => false)) return 'waiting';
  d.reload();
  return 'reloaded';
}
