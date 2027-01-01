import { describe, it, expect } from 'vitest';
import { settingFixFor } from '../src/setting-fixes.js';

const NO_TTY = ' ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY  Aborted removal of modules directory due to no TTY\n';

describe('an error one setting fixes (plan 84)', () => {
  it('knows pnpm stopping to ask with nobody there, and puts CI=true in front of its commands', () => {
    const fix = settingFixFor(NO_TTY)!;
    expect(fix.key).toBe('pnpm_no_tty');
    expect(fix.change(['pnpm install --frozen-lockfile', 'dotnet restore'])).toEqual(['CI=true pnpm install --frozen-lockfile', 'dotnet restore']);
    expect(fix.change(['corepack enable && pnpm install'])).toEqual(['corepack enable && CI=true pnpm install']);
  });

  it('has nothing to change where the setting is there already, or pnpm is not used', () => {
    const fix = settingFixFor(NO_TTY)!;
    expect(fix.change(['CI=true pnpm install'])).toBeNull();
    expect(fix.change(['export CI=true && pnpm install'])).toBeNull();
    expect(fix.change(['npm ci'])).toBeNull();
    expect(fix.change([])).toBeNull();
  });

  it('another error has no such fix', () => {
    expect(settingFixFor('ESLint failed on the changed files (exit 1).')).toBeNull();
  });
});
