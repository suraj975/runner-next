/** An error an agent cannot fix and one setting of the repo can (plan 84). */
export interface SettingFix {
  key: string;
  why: string;
  /** What the check's output holds when it is this error. */
  seen: string;
  /** The setup commands with the fix, or null when there is nothing to change. */
  change(setup: string[]): string[] | null;
}

const PNPM = /(^|&&\s*|\|\|\s*|;\s*)(pnpm\s)/g;

export const SETTING_FIXES: readonly SettingFix[] = [{
  key: 'pnpm_no_tty',
  why: 'Setup stops because pnpm wants to ask something and nobody is there to answer. An agent cannot fix this, but one setting can.',
  seen: 'ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY',
  change(setup) {
    const to = setup.map(c => /\bCI=/.test(c) ? c : c.replace(PNPM, '$1CI=true $2'));
    return to.some((c, i) => c !== setup[i]) ? to : null;
  },
}];

export const settingFixFor = (output: string): SettingFix | null => SETTING_FIXES.find(f => output.includes(f.seen)) ?? null;
