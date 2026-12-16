// On Windows only (see vitest.config.ts): load the Windows code before each test file, as the runner does when it
// starts (main.ts, loop.ts), so tests exercise the code a Windows runner runs: Git Bash, junctions, fs.cp.
import { initWindows } from './packages/runner/src/windows/load.js';

await initWindows();
