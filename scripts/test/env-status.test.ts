import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { envStatus, notSet } from '../lib/env-status.mjs';

const example = '# Pull requests\nGITHUB_TOKEN=\nAZURE_DEVOPS_EXT_PAT=\n# ANTHROPIC_API_KEY=\n';

describe('npm run env:check', () => {
  it('says for each name whether it is set, and never gives a value', () => {
    const rows = envStatus(example, 'AZURE_DEVOPS_EXT_PAT=s3cr3t-value-1234\nGITHUB_TOKEN=\nFIGMA_TOKEN="other secret"\n');
    expect(rows).toEqual([
      { name: 'AZURE_DEVOPS_EXT_PAT', state: 'set' },
      { name: 'FIGMA_TOKEN', state: 'set' },
      { name: 'GITHUB_TOKEN', state: 'empty' },
    ]);
    expect(JSON.stringify(rows)).not.toMatch(/s3cr3t|other secret/);
  });

  it('tells a missing file, a missing name and a value left as the placeholder apart', () => {
    expect(envStatus(example, null)).toEqual([{ name: 'AZURE_DEVOPS_EXT_PAT', state: 'not set' }, { name: 'GITHUB_TOKEN', state: 'not set' }]);
    expect(envStatus(example, 'AZURE_DEVOPS_EXT_PAT=<token>\n')).toEqual([
      { name: 'AZURE_DEVOPS_EXT_PAT', state: 'placeholder' }, { name: 'GITHUB_TOKEN', state: 'not set' },
    ]);
  });

  it('names the asked-for secrets that are not set in any file', () => {
    const files = [envStatus(example, 'AZURE_DEVOPS_EXT_PAT=abc\n'), envStatus('JIRA_API_TOKEN=\n', null)];
    expect(notSet(files, ['AZURE_DEVOPS_EXT_PAT'])).toEqual([]);
    expect(notSet(files, ['AZURE_DEVOPS_EXT_PAT', 'GITHUB_TOKEN', 'JIRA_API_TOKEN', 'NOT_A_NAME'])).toEqual(['GITHUB_TOKEN', 'JIRA_API_TOKEN', 'NOT_A_NAME']);
  });

  it('is offered as a root script', () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
    expect(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).scripts['env:check']).toBe('node scripts/env-check.mjs');
  });
});
