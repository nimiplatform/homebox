import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontendRoot = path.join(appRoot, 'frontend');
const nuxtBin = path.join(frontendRoot, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs');

if (!existsSync(nuxtBin)) {
  throw new Error(`Nuxt CLI not found at ${nuxtBin}. Run pnpm install first.`);
}

const extraArgs = process.argv.slice(2);
const child = spawn(
  process.execPath,
  [nuxtBin, 'dev', '--host', '127.0.0.1', '--port', '4429', '--no-fork', ...extraArgs],
  {
    cwd: frontendRoot,
    env: process.env,
    stdio: 'inherit',
  },
);

const forwardSignal = (signal) => {
  if (!child.killed) {
    child.kill(signal);
  }
};

process.on('SIGINT', () => forwardSignal('SIGINT'));
process.on('SIGTERM', () => forwardSignal('SIGTERM'));

child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal);
    return;
  }
  process.exit(code ?? 0);
});
