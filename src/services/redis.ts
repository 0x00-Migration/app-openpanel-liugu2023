import fs from 'node:fs';
import path from 'node:path';
import type { Subprocess } from 'bun';
import { type RuntimePaths, waitFor } from '../runtime-paths';

export interface RedisHandle {
  redisUrl: string;
  socketPath: string;
  pid: number;
  stop: () => Promise<void>;
}

export async function startRedis(
  paths: RuntimePaths,
  onStatus?: (msg: string) => void
): Promise<RedisHandle> {
  const redisServerBin = path.join(paths.redisDir, 'redis-server');
  const redisCliBin = path.join(paths.redisDir, 'redis-cli');
  const redisDataDir = path.join(paths.dataDir, 'redisdata');
  // Filename under ACDE_APP_SOCKETS is 10 bytes (<= 30 bytes limit)
  const socketPath = path.join(paths.socketsDir, 'redis.sock');

  if (!fs.existsSync(redisServerBin)) {
    throw new Error(`Bundled Redis binary not found at ${redisServerBin}`);
  }

  fs.mkdirSync(redisDataDir, { recursive: true });
  try {
    if (fs.existsSync(socketPath)) {
      fs.unlinkSync(socketPath);
    }
  } catch {
    // ignore
  }

  onStatus?.('Starting Redis (AF_UNIX)...');
  const proc: Subprocess = Bun.spawn(
    [
      redisServerBin,
      '--port',
      '0',
      '--unixsocket',
      socketPath,
      '--unixsocketperm',
      '700',
      '--dir',
      redisDataDir,
      '--maxmemory-policy',
      'noeviction',
      '--notify-keyspace-events',
      'Ex',
      '--appendonly',
      'yes',
      '--save',
      '60',
      '1',
      '--loglevel',
      'warning',
      '--daemonize',
      'no',
    ],
    {
      stdout: 'pipe',
      stderr: 'pipe',
    }
  );

  (async () => {
    if (proc.stderr && typeof proc.stderr !== 'number') {
      const reader = proc.stderr.getReader();
      const dec = new TextDecoder();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = dec.decode(value).trim();
        if (text) console.error(`[redis] ${text}`);
      }
    }
  })().catch(() => undefined);

  await waitFor(
    'Redis AF_UNIX socket',
    async () => {
      if (proc.exitCode !== null) {
        throw new Error(`redis-server exited early with code ${proc.exitCode}`);
      }
      if (!fs.existsSync(socketPath)) {
        return false;
      }
      const res = Bun.spawnSync([redisCliBin, '-s', socketPath, 'PING'], {
        stdout: 'pipe',
        stderr: 'pipe',
      });
      return res.exitCode === 0 && res.stdout.toString().trim() === 'PONG';
    },
    20_000,
    200
  );

  return {
    redisUrl: `unix://${socketPath}`,
    socketPath,
    pid: proc.pid,
    stop: async () => {
      if (proc.exitCode !== null) return;
      try {
        proc.kill('SIGTERM');
      } catch {
        return;
      }
      await Promise.race([proc.exited, Bun.sleep(3000)]);
      if (proc.exitCode === null) {
        try {
          proc.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
      try {
        if (fs.existsSync(socketPath)) fs.unlinkSync(socketPath);
      } catch {
        // ignore
      }
    },
  };
}
