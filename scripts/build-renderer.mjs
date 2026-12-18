import { cp, mkdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const frontendRoot = path.join(appRoot, 'frontend');
const nuxtBin = path.join(frontendRoot, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs');
const nuxtOutputDir = path.join(frontendRoot, '.output', 'public');
const targetDistDir = path.join(appRoot, 'dist', 'renderer');

if (!existsSync(nuxtBin)) {
  throw new Error(`Nuxt CLI not found at ${nuxtBin}. Run pnpm install first.`);
}

process.stdout.write('[homebox] Building Nuxt SPA renderer...\n');
const result = spawnSync(
  process.execPath,
  [nuxtBin, 'generate'],
  {
    cwd: frontendRoot,
    env: {
      ...process.env,
      NODE_ENV: 'production',
    },
    stdio: 'inherit',
    windowsHide: true,
  },
);

if (result.status !== 0) {
  throw result.error || new Error(`Nuxt renderer build failed with exit code ${String(result.status)}`);
}

if (!existsSync(path.join(nuxtOutputDir, 'index.html'))) {
  throw new Error(`Expected Nuxt static output at ${path.join(nuxtOutputDir, 'index.html')}`);
}

await rm(targetDistDir, { recursive: true, force: true });
await mkdir(targetDistDir, { recursive: true });
await cp(nuxtOutputDir, targetDistDir, { recursive: true });
process.stdout.write(`[homebox] Renderer built to ${targetDistDir}\n`);
