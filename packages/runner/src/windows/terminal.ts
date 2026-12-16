import { Worker } from 'node:worker_threads';

/** node-pty leaves its pipe reader alive after the CLI exits. Give each ConPTY a worker with the same lifetime. */
export function spawnTerminal(file: string, args: string[], options: {
  cwd: string; env: Record<string, string>; cols: number; rows: number; name?: string;
}) {
  const worker = new Worker(new URL('../../../../scripts/lib/windows/conpty.mjs', import.meta.url), {
    workerData: { file, args, options }, execArgv: [],
  });
  let exitCode = 1;
  let closing = false;
  let onData: (data: string) => void = () => {};
  worker.on('message', (message: string | { exitCode: number }) => {
    if (typeof message === 'string') return onData(message);
    exitCode = message.exitCode;
    closing = true;
    void worker.terminate();
  });
  worker.on('error', error => onData(`windows_terminal: ${error.message}\r\n`));
  return {
    cols: options.cols, rows: options.rows,
    onData(cb: typeof onData) { onData = cb; },
    onExit(cb: (event: { exitCode: number }) => void) { worker.once('exit', () => cb({ exitCode })); },
    write(data: string) { worker.postMessage({ type: 'write', data }); },
    resize(cols: number, rows: number) {
      this.cols = cols;
      this.rows = rows;
      worker.postMessage({ type: 'resize', cols, rows });
    },
    kill() {
      if (closing) return;
      closing = true;
      worker.postMessage({ type: 'kill' });
      const timeout = setTimeout(() => void worker.terminate(), 4000);
      worker.once('exit', () => clearTimeout(timeout));
    },
  };
}
