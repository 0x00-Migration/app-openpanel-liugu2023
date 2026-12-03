import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Subprocess } from 'bun';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));

export function resolveBunExecutable(): string {
  if (path.basename(process.execPath).toLowerCase().startsWith('bun')) {
    return process.execPath;
  }
  if (typeof Bun !== 'undefined' && typeof Bun.which === 'function') {
    const found = Bun.which('bun');
    if (found) return found;
  }
  return 'bun';
}

export interface RuntimePaths {
  bundleDir: string;
  runtimeDir: string;
  postgresDir: string;
  redisDir: string;
  clickhouseDir: string;
  openpanelDir: string;
  dashboardDir: string;
  prismaCliDir: string;
  op1ScriptPath: string;
  dataDir: string;
  socketsDir: string;
}

export function resolveRuntimeDir(): string {
  const candidates = [
    process.env.OPENPANEL_RUNTIME_DIR,
    path.resolve(THIS_DIR, '../runtime'),
    path.resolve(THIS_DIR, 'runtime'),
    path.resolve(process.cwd(), 'runtime'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'manifest.json')) ||
      fs.existsSync(path.join(dir, 'services', 'postgres'))
    ) {
      return dir;
    }
  }
  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0] ?? path.resolve(THIS_DIR, '../runtime');
}

function buildPaths(bundleDir: string, runtimeDir: string, dataDir: string, socketsDir: string): RuntimePaths {
  const openpanelDir = path.join(runtimeDir, 'openpanel');
  const dashboardDir = path.join(runtimeDir, 'dashboard');
  return {
    bundleDir,
    runtimeDir,
    postgresDir: path.join(runtimeDir, 'services', 'postgres'),
    redisDir: path.join(runtimeDir, 'services', 'redis'),
    clickhouseDir: path.join(runtimeDir, 'services', 'clickhouse'),
    openpanelDir,
    dashboardDir,
    prismaCliDir: path.join(runtimeDir, 'prisma-cli'),
    op1ScriptPath: path.join(dashboardDir, 'public', 'op1.js'),
    dataDir,
    socketsDir,
  };
}

export function resolveRuntimePaths(): RuntimePaths {
  const bundleDir = resolveRuntimeDir();
  const dataDir =
    process.env.ACDE_APP_DATA ||
    process.env.OPENPANEL_DATA_DIR ||
    path.join(
      process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'),
      'acde',
      'apps',
      process.env.ACDE_APP_ID || 'openpanel'
    );
  const defaultSockBase =
    os.tmpdir().length > 60 && fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
  const socketsDir =
    process.env.ACDE_APP_SOCKETS ||
    path.join(defaultSockBase, `op-s-${process.pid}`);

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(socketsDir, { recursive: true, mode: 0o700 });

  // If bundleDir holds packed .tar.gz archives, runtimeDir resolves into
  // $ACDE_APP_DATA/.runtime/<buildId> after first-boot extraction.
  const manifestPath = path.join(bundleDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
        buildId?: string;
        format?: string;
      };
      if (manifest.format === 'tar.gz' && manifest.buildId) {
        const extractedRoot = path.join(
          dataDir,
          '.runtime',
          manifest.buildId
        );
        return buildPaths(bundleDir, extractedRoot, dataDir, socketsDir);
      }
    } catch {
      // fall back to direct layout
    }
  }

  return buildPaths(bundleDir, bundleDir, dataDir, socketsDir);
}

/**
 * Extracts bundled `.tar.gz` runtime archives into `$ACDE_APP_DATA/.runtime/<buildId>`
 * on first launch (idempotent; no-op on subsequent starts or unpacked dev layouts).
 */
export async function ensureRuntimeExtracted(
  paths: RuntimePaths,
  onStatus?: (msg: string) => void
): Promise<void> {
  const manifestPath = path.join(paths.bundleDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
    buildId?: string;
    format?: string;
    archives?: Array<{ file: string; subdir: string }>;
  };
  if (manifest.format !== 'tar.gz' || !Array.isArray(manifest.archives)) {
    return;
  }

  const readyMarker = path.join(paths.runtimeDir, 'extracted.json');
  if (fs.existsSync(readyMarker)) {
    return;
  }

  onStatus?.('首次启动：正在解压随包 PostgreSQL / Redis / ClickHouse 与 OpenPanel 运行时...');
  const runtimeParent = path.dirname(paths.runtimeDir);
  fs.mkdirSync(runtimeParent, { recursive: true });

  // Extract into a temporary staging directory first, then atomically rename into place
  const tmpExtract = `${paths.runtimeDir}.tmp-${process.pid}`;
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmpExtract, 'services'), { recursive: true });

  await Promise.all(
    manifest.archives.map(async (arc) => {
      const srcArchive = path.join(paths.bundleDir, arc.file);
      if (!fs.existsSync(srcArchive)) {
        throw new Error(`Missing bundled runtime archive: ${srcArchive}`);
      }
      const destDir = arc.subdir ? path.join(tmpExtract, arc.subdir) : tmpExtract;
      fs.mkdirSync(destDir, { recursive: true });
      const proc = Bun.spawn(['tar', '-xzf', srcArchive, '-C', destDir], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const exitCode = await proc.exited;
      if (exitCode !== 0) {
        const errText = proc.stderr
          ? await new Response(proc.stderr).text()
          : '';
        throw new Error(
          `Failed to extract ${arc.file} (exit ${exitCode}): ${errText}`
        );
      }
    })
  );

  fs.writeFileSync(
    path.join(tmpExtract, 'extracted.json'),
    JSON.stringify({ buildId: manifest.buildId, extractedAt: new Date().toISOString() })
  );
  fs.rmSync(paths.runtimeDir, { recursive: true, force: true });
  fs.renameSync(tmpExtract, paths.runtimeDir);

  // Prune any older extracted runtime versions inside $ACDE_APP_DATA/.runtime
  try {
    for (const entry of fs.readdirSync(runtimeParent)) {
      if (entry !== path.basename(paths.runtimeDir)) {
        fs.rmSync(path.join(runtimeParent, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // ignore cleanup failure
  }
}

export interface PersistedSecrets {
  cookieSecret: string;
  authSecret: string;
  encryptionKey: string;
}

export function loadOrCreateSecrets(dataDir: string): PersistedSecrets {
  const secretsPath = path.join(dataDir, 'secrets.json');
  if (fs.existsSync(secretsPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(secretsPath, 'utf-8'));
      if (parsed.cookieSecret && parsed.authSecret && parsed.encryptionKey) {
        return parsed as PersistedSecrets;
      }
    } catch {
      // Fall through to regenerate
    }
  }
  const secrets: PersistedSecrets = {
    cookieSecret: crypto.randomBytes(32).toString('base64'),
    authSecret: crypto.randomBytes(32).toString('base64'),
    encryptionKey: crypto.randomBytes(32).toString('hex'),
  };
  fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), {
    mode: 0o600,
  });
  return secrets;
}

const STRIPPED_CHILD_ENV_KEYS = new Set([
  'ACDE_APP_SOCKETS',
  'ACDE_APP_CHANNEL',
  'ACDE_APP_CONTROL',
  'NODE_OPTIONS',
  'BUN_OPTIONS',
]);

/**
 * Returns a copy of `process.env` with Dopame preload / socket-hook variables removed
 * so child processes can bind private 127.0.0.1 loopback ports or run CLI tools cleanly.
 */
export function buildCleanChildEnv(
  extraStrip: readonly string[] = []
): Record<string, string> {
  const skip =
    extraStrip.length > 0
      ? new Set([...STRIPPED_CHILD_ENV_KEYS, ...extraStrip])
      : STRIPPED_CHILD_ENV_KEYS;
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !skip.has(k)) {
      env[k] = v;
    }
  }
  return env;
}

/**
 * Continuously drains both stdout and stderr of a spawned subprocess so OS pipe
 * buffers never fill up and stall the child process.
 */
export function pipeProcessLogs(
  label: string,
  proc: Subprocess,
  opts: { logStdout?: boolean } = {}
): void {
  const { logStdout = true } = opts;
  const drain = async (
    stream: ReadableStream<Uint8Array> | number | undefined,
    isErr: boolean
  ) => {
    if (!stream || typeof stream === 'number') return;
    const reader = stream.getReader();
    const dec = new TextDecoder();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!isErr && !logStdout) continue;
      const text = dec.decode(value).trim();
      if (!text) continue;
      if (isErr) {
        console.error(`[${label}] ${text}`);
      } else {
        console.log(`[${label}] ${text}`);
      }
    }
  };
  drain(proc.stdout, false).catch(() => undefined);
  drain(proc.stderr, true).catch(() => undefined);
}

/**
 * Gracefully terminates a subprocess with SIGTERM, escalating to SIGKILL after `timeoutMs`.
 */
export async function stopSubprocess(
  proc: Subprocess,
  timeoutMs = 4000
): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.kill('SIGTERM');
  } catch {
    return;
  }
  await Promise.race([proc.exited, Bun.sleep(timeoutMs)]);
  if (proc.exitCode === null) {
    try {
      proc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
}

/**
 * Allocates `count` guaranteed-distinct ephemeral loopback ports on 127.0.0.1.
 * Runs the temporary net.Server probe in a clean child process without `acde-listen.js`
 * preload so Dopame OS's in-process `listen()` hook does not rewrite port 0 to `0.sock`.
 */
export async function allocateDistinctLoopbackPorts(
  count: number
): Promise<number[]> {
  const probeCode = `
const net = require('node:net');
const count = Number(process.argv[1] || 1);
(async () => {
  const servers = [];
  const ports = [];
  try {
    for (let i = 0; i < count; i++) {
      const s = net.createServer();
      await new Promise((res, rej) => {
        s.once('error', rej);
        s.listen(0, '127.0.0.1', () => res());
      });
      ports.push(s.address().port);
      servers.push(s);
    }
    process.stdout.write(JSON.stringify(ports));
  } finally {
    await Promise.all(servers.map((s) => new Promise((res) => s.close(() => res()))));
  }
})().catch((e) => { console.error(e); process.exit(1); });
`;
  const proc = Bun.spawnSync(
    [resolveBunExecutable(), '-e', probeCode, String(count)],
    { env: buildCleanChildEnv(), stdout: 'pipe', stderr: 'pipe' }
  );
  if (proc.exitCode !== 0) {
    throw new Error(
      `Failed to allocate ${count} loopback ports: ${proc.stderr.toString()}`
    );
  }
  const ports = JSON.parse(proc.stdout.toString().trim()) as number[];
  if (!Array.isArray(ports) || ports.length !== count) {
    throw new Error(`Unexpected port allocation result: ${proc.stdout.toString()}`);
  }
  return ports;
}

export async function waitFor(
  label: string,
  check: () => Promise<boolean>,
  timeoutMs = 60_000,
  intervalMs = 300
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      if (await check()) {
        return;
      }
    } catch (err) {
      lastError = err;
    }
    await Bun.sleep(intervalMs);
  }
  throw new Error(
    `Timed out waiting for ${label} after ${timeoutMs}ms${
      lastError ? `: ${String(lastError)}` : ''
    }`
  );
}
