import { describe, it, expect, vi } from 'vitest';
import { buildOf, reloadIfNewBuild, TYPING_CHECK } from '../src/build-watch.js';

const page = (hash: string) => `<!doctype html><html><head><script>/* theme */</script>\n<script type="module" crossorigin src="/assets/index-${hash}.js"></script><link rel="stylesheet" href="/assets/index-C1.css"></head></html>`;

describe('the web UI\'s build (plan 59)', () => {
  it('is named by the page\'s entry script', () => {
    expect(buildOf(page('BhIKd3Vj'))).toBe('index-BhIKd3Vj.js');
    expect(buildOf('http://127.0.0.1:5173/assets/index-BBG7XW37.js')).toBe('index-BBG7XW37.js');
  });

  it('a dev page and no page have none', () => {
    expect(buildOf('<script type="module" src="/src/main.tsx"></script>')).toBeNull();
    expect(buildOf(null)).toBeNull();
  });
});

describe('reloading the window on a new build (plan 59)', () => {
  const deps = (over: Partial<Parameters<typeof reloadIfNewBuild>[0]> = {}) => {
    const reload = vi.fn();
    return { reload, d: { served: async () => page('NEW'), shown: async () => 'http://127.0.0.1:5173/assets/index-OLD.js', typing: async () => false, reload, ...over } };
  };

  it('the same build: nothing', async () => {
    const { d, reload } = deps({ shown: async () => '/assets/index-NEW.js' });
    expect(await reloadIfNewBuild(d)).toBe('same');
    expect(reload).not.toHaveBeenCalled();
  });

  it('another build: the window is reloaded', async () => {
    const { d, reload } = deps();
    expect(await reloadIfNewBuild(d)).toBe('reloaded');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('waits while the operator is typing, and reloads once they have stopped', async () => {
    let typing = true;
    const { d, reload } = deps({ typing: async () => typing });
    expect(await reloadIfNewBuild(d)).toBe('waiting');
    expect(reload).not.toHaveBeenCalled();
    typing = false;
    expect(await reloadIfNewBuild(d)).toBe('reloaded');
  });

  it('does nothing when the server does not answer, the window shows another page, or the page is a dev page', async () => {
    for (const over of [
      { served: async () => null }, { served: async () => { throw new Error('ECONNREFUSED'); } },
      { shown: async () => null }, { shown: async () => { throw new Error('window closed'); } },
      { served: async () => '<script type="module" src="/src/main.tsx"></script>' },
    ]) {
      const { d, reload } = deps(over);
      expect(await reloadIfNewBuild(d)).toBe('unknown');
      expect(reload).not.toHaveBeenCalled();
    }
  });

  it('the typing check is one expression a page can evaluate', () => {
    expect(() => new Function(`return ${TYPING_CHECK}`)).not.toThrow();
  });
});
