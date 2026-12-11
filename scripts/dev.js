#!/usr/bin/env node
/**
 * CIVIC-KALKI — run backend and frontend together (`npm run dev`).
 * Ctrl+C stops both. If either one exits, the other is stopped too.
 *
 * The frontend is started only once the backend answers /health. Vite is
 * ready in well under a second, but the backend can take several seconds to
 * load (slow disks, antivirus scanning node_modules). Before this wait, a
 * login sent in that gap went to a backend that was not listening yet, and
 * the first attempt failed with "Invalid server response".
 */

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
// Same port the Vite proxy targets (frontend/vite.config.js).
const BACKEND_PORT = 3000;
const POLL_MS = 300;
const SLOW_NOTICE_MS = 30000;

const children = [];
let stopping = false;

function start(name) {
  const cwd = path.join(ROOT, name);
  const child = spawn(NPM, ['run', 'dev'], { cwd, stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
  const prefix = (stream, out) => {
    let rest = '';
    stream.on('data', (chunk) => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop();
      for (const line of lines) out.write(`[${name}] ${line}\n`);
    });
  };
  prefix(child.stdout, process.stdout);
  prefix(child.stderr, process.stderr);
  child.on('exit', (code) => {
    if (stopping) return;
    console.error(`[${name}] exited with code ${code}; stopping.`);
    stop(code || 1);
  });
  children.push(child);
  return child;
}

function stop(code) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
}

// Resolves once the backend answers any HTTP response on /health.
function waitForBackend() {
  const startedAt = Date.now();
  let noticed = false;
  return new Promise((resolve) => {
    const attempt = () => {
      if (stopping) return;
      const req = http.get({ host: 'localhost', port: BACKEND_PORT, path: '/health', timeout: 2000 }, (res) => {
        res.resume();
        resolve();
      });
      req.on('timeout', () => req.destroy());
      req.on('error', () => {
        if (!noticed && Date.now() - startedAt > SLOW_NOTICE_MS) {
          noticed = true;
          console.log('Still waiting for the backend. Check the [backend] lines above for errors.');
        }
        setTimeout(attempt, POLL_MS);
      });
    };
    attempt();
  });
}

process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));

console.log('Starting the backend; the frontend starts once it answers...\n');
start('backend');
waitForBackend().then(() => {
  if (stopping) return;
  start('frontend');
  console.log(`\nBackend:  http://localhost:${BACKEND_PORT}  (ready)`);
  console.log('Frontend: http://localhost:5173  (open this one)\n');
});
