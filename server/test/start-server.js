import './temp-data.js';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// Runs the real server on a free port. cwd is the temp folder so the real .env is never loaded,
// and PATH is empty so it does not find the AI tools on this computer.
export async function startServer({ nodeArgs = [], env = {}, args = [] } = {}) {
  const port = await new Promise((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port: free } = probe.address();
      probe.close(() => resolve(free));
    });
  });
  const server = spawn(
    process.execPath,
    [...nodeArgs, fileURLToPath(new URL('../index.js', import.meta.url)), ...args],
    { cwd: os.tmpdir(), env: { ...process.env, PATH: '', ...env, PORT: port } },
  );
  await new Promise((resolve, reject) => {
    server.stdout.on('data', (out) => { if (String(out).includes('running')) resolve(); });
    server.on('exit', () => reject(new Error('server did not start')));
  });
  return { port, stop: () => server.kill() };
}
