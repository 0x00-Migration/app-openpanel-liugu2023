import fs from 'node:fs';
import path from 'node:path';
import type { Subprocess } from 'bun';
import {
  allocateDistinctLoopbackPorts,
  buildCleanChildEnv,
  FatalStartupError,
  type PersistedSecrets,
  pipeProcessLogs,
  resolveBunExecutable,
  resolvePrismaEngineEnv,
  type RuntimePaths,
  stopSubprocess,
  waitFor,
} from '../runtime-paths';

export interface OpenPanelProcesses {
  apiPort: number;
  workerPort: number;
  dashboardPort: number;
  apiBaseUrl: string;
  dashboardBaseUrl: string;
  getStatus: () => {
    api: 'running' | 'stopped';
    worker: 'running' | 'stopped';
    dashboard: 'running' | 'stopped';
  };
  stop: () => Promise<void>;
}

export async function startOpenPanelProcesses(opts: {
  paths: RuntimePaths;
  secrets: PersistedSecrets;
  databaseUrl: string;
  redisUrl: string;
  clickhouseUrl: string;
  publicOrigin: string;
  onStatus?: (msg: string) => void;
}): Promise<OpenPanelProcesses> {
  const {
    paths,
    secrets,
    databaseUrl,
    redisUrl,
    clickhouseUrl,
    publicOrigin,
    onStatus,
  } = opts;

  const [apiPort, dashboardPort] = await allocateDistinctLoopbackPorts(2);
  const workerPort = apiPort;

  const apiMain = path.join(paths.openpanelDir, 'apps', 'api', 'src', 'main.ts');
  const apiCwd = path.join(paths.openpanelDir, 'apps', 'api');
  const dashEntry = path.join(paths.dashboardDir, 'server', 'index.mjs');
  const dashCwd = paths.dashboardDir;

  // Strip ACDE_APP_SOCKETS, PORT, and preload options so child processes bind cleanly
  // to their private 127.0.0.1 loopback ports while the gateway listens on AF_UNIX.
  const cleanBaseEnv = buildCleanChildEnv(['PORT']);

  const fallbackLibDir = path.join(paths.redisDir, 'lib');
  const existingLd = cleanBaseEnv.LD_LIBRARY_PATH;
  const ldLibraryPath = fs.existsSync(fallbackLibDir)
    ? existingLd
      ? `${existingLd}:${fallbackLibDir}`
      : fallbackLibDir
    : existingLd;

  const sharedBackendEnv: Record<string, string> = {
    ...cleanBaseEnv,
    ...(ldLibraryPath ? { LD_LIBRARY_PATH: ldLibraryPath } : {}),
    ...resolvePrismaEngineEnv(paths),
    BUN_GARBAGE_COLLECTOR_LEVEL: '1',
    UV_THREADPOOL_SIZE: '2',
    TOKIO_WORKER_THREADS: '2',
    RAYON_NUM_THREADS: '2',
    TZ: 'UTC',
    NODE_ENV: 'production',
    SELF_HOSTED: 'true',
    DATABASE_URL: databaseUrl,
    DATABASE_URL_DIRECT: databaseUrl,
    REDIS_URL: redisUrl,
    CLICKHOUSE_URL: clickhouseUrl,
    DASHBOARD_URL: publicOrigin,
    API_CORS_ORIGINS: publicOrigin,
    ALLOW_ACDE_LOCAL_ORIGIN: 'true',
    ALLOW_REGISTRATION: 'true',
    COOKIE_SECRET: secrets.cookieSecret,
    AUTH_SECRET: secrets.authSecret,
    ENCRYPTION_KEY: secrets.encryptionKey,
    DISABLE_BULLBOARD: 'true',
    DISABLE_FAVICON_FETCH: 'true',
    DISABLE_PING: 'true',
    LOG_LEVEL: process.env.OPENPANEL_LOG_LEVEL || 'warn',
  };

  let shuttingDown = false;
  let apiProc: Subprocess | null = null;
  let workerProc: Subprocess | null = null;
  let dashProc: Subprocess | null = null;
  const restartTimers = new Set<ReturnType<typeof setTimeout>>();
  const logGetters: Record<'api' | 'worker' | 'dashboard', () => string> = {
    api: () => '',
    worker: () => '',
    dashboard: () => '',
  };
  const crashCounts: Record<'api' | 'worker' | 'dashboard', number> = {
    api: 0,
    worker: 0,
    dashboard: 0,
  };
  const lastExitCodes: Record<'api' | 'worker' | 'dashboard', number | null> = {
    api: null,
    worker: null,
    dashboard: null,
  };

  const stopAll = async () => {
    shuttingDown = true;
    for (const timer of restartTimers) {
      clearTimeout(timer);
    }
    restartTimers.clear();
    const procs = [...new Set([dashProc, apiProc, workerProc])].filter(
      (p): p is Subprocess => p !== null
    );
    await Promise.allSettled(procs.map((p) => stopSubprocess(p, 4000)));
  };

  const spawnSupervised = (
    name: 'api' | 'worker' | 'dashboard',
    cmd: string[],
    cwd: string,
    env: Record<string, string>,
    assign: (p: Subprocess) => void
  ) => {
    const start = () => {
      const p = Bun.spawn(cmd, { cwd, env, stdout: 'pipe', stderr: 'pipe' });
      assign(p);
      logGetters[name] = pipeProcessLogs(name, p);
      p.exited.then((code) => {
        if (!shuttingDown) {
          crashCounts[name] += 1;
          lastExitCodes[name] = code;
          console.error(
            `[supervisor] ${name} exited unexpectedly (code=${code}), restarting in 1s...`
          );
          const timer = setTimeout(() => {
            restartTimers.delete(timer);
            if (!shuttingDown) start();
          }, 1000);
          restartTimers.add(timer);
        }
      });
    };
    start();
  };

  const bunExe = resolveBunExecutable();
  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const dashboardBaseUrl = `http://127.0.0.1:${dashboardPort}`;

  const failIfCrashLooping = (name: 'api' | 'worker' | 'dashboard') => {
    if (crashCounts[name] >= 3) {
      const tail = logGetters[name]();
      throw new FatalStartupError(
        `${name} crashed ${crashCounts[name]} times (last exit code=${lastExitCodes[name]})${tail ? `\n${tail}` : ''}`
      );
    }
  };

  try {
    // 1. Start unified OpenPanel API + Worker process (ROLE=all):
    //    serves tRPC, better-auth, /track, /live WebSockets AND runs ClickHouse code
    //    migrations, BullMQ queues, Redis event consumer, and buffer flushes in one
    //    process (~350 MB lower RAM and 2x faster cold boot inside Dopame OS cgroups).
    onStatus?.('Starting OpenPanel API & Worker (1/2)...');
    spawnSupervised(
      'api',
      [bunExe, 'run', apiMain],
      apiCwd,
      {
        ...sharedBackendEnv,
        ROLE: 'all',
        API_HOST: '127.0.0.1',
        API_PORT: String(apiPort),
        AUTOMATIC_MIGRATIONS: 'true',
      },
      (p) => {
        apiProc = p;
        workerProc = p;
      }
    );

    await waitFor(
      'OpenPanel API & Worker readiness',
      async () => {
        failIfCrashLooping('api');
        const res = await fetch(`${apiBaseUrl}/healthz/ready`);
        return res.ok;
      },
      120_000,
      400
    ).catch((err) => {
      const tail = logGetters.api();
      throw new Error(`${String(err)}${tail ? `\n[api+worker logs]\n${tail}` : ''}`);
    });

    // 2. Start Dashboard process (TanStack Start Nitro server on Bun)
    onStatus?.('Starting OpenPanel Dashboard (2/2)...');
    spawnSupervised(
      'dashboard',
      [bunExe, 'run', dashEntry],
      dashCwd,
      {
        ...cleanBaseEnv,
        BUN_GARBAGE_COLLECTOR_LEVEL: '1',
        NODE_ENV: 'production',
        SELF_HOSTED: 'true',
        HOST: '127.0.0.1',
        PORT: String(dashboardPort),
        NITRO_HOST: '127.0.0.1',
        NITRO_PORT: String(dashboardPort),
        DASHBOARD_URL: publicOrigin,
        API_URL: `${publicOrigin}/_api`,
        API_URL_SSR: `http://127.0.0.1:${apiPort}`,
      },
      (p) => {
        dashProc = p;
      }
    );

    await waitFor(
      'OpenPanel Dashboard readiness',
      async () => {
        failIfCrashLooping('dashboard');
        const res = await fetch(`${dashboardBaseUrl}/login`, {
          redirect: 'manual',
        });
        return res.status >= 200 && res.status < 500;
      },
      90_000,
      400
    ).catch((err) => {
      const tail = logGetters.dashboard();
      throw new Error(
        `${String(err)}${tail ? `\n[dashboard logs]\n${tail}` : ''}`
      );
    });

    // Wait for all ClickHouse code migrations (through the latest ai_events table) to complete
    onStatus?.('Waiting for ClickHouse schema migrations...');
    await waitFor(
      'ClickHouse events/profiles/ai_events tables',
      async () => {
        failIfCrashLooping('api');
        const res = await fetch(
          `${clickhouseUrl.replace(/\/openpanel$/, '')}/?database=openpanel`,
          {
            method: 'POST',
            body: "SELECT count() FROM system.tables WHERE database = 'openpanel' AND name IN ('events', 'sessions', 'profiles', 'ai_events')",
          }
        );
        if (!res.ok) return false;
        const count = Number((await res.text()).trim());
        return count >= 4;
      },
      120_000,
      500
    );
    // Allow the final migration record to commit in PostgreSQL
    await Bun.sleep(500);
  } catch (err) {
    await stopAll();
    throw err;
  }

  return {
    apiPort,
    workerPort,
    dashboardPort,
    apiBaseUrl,
    dashboardBaseUrl,
    getStatus: () => ({
      api: apiProc && apiProc.exitCode === null ? 'running' : 'stopped',
      worker: workerProc && workerProc.exitCode === null ? 'running' : 'stopped',
      dashboard: dashProc && dashProc.exitCode === null ? 'running' : 'stopped',
    }),
    stop: stopAll,
  };
}
