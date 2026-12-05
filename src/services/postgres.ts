import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { Subprocess } from 'bun';
import {
  FatalStartupError,
  pipeProcessLogs,
  type RuntimePaths,
  stopSubprocess,
  waitFor,
} from '../runtime-paths';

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
    TZ: 'UTC',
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
      'dynamic_shared_memory_type=mmap',
      '-c',
      'shared_buffers=32MB',
      '-c',
      'max_connections=40',
      '-c',
      'log_min_messages=warning',
    ],
    {
      env,
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );

  const getLogs = pipeProcessLogs('postgres', proc, { logStdout: false });

  await waitFor(
    'PostgreSQL AF_UNIX socket',
    async () => {
      if (proc.exitCode !== null) {
        await Bun.sleep(50);
        const tail = getLogs();
        throw new FatalStartupError(
          `postgres exited early with code ${proc.exitCode}${tail ? `\n${tail}` : ''}`
        );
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
  )}&schema=public&sslmode=disable&connection_limit=10`;

  // Apply Prisma SQL migrations directly over AF_UNIX via built-in Bun.SQL
  // (avoids Prisma CLI's 4.8 GB WebAssembly memory reservation inside Dopame OS cgroups)
  onStatus?.('Running PostgreSQL Prisma migrations...');
  const migrationsRoot = path.join(
    paths.openpanelDir,
    'packages',
    'db',
    'prisma',
    'migrations'
  );
  await applyPrismaSqlMigrations(pgSocketFile, migrationsRoot);

  return {
    databaseUrl,
    socketDir: paths.socketsDir,
    pid: proc.pid,
    stop: () => stopSubprocess(proc, 4000),
  };
}

async function applyPrismaSqlMigrations(
  pgSocketFile: string,
  migrationsRoot: string
): Promise<void> {
  if (!fs.existsSync(migrationsRoot)) {
    throw new Error(`Migrations directory not found at ${migrationsRoot}`);
  }
  const sql = new Bun.SQL({
    hostname: pgSocketFile,
    username: 'postgres',
    database: 'postgres',
    max: 1,
  });
  try {
    await sql.unsafe(`CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
      "id" VARCHAR(36) PRIMARY KEY NOT NULL,
      "checksum" VARCHAR(64) NOT NULL,
      "finished_at" TIMESTAMPTZ,
      "migration_name" VARCHAR(255) NOT NULL,
      "logs" TEXT,
      "rolled_back_at" TIMESTAMPTZ,
      "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(),
      "applied_steps_count" INTEGER NOT NULL DEFAULT 0
    );`);

    const existingRows = (await sql.unsafe(
      `SELECT "migration_name" FROM "_prisma_migrations" WHERE "finished_at" IS NOT NULL AND "rolled_back_at" IS NULL`
    )) as Array<{ migration_name: string }>;
    const applied = new Set(existingRows.map((r) => r.migration_name));

    const dirs = fs
      .readdirSync(migrationsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort((a, b) => a.localeCompare(b));

    for (const name of dirs) {
      if (applied.has(name)) continue;
      const sqlFile = path.join(migrationsRoot, name, 'migration.sql');
      if (!fs.existsSync(sqlFile)) continue;
      const content = fs.readFileSync(sqlFile, 'utf-8');
      const checksum = crypto.createHash('sha256').update(content).digest('hex');
      await sql.unsafe(content);
      await sql`INSERT INTO "_prisma_migrations" ("id", "checksum", "finished_at", "migration_name", "applied_steps_count") VALUES (${crypto.randomUUID()}, ${checksum}, now(), ${name}, 1)`;
    }
  } finally {
    await sql.close();
  }
}
