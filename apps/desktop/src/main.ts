import { app } from 'electron';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { run as runAppBrowser } from './app-browser.js';
import { homeFor } from './home.js';
import { run as runShell } from './shell.js';

// One app, two processes (plan 53): the shell shows the board; the app browser holds the pages agents drive. Only the
// app browser has a DevTools port, so that port never reaches the board's window and the operator's sign-in in it.
const home = homeFor(process.env, homedir());
const asAppBrowser = process.argv.includes('--app-browser');
app.setPath('userData', join(home, 'desktop', asAppBrowser ? 'app-browser' : 'shell'));
if (asAppBrowser) runAppBrowser(home);
else runShell(home);
