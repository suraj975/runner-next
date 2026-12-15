import { parentPort, workerData } from 'node:worker_threads';
import { spawn } from 'node-pty';

const { file, args, options } = workerData;
const terminal = spawn(file, args, { ...options, useConptyDll: true });
terminal.onData(data => parentPort.postMessage(data));
terminal.onExit(({ exitCode }) => parentPort.postMessage({ exitCode }));
parentPort.on('message', message => {
  if (message.type === 'write') terminal.write(message.data);
  if (message.type === 'resize') terminal.resize(message.cols, message.rows);
  if (message.type === 'kill') terminal.kill();
});
