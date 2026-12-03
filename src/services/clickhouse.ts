import fs from 'node:fs';
import path from 'node:path';
import type { Subprocess } from 'bun';
import {
  allocateDistinctLoopbackPorts,
  type RuntimePaths,
  waitFor,
} from '../runtime-paths';

export interface ClickHouseHandle {
  clickhouseUrl: string;
  httpPort: number;
  tcpPort: number;
  pid: number;
  stop: () => Promise<void>;
}

function buildClickHouseConfigXml(opts: {
  dataDir: string;
  usersConfigPath: string;
  httpPort: number;
  tcpPort: number;
  interserverPort: number;
}): string {
  const { dataDir, usersConfigPath, httpPort, tcpPort, interserverPort } = opts;
  return `<?xml version="1.0"?>
<clickhouse>
    <logger>
        <level>warning</level>
        <console>true</console>
    </logger>
    <http_port>${httpPort}</http_port>
    <tcp_port>${tcpPort}</tcp_port>
    <interserver_http_port>${interserverPort}</interserver_http_port>
    <interserver_http_host>127.0.0.1</interserver_http_host>
    <listen_host>127.0.0.1</listen_host>
    <max_connections>128</max_connections>
    <keep_alive_timeout>10</keep_alive_timeout>
    <max_concurrent_queries>64</max_concurrent_queries>
    <uncompressed_cache_size>67108864</uncompressed_cache_size>
    <mark_cache_size>67108864</mark_cache_size>
    <path>${dataDir}/store/</path>
    <tmp_path>${dataDir}/tmp/</tmp_path>
    <user_files_path>${dataDir}/user_files/</user_files_path>
    <format_schema_path>${dataDir}/format_schemas/</format_schema_path>
    <user_directories>
        <users_xml>
            <path>${usersConfigPath}</path>
        </users_xml>
    </user_directories>
    <default_profile>default</default_profile>
    <default_database>default</default_database>
    <mlock_executable>false</mlock_executable>
    <macros>
        <shard>1</shard>
        <replica>replica1</replica>
        <cluster>openpanel_cluster</cluster>
    </macros>
</clickhouse>
`;
}

function buildClickHouseUsersXml(): string {
  return `<?xml version="1.0"?>
<clickhouse>
    <profiles>
        <default>
            <max_memory_usage>2147483648</max_memory_usage>
            <load_balancing>random</load_balancing>
        </default>
    </profiles>
    <users>
        <default>
            <password></password>
            <networks>
                <ip>127.0.0.1</ip>
                <ip>::1</ip>
            </networks>
            <profile>default</profile>
            <quota>default</quota>
            <access_management>1</access_management>
        </default>
    </users>
    <quotas>
        <default>
            <interval>
                <duration>3600</duration>
                <queries>0</queries>
                <errors>0</errors>
                <result_rows>0</result_rows>
                <read_rows>0</read_rows>
                <execution_time>0</execution_time>
            </interval>
        </default>
    </quotas>
</clickhouse>
`;
}

export async function startClickHouse(
  paths: RuntimePaths,
  onStatus?: (msg: string) => void
): Promise<ClickHouseHandle> {
  const chBin = path.join(paths.clickhouseDir, 'clickhouse');
  if (!fs.existsSync(chBin)) {
    throw new Error(`Bundled ClickHouse binary not found at ${chBin}`);
  }

  const chDataDir = path.join(paths.dataDir, 'chdata');
  const chConfigDir = path.join(chDataDir, 'config');
  fs.mkdirSync(path.join(chDataDir, 'store'), { recursive: true });
  fs.mkdirSync(path.join(chDataDir, 'tmp'), { recursive: true });
  fs.mkdirSync(path.join(chDataDir, 'user_files'), { recursive: true });
  fs.mkdirSync(path.join(chDataDir, 'format_schemas'), { recursive: true });
  fs.mkdirSync(chConfigDir, { recursive: true });

  const [httpPort, tcpPort, interserverPort] =
    await allocateDistinctLoopbackPorts(3);

  const usersConfigPath = path.join(chConfigDir, 'users.xml');
  const configPath = path.join(chConfigDir, 'config.xml');
  fs.writeFileSync(usersConfigPath, buildClickHouseUsersXml(), 'utf-8');
  fs.writeFileSync(
    configPath,
    buildClickHouseConfigXml({
      dataDir: chDataDir,
      usersConfigPath,
      httpPort,
      tcpPort,
      interserverPort,
    }),
    'utf-8'
  );

  onStatus?.(`Starting ClickHouse (127.0.0.1:${httpPort})...`);
  const proc: Subprocess = Bun.spawn(
    [chBin, 'server', `--config-file=${configPath}`],
    {
      cwd: chDataDir,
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
        if (text) console.error(`[clickhouse] ${text}`);
      }
    }
  })().catch(() => undefined);

  await waitFor(
    'ClickHouse HTTP server',
    async () => {
      if (proc.exitCode !== null) {
        throw new Error(`clickhouse exited early with code ${proc.exitCode}`);
      }
      const res = await fetch(`http://127.0.0.1:${httpPort}/ping`);
      return res.ok && (await res.text()).trim() === 'Ok.';
    },
    45_000,
    300
  );

  // Create `openpanel` database if it does not exist
  const createDbRes = await fetch(`http://127.0.0.1:${httpPort}/`, {
    method: 'POST',
    body: 'CREATE DATABASE IF NOT EXISTS openpanel',
  });
  if (!createDbRes.ok) {
    throw new Error(
      `Failed to create ClickHouse openpanel database: ${await createDbRes.text()}`
    );
  }

  return {
    clickhouseUrl: `http://127.0.0.1:${httpPort}/openpanel`,
    httpPort,
    tcpPort,
    pid: proc.pid,
    stop: async () => {
      if (proc.exitCode !== null) return;
      try {
        proc.kill('SIGTERM');
      } catch {
        return;
      }
      await Promise.race([proc.exited, Bun.sleep(5000)]);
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
