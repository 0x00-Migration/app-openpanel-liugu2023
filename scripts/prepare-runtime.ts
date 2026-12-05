#!/usr/bin/env bun
/**
 * Prepares the self-contained Linux x86_64 `runtime/` directory packaged by `acdev build`
 * via `backend.files: ["runtime"]`:
 *   - runtime/services/postgres/    (PostgreSQL 16.4.0 portable Linux amd64)
 *   - runtime/services/redis/       (Redis 7.2.5 Linux amd64)
 *   - runtime/services/clickhouse/  (ClickHouse 26.1.3.52 static Linux amd64)
 *   - runtime/openpanel/            (patched OpenPanel v3.32.0 api/worker + prod deps)
 *   - runtime/dashboard/            (patched OpenPanel v3.32.0 TanStack Start Nitro Bun output)
 *   - runtime/prisma-cli/           (Prisma 6.14.0 CLI + engines for offline migrations)
 *
 * Supports optional env overrides:
 *   - OPENPANEL_BUILD_OUT: custom output directory (default: <repo>/runtime)
 *   - OPENPANEL_CACHE_DIR: shared download cache (default: <repo>/.cache/downloads)
 *   - OPENPANEL_STAGE_DIR: temp staging dir (default: os.tmpdir()/openpanel-stage)
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UPSTREAM_DIR = path.join(REPO_ROOT, 'upstream');
const PATCHES_DIR = path.join(REPO_ROOT, 'patches');
const OUT_DIR = path.resolve(
  process.env.OPENPANEL_BUILD_OUT || path.join(REPO_ROOT, 'runtime')
);
const CACHE_DIR = path.resolve(
  process.env.OPENPANEL_CACHE_DIR || path.join(REPO_ROOT, '.cache', 'downloads')
);
const STAGE_DIR = path.resolve(
  process.env.OPENPANEL_STAGE_DIR ||
    path.join(os.tmpdir(), `openpanel-stage-${process.pid}`)
);

const PRISMA_VERSION = '6.14.0';

const ARTIFACTS = {
  postgres: {
    filename: 'pg-16.4.0-linux-amd64.jar',
    urls: [
      'https://maven-central.storage-download.googleapis.com/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/16.4.0/embedded-postgres-binaries-linux-amd64-16.4.0.jar',
      'https://maven.aliyun.com/repository/central/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/16.4.0/embedded-postgres-binaries-linux-amd64-16.4.0.jar',
      'https://repo.maven.apache.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/16.4.0/embedded-postgres-binaries-linux-amd64-16.4.0.jar',
      'https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-linux-amd64/16.4.0/embedded-postgres-binaries-linux-amd64-16.4.0.jar',
    ],
    sha256:
      '14a5cf546aee7d327a2f5b46be6c571f2f724a2b485c270d46f3e44a1ac3df18',
  },
  redis: {
    filename: 'redis-7.2.5.tar.gz',
    urls: [
      'https://download.redis.io/releases/redis-7.2.5.tar.gz',
      'https://github.com/redis/redis/archive/refs/tags/7.2.5.tar.gz',
    ],
    sha256:
      '5981179706f8391f03be91d951acafaeda91af7fac56beffb2701963103e423d',
  },
  clickhouse: {
    filename: 'clickhouse-26.1.3.52-amd64.tgz',
    urls: [
      'https://packages.clickhouse.com/tgz/stable/clickhouse-common-static-26.1.3.52-amd64.tgz',
      'https://github.com/ClickHouse/ClickHouse/releases/download/v26.1.3.52-stable/clickhouse-common-static-26.1.3.52-amd64.tgz',
    ],
    sha256:
      '24dbc8f576eeac5671511e8a8ddad38fe820992c4131a506e76d942d748df7d1',
  },
} as const;

function run(
  cmd: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined> } = {}
): void {
  console.log(`$ ${cmd.join(' ')}`);
  const proc = Bun.spawnSync(cmd, {
    cwd: opts.cwd,
    env: opts.env ? { ...process.env, ...opts.env } : process.env,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (proc.exitCode !== 0) {
    throw new Error(`Command failed (${proc.exitCode}): ${cmd.join(' ')}`);
  }
}

async function sha256File(filePath: string): Promise<string> {
  const hash = crypto.createHash('sha256');
  const file = Bun.file(filePath);
  const reader = file.stream().getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    hash.update(value);
  }
  return hash.digest('hex');
}

async function downloadVerified(art: {
  filename: string;
  urls: readonly string[];
  sha256: string;
}): Promise<string> {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  const dest = path.join(CACHE_DIR, art.filename);
  if (fs.existsSync(dest)) {
    const actual = await sha256File(dest);
    if (actual === art.sha256) {
      console.log(`[cache hit] ${art.filename}`);
      return dest;
    }
    fs.unlinkSync(dest);
  }

  let lastErr = '';
  for (const url of art.urls) {
    console.log(`[download] ${url}`);
    const proc = Bun.spawnSync(
      ['curl', '-fsSL', '--retry', '2', '--retry-delay', '2', '-o', dest, url],
      { stdout: 'inherit', stderr: 'inherit' }
    );
    if (proc.exitCode !== 0 || !fs.existsSync(dest)) {
      lastErr = `curl exit ${proc.exitCode} for ${url}`;
      fs.rmSync(dest, { force: true });
      console.warn(`[download] Mirror failed (${lastErr}), trying next mirror...`);
      continue;
    }
    const actual = await sha256File(dest);
    if (actual !== art.sha256) {
      lastErr = `SHA-256 mismatch for ${url}: expected ${art.sha256}, got ${actual}`;
      fs.rmSync(dest, { force: true });
      console.warn(`[download] ${lastErr}, trying next mirror...`);
      continue;
    }
    return dest;
  }
  throw new Error(`All mirrors failed for ${art.filename}: ${lastErr}`);
}

async function prepareServices(workRoot: string): Promise<void> {
  const svcRoot = path.join(workRoot, 'services');
  const pgDir = path.join(svcRoot, 'postgres');
  const rdDir = path.join(svcRoot, 'redis');
  const chDir = path.join(svcRoot, 'clickhouse');
  fs.mkdirSync(pgDir, { recursive: true });
  fs.mkdirSync(rdDir, { recursive: true });
  fs.mkdirSync(chDir, { recursive: true });

  // 1. PostgreSQL 16.4.0
  if (!fs.existsSync(path.join(pgDir, 'bin', 'postgres'))) {
    const pgJar = await downloadVerified(ARTIFACTS.postgres);
    run([
      'python3',
      '-c',
      `import zipfile, tarfile, io
with zipfile.ZipFile(${JSON.stringify(pgJar)}) as z:
    txz = [n for n in z.namelist() if n.endswith('.txz')][0]
    data = z.read(txz)
with tarfile.open(fileobj=io.BytesIO(data), mode='r:xz') as t:
    t.extractall(${JSON.stringify(pgDir)})`,
    ]);
  }

  // 2. Redis 7.2.5 (compiled with BUILD_TLS=no USE_SYSTEMD=no so it links only glibc,
  //    plus OpenSSL 3 fallback libs in redis/lib for Prisma query engine portability)
  if (!fs.existsSync(path.join(rdDir, 'redis-server'))) {
    const rdSrcTar = await downloadVerified(ARTIFACTS.redis);
    const tmpRd = path.join(STAGE_DIR, 'redis-build');
    fs.rmSync(tmpRd, { recursive: true, force: true });
    fs.mkdirSync(tmpRd, { recursive: true });
    run(['tar', '-xzf', rdSrcTar, '-C', tmpRd]);
    const srcSubdir = path.join(tmpRd, 'redis-7.2.5', 'src');
    const jobs = String(Math.max(1, os.cpus().length));
    run(
      [
        'make',
        '-C',
        srcSubdir,
        `-j${jobs}`,
        'BUILD_TLS=no',
        'USE_SYSTEMD=no',
        'MALLOC=libc',
        'redis-server',
        'redis-cli',
      ]
    );
    fs.copyFileSync(
      path.join(srcSubdir, 'redis-server'),
      path.join(rdDir, 'redis-server')
    );
    fs.copyFileSync(
      path.join(srcSubdir, 'redis-cli'),
      path.join(rdDir, 'redis-cli')
    );
    if (Bun.which('strip')) {
      run(['strip', path.join(rdDir, 'redis-server'), path.join(rdDir, 'redis-cli')]);
    }
    fs.chmodSync(path.join(rdDir, 'redis-server'), 0o755);
    fs.chmodSync(path.join(rdDir, 'redis-cli'), 0o755);

    const rdLibDir = path.join(rdDir, 'lib');
    fs.mkdirSync(rdLibDir, { recursive: true });
    for (const candidateDir of ['/lib/x86_64-linux-gnu', '/usr/lib/x86_64-linux-gnu', '/usr/lib64', '/usr/lib']) {
      const ssl = path.join(candidateDir, 'libssl.so.3');
      const cryptoLib = path.join(candidateDir, 'libcrypto.so.3');
      if (fs.existsSync(ssl) && fs.existsSync(cryptoLib)) {
        fs.copyFileSync(fs.realpathSync(ssl), path.join(rdLibDir, 'libssl.so.3'));
        fs.copyFileSync(fs.realpathSync(cryptoLib), path.join(rdLibDir, 'libcrypto.so.3'));
        fs.chmodSync(path.join(rdLibDir, 'libssl.so.3'), 0o755);
        fs.chmodSync(path.join(rdLibDir, 'libcrypto.so.3'), 0o755);
        break;
      }
    }
  }

  // 3. ClickHouse 26.1.3.52 static binary
  if (!fs.existsSync(path.join(chDir, 'clickhouse'))) {
    const chTgz = await downloadVerified(ARTIFACTS.clickhouse);
    const tmpCh = path.join(STAGE_DIR, 'ch-extract');
    fs.rmSync(tmpCh, { recursive: true, force: true });
    fs.mkdirSync(tmpCh, { recursive: true });
    run([
      'tar',
      '-xzf',
      chTgz,
      '-C',
      tmpCh,
      '--wildcards',
      '*/usr/bin/clickhouse',
    ]);
    const extractedDir = fs
      .readdirSync(tmpCh)
      .find((d) => d.startsWith('clickhouse-common-static-'));
    if (!extractedDir) {
      throw new Error('Failed to locate extracted ClickHouse binary');
    }
    fs.renameSync(
      path.join(tmpCh, extractedDir, 'usr', 'bin', 'clickhouse'),
      path.join(chDir, 'clickhouse')
    );
    fs.chmodSync(path.join(chDir, 'clickhouse'), 0o755);
  }
}

function ensureUpstreamPresent(): void {
  if (fs.existsSync(path.join(UPSTREAM_DIR, 'package.json'))) {
    return;
  }
  console.log('[upstream] Initializing git submodule upstream...');
  const sub = Bun.spawnSync(['git', 'submodule', 'update', '--init', 'upstream'], {
    cwd: REPO_ROOT,
    stdout: 'inherit',
    stderr: 'inherit',
  });
  if (sub.exitCode === 0 && fs.existsSync(path.join(UPSTREAM_DIR, 'package.json'))) {
    return;
  }
  console.log('[upstream] Submodule init unavailable, cloning v3.32.0 directly...');
  fs.rmSync(UPSTREAM_DIR, { recursive: true, force: true });
  run([
    'git',
    'clone',
    '--branch',
    'v3.32.0',
    '--depth',
    '1',
    'https://github.com/Openpanel-dev/openpanel.git',
    UPSTREAM_DIR,
  ]);
}

function prepareOpenPanelApps(workRoot: string): void {
  ensureUpstreamPresent();

  const srcStage = path.join(STAGE_DIR, 'openpanel-src');
  fs.rmSync(srcStage, { recursive: true, force: true });
  fs.mkdirSync(srcStage, { recursive: true });

  // Export a clean copy of upstream HEAD (never mutates upstream/ submodule)
  run([
    'bash',
    '-lc',
    `git -C ${JSON.stringify(UPSTREAM_DIR)} archive HEAD | tar -x -C ${JSON.stringify(srcStage)}`,
  ]);

  // Apply patches in sorted order
  const patches = fs
    .readdirSync(PATCHES_DIR)
    .filter((f) => f.endsWith('.patch'))
    .sort();
  for (const patchFile of patches) {
    console.log(`[patch] Applying ${patchFile}`);
    run(['git', 'apply', path.join(PATCHES_DIR, patchFile)], { cwd: srcStage });
  }

  // Install full workspace deps for codegen + dashboard build
  run(['bun', 'install', '--frozen-lockfile', '--linker=isolated'], {
    cwd: srcStage,
  });

  // Ship op1.js tracking scripts into apps/start/public
  fs.copyFileSync(
    path.join(srcStage, 'apps', 'public', 'public', 'op1.js'),
    path.join(srcStage, 'apps', 'start', 'public', 'op1.js')
  );
  fs.copyFileSync(
    path.join(srcStage, 'apps', 'public', 'public', 'op1-replay.js'),
    path.join(srcStage, 'apps', 'start', 'public', 'op1-replay.js')
  );

  // Prisma client codegen
  run(['bun', 'run', '--filter', '@openpanel/db', 'codegen'], {
    cwd: srcStage,
    env: {
      DATABASE_URL: 'postgresql://postgres@localhost/openpanel',
      DATABASE_URL_DIRECT: 'postgresql://postgres@localhost/openpanel',
    },
  });

  // Build dashboard (TanStack Start Nitro Bun preset)
  run(['bun', 'run', 'build'], {
    cwd: path.join(srcStage, 'apps', 'start'),
    env: {
      NITRO: '1',
      NITRO_PRESET: 'bun',
      SELF_HOSTED: '1',
    },
  });

  // Apply esm-env -> esm-env-runtime shim for @number-flow/react (same as apps/start/Dockerfile)
  const nitroNodeModules = path.join(
    srcStage,
    'apps',
    'start',
    '.output',
    'server',
    'node_modules'
  );
  const esmEnvRuntime = path.join(nitroNodeModules, 'esm-env-runtime');
  const esmEnvDir = path.join(nitroNodeModules, 'esm-env');
  if (fs.existsSync(esmEnvRuntime) && !fs.existsSync(esmEnvDir)) {
    fs.mkdirSync(esmEnvDir, { recursive: true });
    fs.copyFileSync(
      path.join(esmEnvRuntime, 'node.js'),
      path.join(esmEnvDir, 'index.js')
    );
    fs.writeFileSync(
      path.join(esmEnvDir, 'package.json'),
      JSON.stringify(
        {
          name: 'esm-env',
          version: '1.1.4',
          type: 'module',
          exports: './index.js',
        },
        null,
        2
      )
    );
  }

  // Copy standalone dashboard output into workRoot/dashboard
  const dashOut = path.join(workRoot, 'dashboard');
  fs.rmSync(dashOut, { recursive: true, force: true });
  run(['cp', '-a', path.join(srcStage, 'apps', 'start', '.output'), dashOut]);

  // Reinstall production-only deps scoped to @openpanel/api (mirrors apps/api/Dockerfile)
  run(
    [
      'bash',
      '-lc',
      `find . -maxdepth 4 -type d -name node_modules -prune -exec rm -rf {} + && bun install --production --frozen-lockfile --linker=isolated --filter '@openpanel/api'`,
    ],
    { cwd: srcStage }
  );

  // Trim dead files (musl binaries, tests, mock fixtures, and unused web/dev-only packages)
  // and remove any resulting dangling symlinks so package builders never fail on broken links.
  run(
    [
      'bash',
      '-lc',
      `find node_modules/.bun -maxdepth 1 \\( -name '*musl*' -o -name 'next@*' -o -name '@next+*' -o -name 'playwright*' -o -name 'wrangler*' -o -name '@cloudflare+*' -o -name 'fumadocs*' -o -name 'vitest*' -o -name '@biomejs+*' -o -name 'typescript@*' -o -name '@esbuild+*' \\) -prune -exec rm -rf {} + || true; find node_modules -xtype l -delete || true; rm -rf apps/api/scripts apps/api/e2e; find packages -type f -name '*.test.ts' -delete`,
    ],
    { cwd: srcStage }
  );

  // Copy trimmed OpenPanel API + packages into workRoot/openpanel
  const opOut = path.join(workRoot, 'openpanel');
  fs.rmSync(opOut, { recursive: true, force: true });
  fs.mkdirSync(path.join(opOut, 'apps'), { recursive: true });
  fs.mkdirSync(path.join(opOut, 'tooling'), { recursive: true });

  fs.copyFileSync(
    path.join(srcStage, 'package.json'),
    path.join(opOut, 'package.json')
  );
  run(['cp', '-a', path.join(srcStage, 'node_modules'), path.join(opOut, 'node_modules')]);
  run(['cp', '-a', path.join(srcStage, 'apps', 'api'), path.join(opOut, 'apps', 'api')]);
  run(['cp', '-a', path.join(srcStage, 'packages'), path.join(opOut, 'packages')]);
  run([
    'cp',
    '-a',
    path.join(srcStage, 'tooling', 'typescript'),
    path.join(opOut, 'tooling', 'typescript'),
  ]);

  // Install standalone Prisma CLI so runtime runs migrations offline with Bun
  const prismaOut = path.join(workRoot, 'prisma-cli');
  if (
    !fs.existsSync(
      path.join(prismaOut, 'node_modules', 'prisma', 'build', 'index.js')
    )
  ) {
    fs.rmSync(prismaOut, { recursive: true, force: true });
    fs.mkdirSync(prismaOut, { recursive: true });
    fs.writeFileSync(
      path.join(prismaOut, 'package.json'),
      JSON.stringify({ name: 'prisma-cli', private: true }, null, 2)
    );
    run(['bun', 'add', '--exact', `prisma@${PRISMA_VERSION}`], {
      cwd: prismaOut,
    });
  }
}

function packRuntimeArchives(workRoot: string): void {
  // Packing each runtime component into a plain .tar.gz archive keeps runtime/
  // to 7 regular files (~4x smaller) while preserving every POSIX symlink and
  // exec bit on first launch in $ACDE_APP_DATA.
  fs.rmSync(OUT_DIR, { recursive: true, force: true });
  fs.mkdirSync(OUT_DIR, { recursive: true });

  const archives: Array<{ name: string; cwd: string; target: string }> = [
    { name: 'postgres.tar.gz', cwd: path.join(workRoot, 'services'), target: 'postgres' },
    { name: 'redis.tar.gz', cwd: path.join(workRoot, 'services'), target: 'redis' },
    { name: 'clickhouse.tar.gz', cwd: path.join(workRoot, 'services'), target: 'clickhouse' },
    { name: 'openpanel.tar.gz', cwd: workRoot, target: 'openpanel' },
    { name: 'dashboard.tar.gz', cwd: workRoot, target: 'dashboard' },
    { name: 'prisma-cli.tar.gz', cwd: workRoot, target: 'prisma-cli' },
  ];

  for (const arc of archives) {
    const dest = path.join(OUT_DIR, arc.name);
    run(['tar', '-czf', dest, '-C', arc.cwd, arc.target]);
  }
}

async function main() {
  if (process.env.SKIP_PREPARE_RUNTIME === '1') {
    console.log('[prepare-runtime] Skipped (SKIP_PREPARE_RUNTIME=1)');
    return;
  }
  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  if (
    process.env.FORCE_PREPARE_RUNTIME !== '1' &&
    fs.existsSync(manifestPath)
  ) {
    console.log(`[prepare-runtime] Runtime already prepared at ${OUT_DIR}`);
    return;
  }
  console.log(`[prepare-runtime] Building OpenPanel runtime into ${OUT_DIR}`);
  fs.mkdirSync(STAGE_DIR, { recursive: true });
  const workRoot = path.join(STAGE_DIR, 'assembled');
  fs.mkdirSync(workRoot, { recursive: true });

  try {
    await prepareServices(workRoot);
    prepareOpenPanelApps(workRoot);
    packRuntimeArchives(workRoot);

    const buildId = crypto.randomBytes(6).toString('hex');
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          buildId,
          format: 'tar.gz',
          builtAt: new Date().toISOString(),
          openpanelVersion: 'v3.32.0',
          postgres: '16.4.0',
          redis: '7.2.5',
          clickhouse: '26.1.3.52',
          archives: [
            { file: 'postgres.tar.gz', subdir: 'services' },
            { file: 'redis.tar.gz', subdir: 'services' },
            { file: 'clickhouse.tar.gz', subdir: 'services' },
            { file: 'openpanel.tar.gz', subdir: '' },
            { file: 'dashboard.tar.gz', subdir: '' },
            { file: 'prisma-cli.tar.gz', subdir: '' },
          ],
        },
        null,
        2
      )
    );
    console.log('[prepare-runtime] Complete!');
  } finally {
    fs.rmSync(STAGE_DIR, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('[prepare-runtime] Failed:', err);
  process.exit(1);
});
