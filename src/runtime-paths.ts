import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0] ?? path.resolve(THIS_DIR, '../runtime');
}

export function resolveRuntimePaths(): RuntimePaths {
  const runtimeDir = resolveRuntimeDir();
  const dataDir =
    process.env.ACDE_APP_DATA ||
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

  const openpanelDir = path.join(runtimeDir, 'openpanel');
  const dashboardDir = path.join(runtimeDir, 'dashboard');
  return {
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

export function allocateLoopbackPort(): Promise<number> {
  return allocateDistinctLoopbackPorts(1).then((ports) => ports[0]!);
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
  const cleanEnv: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (
      v !== undefined &&
      k !== 'ACDE_APP_SOCKETS' &&
      k !== 'ACDE_APP_CHANNEL' &&
      k !== 'NODE_OPTIONS' &&
      k !== 'BUN_OPTIONS'
    ) {
      cleanEnv[k] = v;
    }
  }
  const proc = Bun.spawnSync(
    [resolveBunExecutable(), '-e', probeCode, String(count)],
    { env: cleanEnv, stdout: 'pipe', stderr: 'pipe' }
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
