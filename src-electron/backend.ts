import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const NIMI_READY_PREFIX = '__NIMI_HOMEBOX_READY__=';

const BACKEND_PROXY_PREFIXES = [
  '/api/',
] as const;

const FORWARDED_REQUEST_HEADERS = [
  'content-type',
  'accept',
  'accept-language',
  'authorization',
  'x-tenant',
  'range',
  'if-none-match',
  'if-modified-since',
] as const;

export function shouldProxyToBackend(pathname: string): boolean {
  if (pathname === '/api') {
    return true;
  }
  return BACKEND_PROXY_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isSandboxProtectedBackendPath(pathname: string): boolean {
  return pathname === '/api' || pathname.startsWith('/api/');
}

export function parseReadyPortLine(line: string): number | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(NIMI_READY_PREFIX)) {
    return null;
  }
  try {
    const payload = JSON.parse(trimmed.slice(NIMI_READY_PREFIX.length)) as { ready?: unknown };
    if (typeof payload.ready === 'number' && Number.isInteger(payload.ready) && payload.ready > 0 && payload.ready <= 65535) {
      return payload.ready;
    }
  } catch {
    return null;
  }
  return null;
}

export interface HomeboxBackendEnvOptions {
  readonly dataDir: string;
  readonly apiKeyPepper: string;
  readonly hostKey: string;
  readonly baseEnv?: NodeJS.ProcessEnv;
}

function normalizeSqlPath(targetPath: string): string {
  return targetPath.replace(/\\/gu, '/');
}

export function buildHomeboxBackendEnv(options: HomeboxBackendEnvOptions): Record<string, string | undefined> {
  const baseEnv = options.baseEnv ?? process.env;
  const dbPath = normalizeSqlPath(path.join(options.dataDir, 'homebox.db'));

  return {
    HOME: baseEnv.HOME,
    USERPROFILE: baseEnv.USERPROFILE,
    SYSTEMROOT: baseEnv.SYSTEMROOT,
    TEMP: baseEnv.TEMP,
    TMPDIR: baseEnv.TMPDIR,
    PATH: baseEnv.PATH,
    TZ: baseEnv.TZ,
    HBOX_MODE: 'production',
    HBOX_WEB_HOST: '127.0.0.1',
    HBOX_WEB_PORT: '0',
    HBOX_WEB_APP_BASE: '/',
    HBOX_LOG_LEVEL: 'info',
    HBOX_LOG_FORMAT: 'text',
    HBOX_DATABASE_DRIVER: 'sqlite3',
    HBOX_DATABASE_SQLITE_PATH: `${dbPath}?_pragma=busy_timeout=5000&_pragma=journal_mode=WAL&_fk=1&_time_format=sqlite`,
    HBOX_STORAGE_CONN_STRING: 'file:///./',
    HBOX_STORAGE_PREFIX_PATH: 'storage',
    HBOX_OPTIONS_ALLOW_REGISTRATION: 'false',
    HBOX_OPTIONS_ALLOW_LOCAL_LOGIN: 'true',
    HBOX_OPTIONS_ALLOW_ANALYTICS: 'false',
    HBOX_OPTIONS_GITHUB_RELEASE_CHECK: 'false',
    HBOX_OPTIONS_AUTO_INCREMENT_ASSET_ID: 'true',
    HBOX_OIDC_ENABLED: 'false',
    HBOX_OIDC_AUTO_REDIRECT: 'false',
    HBOX_OTEL_ENABLED: 'false',
    HBOX_DEBUG_ENABLED: 'false',
    HBOX_AUTH_RATE_LIMIT_ENABLED: 'false',
    HBOX_AUTH_API_KEY_PEPPER: options.apiKeyPepper,
    HOMEBOX_NIMI_HOST_KEY: options.hostKey,
    HOMEBOX_NIMI_READY_STDOUT: '1',
  };
}

const pepperWriteQueues = new Map<string, Promise<unknown>>();

function canonicalDataDirKey(dataDir: string): string {
  const resolved = path.resolve(dataDir);
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function enqueuePerPath<T>(canonicalKey: string, task: () => Promise<T>): Promise<T> {
  const previous = pepperWriteQueues.get(canonicalKey) ?? Promise.resolve();
  const next = previous.then(task, task);
  const tracked = next.finally(() => {
    if (pepperWriteQueues.get(canonicalKey) === tracked) {
      pepperWriteQueues.delete(canonicalKey);
    }
  });
  pepperWriteQueues.set(canonicalKey, tracked);
  return next;
}

async function ensurePersistentApiKeyPepper(dataDir: string): Promise<string> {
  const canonicalKey = canonicalDataDirKey(dataDir);
  const pepperPath = path.join(path.resolve(dataDir), 'api-key.pepper');

  return enqueuePerPath(canonicalKey, async () => {
    try {
      const existing = (await readFile(pepperPath, 'utf8')).trim();
      if (/^[0-9a-f]{64,}$/iu.test(existing)) {
        return existing;
      }
    } catch {
      // Generate a new per-profile API key pepper below.
    }
    const generated = randomBytes(48).toString('hex');
    const tempPath = `${pepperPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(tempPath, `${generated}\n`, { encoding: 'utf8', mode: 0o600 });
      await rename(tempPath, pepperPath);
      return generated;
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => undefined);
      throw error;
    }
  });
}

export class HomeboxBackend {
  private child?: ChildProcessWithoutNullStreams;
  private readonly lifetime = new AbortController();
  private readonly hostKey = randomBytes(32).toString('hex');
  private readonly ready: Promise<number>;

  constructor(
    private readonly appRoot: string,
    private readonly userDataDir: string,
    private readonly packaged: boolean,
  ) {
    this.ready = this.start();
    this.ready.catch(() => this.stop());
  }

  private resolveBinaryPath(): string {
    const exeName = process.platform === 'win32' ? 'homebox.exe' : 'homebox';
    if (this.packaged) {
      return path.join(process.resourcesPath, 'homebox-backend', exeName);
    }
    return path.join(this.appRoot, '.nimi', 'local', 'backend', exeName);
  }

  private async start(): Promise<number> {
    const dataDir = path.join(this.userDataDir, 'homebox-data');
    const storageDir = path.join(dataDir, 'storage');

    await mkdir(storageDir, { recursive: true, mode: 0o700 });
    this.lifetime.signal.throwIfAborted();

    const apiKeyPepper = await ensurePersistentApiKeyPepper(dataDir);
    this.lifetime.signal.throwIfAborted();

    const binaryPath = this.resolveBinaryPath();
    if (!existsSync(binaryPath)) {
      throw new Error(`Homebox Go companion binary not found at ${binaryPath}. Run pnpm run build:backend first.`);
    }

    const env = buildHomeboxBackendEnv({
      dataDir,
      apiKeyPepper,
      hostKey: this.hostKey,
    });

    const child = spawn(
      binaryPath,
      [],
      {
        cwd: dataDir,
        stdio: 'pipe',
        windowsHide: true,
        env,
      },
    );
    this.child = child;
    child.stderr.pipe(process.stderr, { end: false });

    return new Promise<number>((resolve, reject) => {
      let settled = false;
      const cleanup = () => {
        clearTimeout(timeout);
        this.lifetime.signal.removeEventListener('abort', onAbort);
      };
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(error);
        this.stop();
      };
      const onAbort = () => {
        fail(new Error('Homebox companion backend stopped before becoming ready.'));
      };

      const timeout = setTimeout(() => {
        fail(new Error('Homebox companion backend startup timed out after 30s.'));
      }, 30_000);

      this.lifetime.signal.addEventListener('abort', onAbort, { once: true });
      if (this.lifetime.signal.aborted) {
        onAbort();
        return;
      }

      child.once('error', fail);
      child.once('exit', (code, signal) => {
        if (this.child === child) {
          this.child = undefined;
        }
        fail(new Error(`Homebox companion backend exited unexpectedly (${signal || `code ${String(code)}`}).`));
      });

      let buffered = '';
      child.stdout.on('data', (chunk: Buffer) => {
        if (settled) return;
        buffered += chunk.toString('utf8');
        let newlineIdx: number;
        while ((newlineIdx = buffered.indexOf('\n')) !== -1) {
          const line = buffered.slice(0, newlineIdx);
          buffered = buffered.slice(newlineIdx + 1);
          const port = parseReadyPortLine(line);
          if (port !== null) {
            settled = true;
            cleanup();
            resolve(port);
            return;
          }
        }
      });
    });
  }

  async waitForPort(): Promise<number> {
    return this.ready;
  }

  async proxyRequest(pathname: string, search: string, request: Request): Promise<Response> {
    const port = await this.ready;
    const signal = AbortSignal.any([request.signal, this.lifetime.signal]);
    signal.throwIfAborted();

    const targetUrl = new URL(`http://127.0.0.1:${port}`);
    targetUrl.pathname = pathname;
    targetUrl.search = search;

    const headers = new Headers();
    for (const name of FORWARDED_REQUEST_HEADERS) {
      const value = request.headers.get(name);
      if (value) {
        headers.set(name, value);
      }
    }
    headers.set('x-nimi-host-key', this.hostKey);

    const hasBody = request.method !== 'GET' && request.method !== 'HEAD';
    const upstream = await fetch(targetUrl, {
      method: request.method,
      headers,
      ...(hasBody ? { body: request.body, duplex: 'half' } : {}),
      signal,
      redirect: 'manual',
    } as RequestInit);

    const responseHeaders = new Headers(upstream.headers);
    responseHeaders.delete('set-cookie');
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
    responseHeaders.delete('transfer-encoding');
    responseHeaders.set('x-content-type-options', 'nosniff');
    if (isSandboxProtectedBackendPath(pathname)) {
      responseHeaders.set('content-security-policy', "sandbox; default-src 'none'");
    }

    return new Response(upstream.body, {
      status: upstream.status,
      headers: responseHeaders,
    });
  }

  stop(): void {
    if (this.lifetime.signal.aborted) {
      return;
    }
    this.lifetime.abort();
    if (this.child && !this.child.killed) {
      this.child.kill();
    }
  }
}
