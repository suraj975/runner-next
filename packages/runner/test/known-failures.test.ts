import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { failedTests, knownFailuresCheck } from '../src/known-failures.js';
import { tempDir } from './gitutil.js';

const trx = (results: Array<[string, string, string]>) => `<?xml version="1.0" encoding="utf-8"?>
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>
${results.map(([id, name, outcome]) => `<UnitTestResult testId="${id}" testName="${name}" outcome="${outcome}" />`).join('\n')}
</Results><TestDefinitions>
${results.map(([id, name]) => `<UnitTest name="${name}" id="${id}"><TestMethod className="App.Tests.${id.toUpperCase()}Tests" name="${name.split('(')[0]}" /></UnitTest>`).join('\n')}
</TestDefinitions></TestRun>`;

describe('failedTests', () => {
  it('names each failed test by class and test name, parameters included', () => {
    expect(failedTests(trx([['a', 'Ok', 'Passed'], ['b', 'Sig(&quot;ServiceId&quot;)', 'Failed'], ['c', 'Boom', 'Failed']])))
      .toEqual(['App.Tests.BTests.Sig("ServiceId")', 'App.Tests.CTests.Boom']);
  });
});

describe('knownFailuresCheck', () => {
  const fakeTest = (dir: string, results: Array<[string, string, string]>) => {
    writeFileSync(join(dir, 'result.trx'), trx(results));
    return `cp '${join(dir, 'result.trx')}' "$TRX"; exit 1`;
  };
  const known = (dir: string, lines: string[]) => { const f = join(dir, 'known.txt'); writeFileSync(f, `# recorded\n${lines.join('\n')}\n`); return f; };

  it('passes when every failure is on the known list, and says which known ones now pass', async () => {
    const dir = tempDir('rn-kf-');
    const r = await knownFailuresCheck({ command: fakeTest(dir, [['b', 'Sig', 'Failed'], ['c', 'Ok', 'Passed']]), knownFile: known(dir, ['App.Tests.BTests.Sig', 'App.Tests.CTests.Ok']), cwd: dir });
    expect(r.exitCode).toBe(0);
    expect(r.output).toContain('1 known failure');
    expect(r.output).toContain('now passes: App.Tests.CTests.Ok');
  });

  it('exits 127 with "could not start:" when the shell for the test command cannot start', async () => {
    const dir = tempDir('rn-kf-');
    const r = await knownFailuresCheck({ command: 'true', knownFile: known(dir, []), cwd: join(dir, 'no-such-folder') });
    expect(r.exitCode).toBe(127);
    expect(r.output).toMatch(/^could not start: .*ENOENT/m);
  });

  it('fails on a failure that is not on the list, naming it', async () => {
    const dir = tempDir('rn-kf-');
    const r = await knownFailuresCheck({ command: fakeTest(dir, [['b', 'Sig', 'Failed'], ['d', 'New', 'Failed']]), knownFile: known(dir, ['App.Tests.BTests.Sig']), cwd: dir });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('1 new failing test');
    expect(r.output).toContain('App.Tests.DTests.New');
  });

  it('fails when the tests did not run at all (no results file)', async () => {
    const dir = tempDir('rn-kf-');
    const r = await knownFailuresCheck({ command: 'echo "error CS1002: ; expected"; exit 1', knownFile: known(dir, []), cwd: dir });
    expect(r.exitCode).toBe(1);
    expect(r.output).toContain('error CS1002');
  });

  it("record writes today's failures as the list", async () => {
    const dir = tempDir('rn-kf-');
    const file = join(dir, 'new-list.txt');
    const r = await knownFailuresCheck({ command: fakeTest(dir, [['b', 'Sig', 'Failed'], ['c', 'Ok', 'Passed']]), knownFile: file, cwd: dir, record: true });
    expect(r.exitCode).toBe(0);
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8').split('\n').filter(l => l && !l.startsWith('#'))).toEqual(['App.Tests.BTests.Sig']);
  });
});
