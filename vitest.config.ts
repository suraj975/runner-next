import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const src = (p: string) => fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: {
    alias: {
      '@runner-next/core': src('core'),
      '@runner-next/control-plane': src('control-plane'),
      '@runner-next/providers/secret-store': fileURLToPath(new URL('./packages/providers/src/secret-store.ts', import.meta.url)),
      '@runner-next/providers': src('providers'),
      '@runner-next/runner': src('runner'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/src/**/*.test.tsx', 'apps/desktop/test/**/*.test.ts', 'scripts/test/**/*.test.ts'],
    testTimeout: 20000,
    // macOS and Linux load no Windows code; on Windows the tests run with it loaded, as the runner does.
    setupFiles: process.platform === 'win32' ? ['./vitest.windows.setup.ts'] : [],
  },
});
