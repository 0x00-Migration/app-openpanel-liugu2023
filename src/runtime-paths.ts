import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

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
    path.resolve(import.meta.dir, '../runtime'),
    path.resolve(import.meta.dir, 'runtime'),
    path.resolve(process.cwd(), 'runtime'),
  ].filter((p): p is string => Boolean(p));

  for (const dir of candidates) {
    if (fs.existsSync(dir)) {
      return dir;
    }
  }
  return candidates[0] ?? path.resolve(import.meta.dir, '../runtime');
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
  const socketsDir =
    process.env.ACDE_APP_SOCKETS ||
    path.join(os.tmpdir(), `op-sock-${process.pid}`);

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
 * Allocates `count` guaranteed-distinct ephemeral loopback ports on 127.0.0.1
 * by holding every temporary listener open until all ports are assigned.
 */
export async function allocateDistinctLoopbackPorts(
  count: number
): Promise<number[]> {
  const servers: net.Server[] = [];
  const ports: number[] = [];
  try {
    for (let i = 0; i < count; i++) {
      const server = net.createServer();
      server.unref();
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        throw new Error('Failed to allocate loopback port');
      }
      servers.push(server);
      ports.push(addr.port);
    }
    return ports;
  } finally {
    await Promise.all(
      servers.map(
        (s) => new Promise<void>((resolve) => s.close(() => resolve()))
      )
    );
  }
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
