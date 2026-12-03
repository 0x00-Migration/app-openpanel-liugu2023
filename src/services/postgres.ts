import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Subprocess } from 'bun';
import { resolveBunExecutable, type RuntimePaths, waitFor } from '../runtime-paths';

function canConnectUnixSocket(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = net.createConnection({ path: socketPath });
    const done = (ok: boolean) => {
      sock.destroy();
      resolve(ok);
    };
    sock.setTimeout(1000);
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    sock.once('timeout', () => done(false));
  });
}

export interface PostgresHandle {
  databaseUrl: string;
  socketDir: string;
  pid: number;
  stop: () => Promise<void>;
}

function pgEnv(paths: RuntimePaths): Record<string, string> {
  const libDir = path.join(paths.postgresDir, 'lib');
  const existingLd = process.env.LD_LIBRARY_PATH;
  return {
    ...process.env,
    LC_ALL: 'C',
    LANG: 'C',
    LD_LIBRARY_PATH: existingLd ? `${libDir}:${existingLd}` : libDir,
  } as Record<string, string>;
}

function cleanStalePostmasterPid(pgDataDir: string): void {
  const pidFile = path.join(pgDataDir, 'postmaster.pid');
  if (!fs.existsSync(pidFile)) {
    return;
  }
  try {
    const firstLine = fs.readFileSync(pidFile, 'utf-8').split('\n')[0]?.trim();
    const pid = Number(firstLine);
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid, 0);
        return; // process still alive
      } catch {
        fs.unlinkSync(pidFile);
      }
    }
  } catch {
    // ignore
  }
}

export async function startPostgres(
  paths: RuntimePaths,
  onStatus?: (msg: string) => void
): Promise<PostgresHandle> {
  const pgBin = path.join(paths.postgresDir, 'bin');
  const initdbBin = path.join(pgBin, 'initdb');
  const postgresBin = path.join(pgBin, 'postgres');
  const pgSocketFile = path.join(paths.socketsDir, '.s.PGSQL.5432');
  const pgDataDir = path.join(paths.dataDir, 'pgdata');
  const env = pgEnv(paths);

  if (!fs.existsSync(postgresBin)) {
    throw new Error(`Bundled PostgreSQL binary not found at ${postgresBin}`);
  }

  // Ensure data directory permissions (PostgreSQL requires 0700)
  fs.mkdirSync(pgDataDir, { recursive: true, mode: 0o700 });
  try {
    fs.chmodSync(pgDataDir, 0o700);
  } catch {
    // ignore on filesystems that don't support chmod
  }

  if (!fs.existsSync(path.join(pgDataDir, 'PG_VERSION'))) {
    onStatus?.('Initializing PostgreSQL data directory...');
    const initProc = Bun.spawnSync(
      [
        initdbBin,
        '-D',
        pgDataDir,
        '-U',
        'postgres',
        '--auth=trust',
        '--encoding=UTF8',
        '--no-locale',
      ],
      { env, stdout: 'pipe', stderr: 'pipe' }
    );
    if (initProc.exitCode !== 0) {
      throw new Error(
        `initdb failed (${initProc.exitCode}): ${initProc.stderr.toString()}`
      );
    }
  }

  cleanStalePostmasterPid(pgDataDir);

  onStatus?.('Starting PostgreSQL (AF_UNIX)...');
  const proc: Subprocess = Bun.spawn(
    [
      postgresBin,
      '-D',
      pgDataDir,
      '-k',
      paths.socketsDir,
      '-h',
      '',
      '-c',
      'listen_addresses=',
      '-c',
      'shared_buffers=64MB',
      '-c',
      'max_connections=60',
      '-c',
      'log_min_messages=warning',
    ],
    {
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );

  // Drain stderr asynchronously so buffer never blocks
  (async () => {
    if (proc.stderr && typeof proc.stderr !== 'number') {
      const reader = proc.stderr.getReader();
      const dec = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = dec.decode(value).trim();
        if (text) console.error(`[postgres] ${text}`);
      }
    }
  })().catch(() => undefined);

  await waitFor(
    'PostgreSQL AF_UNIX socket',
    async () => {
      if (proc.exitCode !== null) {
        throw new Error(`postgres exited early with code ${proc.exitCode}`);
      }
      if (!fs.existsSync(pgSocketFile)) {
        return false;
      }
      return await canConnectUnixSocket(pgSocketFile);
    },
    30_000,
    250
  );

  // Use the default `postgres` database created by initdb (same as upstream docker-compose.yml)
  const databaseUrl = `postgresql://postgres@localhost/postgres?host=${encodeURIComponent(
    paths.socketsDir
  )}&schema=public`;

  // Run Prisma migrations cleanly using bundled Prisma CLI + Bun
  onStatus?.('Running PostgreSQL Prisma migrations...');
  const prismaEntry = path.join(
    paths.prismaCliDir,
    'node_modules',
    'prisma',
    'build',
    'index.js'
  );
  const schemaPath = path.join(
    paths.openpanelDir,
    'packages',
    'db',
    'prisma',
    'schema.prisma'
  );
  const migrateRes = Bun.spawnSync(
    [
      resolveBunExecutable(),
      prismaEntry,
      'migrate',
      'deploy',
      '--schema',
      schemaPath,
    ],
    {
      cwd: path.join(paths.openpanelDir, 'packages', 'db'),
      env: {
        ...process.env,
        DATABASE_URL: databaseUrl,
        DATABASE_URL_DIRECT: databaseUrl,
        PRISMA_HIDE_UPDATE_MESSAGE: '1',
      },
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );
  if (migrateRes.exitCode !== 0) {
    throw new Error(
      `Prisma migrate deploy failed (${migrateRes.exitCode}): ${migrateRes.stderr.toString()}\n${migrateRes.stdout.toString()}`
    );
  }

  return {
    databaseUrl,
    socketDir: paths.socketsDir,
    pid: proc.pid,
    stop: async () => {
      if (proc.exitCode !== null) return;
      try {
        proc.kill('SIGTERM');
      } catch {
        return;
      }
      await Promise.race([proc.exited, Bun.sleep(4000)]);
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    },
  };
}
