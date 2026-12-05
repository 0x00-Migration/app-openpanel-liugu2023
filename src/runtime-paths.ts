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

function unescapeMountField(raw: string): string {
  return raw.replace(/\\([0-7]{3})/g, (_, oct) =>
    String.fromCharCode(Number.parseInt(oct, 8))
  );
}

/**
 * Checks `/proc/self/mountinfo` on Linux to determine whether `targetPath` resides
 * on an in-memory `tmpfs`/`ramfs` mount. Inside Dopame OS's `bwrap` sandbox, `$HOME`
 * (and `$ACDE_APP_DATA` = `~/.local/share/acde/apps/<id>`) is backed by a `tmpfs`
 * charged against the app's cgroup `memory.high` limit and wiped on exit, whereas
 * `~/.local/share/acde/files/<id>`, `~/.local/share/acde/storage/app-<id>`, and
 * `$XDG_CACHE_HOME` are bind-mounted from persistent disk.
 */
export function isPathOnTmpfs(targetPath: string): boolean {
  if (process.platform !== 'linux' || !fs.existsSync('/proc/self/mountinfo')) {
    return false;
  }
  try {
    const resolved = path.resolve(targetPath);
    const lines = fs.readFileSync('/proc/self/mountinfo', 'utf-8').split('\n');
    let bestMount = '';
    let bestFsType = '';
    for (const line of lines) {
      if (!line) continue;
      const sepIdx = line.indexOf(' - ');
      if (sepIdx < 0) continue;
      const left = line.slice(0, sepIdx).split(' ');
      const right = line.slice(sepIdx + 3).split(' ');
      const mountPoint = unescapeMountField(left[4] || '');
      const fsType = right[0] || '';
      if (!mountPoint) continue;
      const matches =
        mountPoint === '/' ||
        resolved === mountPoint ||
        resolved.startsWith(`${mountPoint}/`);
      if (matches && mountPoint.length >= bestMount.length) {
        bestMount = mountPoint;
        bestFsType = fsType;
      }
    }
    return bestFsType === 'tmpfs' || bestFsType === 'ramfs';
  } catch {
    return false;
  }
}

function resolvePersistentDataDir(appId: string): string {
  // Explicit test/user override always wins
  if (process.env.OPENPANEL_DATA_DIR) {
    return process.env.OPENPANEL_DATA_DIR;
  }

  const acdeAppData = process.env.ACDE_APP_DATA;
  if (acdeAppData && !isPathOnTmpfs(acdeAppData)) {
    return acdeAppData;
  }

  const xdgDataBase =
    process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');

  const candidates = [
    path.join(xdgDataBase, 'acde', 'files', appId),
    path.join(xdgDataBase, 'acde', 'storage', `app-${appId}`),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(dir) && !isPathOnTmpfs(dir)) {
      return path.join(dir, '.openpanel-data');
    }
  }

  if (process.env.XDG_CACHE_HOME && fs.existsSync(process.env.XDG_CACHE_HOME) && !isPathOnTmpfs(process.env.XDG_CACHE_HOME)) {
    return path.join(process.env.XDG_CACHE_HOME, 'openpanel-data');
  }

  return acdeAppData || path.join(xdgDataBase, 'acde', 'apps', appId);
}

function resolveExtractedRuntimeBase(dataDir: string): string {
  if (process.env.OPENPANEL_DATA_DIR) {
    return path.join(dataDir, '.runtime');
  }
  const cacheHome = process.env.XDG_CACHE_HOME;
  if (cacheHome && fs.existsSync(cacheHome) && !isPathOnTmpfs(cacheHome)) {
    return path.join(cacheHome, 'runtime');
  }
  return path.join(dataDir, '.runtime');
}

export function resolveRuntimePaths(): RuntimePaths {
  const bundleDir = resolveRuntimeDir();
  const appId = process.env.ACDE_APP_ID || 'openpanel';
  const dataDir = resolvePersistentDataDir(appId);
  const defaultSockBase =
    os.tmpdir().length > 60 && fs.existsSync('/tmp') ? '/tmp' : os.tmpdir();
  const socketsDir =
    process.env.ACDE_APP_SOCKETS ||
    path.join(defaultSockBase, `op-s-${process.pid}`);

  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(socketsDir, { recursive: true, mode: 0o700 });

  // If bundleDir holds packed .tar.gz archives, runtimeDir resolves into
  // persistent disk ($XDG_CACHE_HOME/runtime/<buildId> or $dataDir/.runtime/<buildId>).
  const manifestPath = path.join(bundleDir, 'manifest.json');
  if (fs.existsSync(manifestPath)) {
    try {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
        buildId?: string;
        format?: string;
      };
      if (manifest.format === 'tar.gz' && manifest.buildId) {
        const extractedRoot = path.join(
          resolveExtractedRuntimeBase(dataDir),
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
 * Extracts bundled `.tar.gz` runtime archives onto persistent disk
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
    // Hot-refresh redis archive if upgraded to the pure-glibc build with OpenSSL fallback libs
    const redisSrc = path.join(paths.bundleDir, 'redis.tar.gz');
    if (
      !fs.existsSync(path.join(paths.redisDir, 'lib', 'libssl.so.3')) &&
      fs.existsSync(redisSrc)
    ) {
      const proc = Bun.spawn(
        ['tar', '-xzf', redisSrc, '-C', path.join(paths.runtimeDir, 'services')],
        { stdout: 'pipe', stderr: 'pipe' }
      );
      await Promise.all([
        proc.exited,
        proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(''),
        proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(''),
      ]);
    }
    return;
  }

  const runtimeParent = path.dirname(paths.runtimeDir);
  fs.mkdirSync(runtimeParent, { recursive: true });

  // Clean up any leftover failed `.tmp-*` staging directories first to reclaim disk space
  try {
    for (const entry of fs.readdirSync(runtimeParent)) {
      if (entry.includes('.tmp-')) {
        fs.rmSync(path.join(runtimeParent, entry), { recursive: true, force: true });
      }
    }
  } catch {
    // ignore
  }

  // Extract into a temporary staging directory first, then atomically rename into place
  const tmpExtract = `${paths.runtimeDir}.tmp-${process.pid}`;
  fs.rmSync(tmpExtract, { recursive: true, force: true });
  fs.mkdirSync(path.join(tmpExtract, 'services'), { recursive: true });

  const total = manifest.archives.length;
  for (let i = 0; i < total; i++) {
    const arc = manifest.archives[i]!;
    onStatus?.(
      `首次启动：正在解压随包运行时 (${i + 1}/${total}: ${arc.file})...`
    );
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
    // Drain stdout and stderr concurrently with process exit to prevent OS pipe deadlocks
    const [exitCode, , errText] = await Promise.all([
      proc.exited,
      proc.stdout ? new Response(proc.stdout).text() : Promise.resolve(''),
      proc.stderr ? new Response(proc.stderr).text() : Promise.resolve(''),
    ]);
    if (exitCode !== 0) {
      throw new Error(
        `Failed to extract ${arc.file} (exit ${exitCode}): ${errText.slice(0, 600)}`
      );
    }
  }

  fs.writeFileSync(
    path.join(tmpExtract, 'extracted.json'),
    JSON.stringify({ buildId: manifest.buildId, extractedAt: new Date().toISOString() })
  );
  fs.rmSync(paths.runtimeDir, { recursive: true, force: true });
  fs.renameSync(tmpExtract, paths.runtimeDir);

  // Prune any older extracted runtime versions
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
  'HTTP_PROXY',
  'http_proxy',
  'HTTPS_PROXY',
  'https_proxy',
  'ALL_PROXY',
  'all_proxy',
  'NODE_USE_ENV_PROXY',
]);

/**
 * Resolves explicit paths to the bundled Linux Prisma engines so Prisma never
 * mis-detects `/nix/store` / custom OS IDs or attempts online engine downloads.
 */
export function resolvePrismaEngineEnv(paths: RuntimePaths): Record<string, string> {
  const env: Record<string, string> = {};
  const generatedDir = path.join(
    paths.openpanelDir,
    'packages',
    'db',
    'src',
    'generated',
    'prisma'
  );
  const cliEnginesDir = path.join(
    paths.prismaCliDir,
    'node_modules',
    '@prisma',
    'engines'
  );

  try {
    if (fs.existsSync(generatedDir)) {
      const qe = fs
        .readdirSync(generatedDir)
        .find((f) => f.startsWith('libquery_engine-') && f.endsWith('.so.node'));
      if (qe) {
        env.PRISMA_QUERY_ENGINE_LIBRARY = path.join(generatedDir, qe);
      }
    }
    if (fs.existsSync(cliEnginesDir)) {
      if (!env.PRISMA_QUERY_ENGINE_LIBRARY) {
        const qe = fs
          .readdirSync(cliEnginesDir)
          .find((f) => f.startsWith('libquery_engine-') && f.endsWith('.so.node'));
        if (qe) {
          env.PRISMA_QUERY_ENGINE_LIBRARY = path.join(cliEnginesDir, qe);
        }
      }
      const se = fs
        .readdirSync(cliEnginesDir)
        .find((f) => f.startsWith('schema-engine-'));
      if (se) {
        env.PRISMA_SCHEMA_ENGINE_BINARY = path.join(cliEnginesDir, se);
      }
    }
  } catch {
    // ignore
  }
  return env;
}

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
): () => string {
  const { logStdout = true } = opts;
  const recent: string[] = [];
  const pushRecent = (line: string) => {
    recent.push(line);
    if (recent.length > 12) recent.shift();
  };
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
      const text = dec.decode(value).trim();
      if (!text) continue;
      if (isErr || logStdout) {
        pushRecent(text.slice(-500));
      }
      if (!isErr && !logStdout) continue;
      if (isErr) {
        console.error(`[${label}] ${text}`);
      } else {
        console.log(`[${label}] ${text}`);
      }
    }
  };
  drain(proc.stdout, false).catch(() => undefined);
  drain(proc.stderr, true).catch(() => undefined);
  return () => recent.join('\n').slice(-1200);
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

export class FatalStartupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'FatalStartupError';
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
      if (err instanceof FatalStartupError) {
        throw err;
      }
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
