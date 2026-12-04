import path from 'node:path';
import type { Subprocess } from 'bun';
import {
  allocateDistinctLoopbackPorts,
  buildCleanChildEnv,
  type PersistedSecrets,
  pipeProcessLogs,
  resolveBunExecutable,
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

  const [apiPort, workerPort, dashboardPort] =
    await allocateDistinctLoopbackPorts(3);

  const apiMain = path.join(paths.openpanelDir, 'apps', 'api', 'src', 'main.ts');
  const apiCwd = path.join(paths.openpanelDir, 'apps', 'api');
  const dashEntry = path.join(paths.dashboardDir, 'server', 'index.mjs');
  const dashCwd = paths.dashboardDir;

  // Strip ACDE_APP_SOCKETS, PORT, and preload options so child processes bind cleanly
  // to their private 127.0.0.1 loopback ports while the gateway listens on AF_UNIX.
  const cleanBaseEnv = buildCleanChildEnv(['PORT']);

  const sharedBackendEnv: Record<string, string> = {
    ...cleanBaseEnv,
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
      pipeProcessLogs(name, p);
      p.exited.then((code) => {
        if (!shuttingDown) {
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

  // 1. Start Worker process first (runs ClickHouse code migrations automatically + consumes events + flushes buffers)
  onStatus?.('Starting OpenPanel worker & ClickHouse migrations...');
  spawnSupervised(
    'worker',
    [bunExe, 'run', apiMain],
    apiCwd,
    {
      ...sharedBackendEnv,
      ROLE: 'worker',
      API_HOST: '127.0.0.1',
      API_PORT: String(workerPort),
      AUTOMATIC_MIGRATIONS: 'true',
    },
    (p) => {
      workerProc = p;
    }
  );

  // 2. Start API process (serves tRPC, better-auth, /track, /live WebSockets)
  onStatus?.('Starting OpenPanel API server...');
  spawnSupervised(
    'api',
    [bunExe, 'run', apiMain],
    apiCwd,
    {
      ...sharedBackendEnv,
      ROLE: 'api',
      API_HOST: '127.0.0.1',
      API_PORT: String(apiPort),
      AUTOMATIC_MIGRATIONS: 'false',
    },
    (p) => {
      apiProc = p;
    }
  );

  // 3. Start Dashboard process (TanStack Start Nitro server on Bun)
  onStatus?.('Starting OpenPanel Dashboard...');
  spawnSupervised(
    'dashboard',
    [bunExe, 'run', dashEntry],
    dashCwd,
    {
      ...cleanBaseEnv,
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

  const apiBaseUrl = `http://127.0.0.1:${apiPort}`;
  const dashboardBaseUrl = `http://127.0.0.1:${dashboardPort}`;

  // Wait for worker & API first so Dashboard's /login SSR probe never hits a transient ECONNREFUSED
  await Promise.all([
    waitFor(
      'OpenPanel worker readiness',
      async () => (await fetch(`http://127.0.0.1:${workerPort}/healthz/ready`)).ok,
      60_000,
      400
    ),
    waitFor(
      'OpenPanel API readiness',
      async () => (await fetch(`${apiBaseUrl}/healthz/ready`)).ok,
      60_000,
      400
    ),
  ]);
  await waitFor(
    'OpenPanel Dashboard readiness',
    async () => {
      const res = await fetch(`${dashboardBaseUrl}/login`, {
        redirect: 'manual',
      });
      return res.status >= 200 && res.status < 500;
    },
    60_000,
    400
  );

  // Wait for all ClickHouse code migrations (through the latest ai_events table) to complete
  onStatus?.('Waiting for ClickHouse schema migrations...');
  await waitFor(
    'ClickHouse events/profiles/ai_events tables',
    async () => {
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
    90_000,
    500
  );
  // Allow the final migration record to commit in PostgreSQL
  await Bun.sleep(500);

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
    stop: async () => {
      shuttingDown = true;
      for (const timer of restartTimers) {
        clearTimeout(timer);
      }
      restartTimers.clear();
      const procs = [dashProc, apiProc, workerProc].filter(
        (p): p is Subprocess => p !== null
      );
      await Promise.allSettled(procs.map((p) => stopSubprocess(p, 4000)));
    },
  };
}
