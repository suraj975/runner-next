import { homedir } from 'node:os';
import { desktopFile, readAppBrowser } from '../app-browser.js';

// Loaded in the trusted MCP child before its CLI parses arguments. The bearer must never enter
// the process command line, the agent's MCP configuration or the model's environment.
const app = readAppBrowser(desktopFile(process.env, homedir()));
const at = process.argv.indexOf('--browserUrl');
if (!app || at < 0 || process.argv[at + 1] !== 'http://127.0.0.1:' + app.cdpPort) {
  throw new Error('The Windows app browser has stopped or restarted. Open Runner Next and retry the check.');
}
process.argv.splice(at, 2, '--wsEndpoint', 'ws://127.0.0.1:' + app.cdpPort, '--wsHeaders', JSON.stringify({ Authorization: 'Bearer ' + app.token }));
