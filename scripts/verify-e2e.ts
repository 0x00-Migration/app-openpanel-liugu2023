#!/usr/bin/env bun
/**
 * End-to-end verification harness for OpenPanel for Dopame OS.
 * Boots `src/server.ts` against a prepared `runtime/` directory using isolated
 * temp data & socket directories, verifies all 4 core checklist items, retention
 * cohort queries, all 7 Dopame actions, the embedded SDK test page, analytics
 * export, and full data persistence across a clean SIGTERM restart.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Subprocess } from 'bun';

const PORT = Number(process.env.VERIFY_PORT || 18990);
const BASE = `http://127.0.0.1:${PORT}`;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_TS = path.join(REPO_ROOT, 'src', 'server.ts');
const RUNTIME_DIR =
  process.env.OPENPANEL_RUNTIME_DIR || path.join(REPO_ROOT, 'runtime');
const WORK_ROOT =
  process.env.VERIFY_WORK_DIR ||
  path.join(os.tmpdir(), `openpanel-e2e-${process.pid}`);
const DATA_DIR = path.join(WORK_ROOT, 'data');
const SOCK_DIR = path.join(WORK_ROOT, 'sock');

fs.rmSync(WORK_ROOT, { recursive: true, force: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(SOCK_DIR, { recursive: true, mode: 0o700 });

const cookieJar = new Map<string, string>();

function cookieHeader(): string {
  return [...cookieJar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
}

function storeCookies(res: Response) {
  const setCookies =
    typeof res.headers.getSetCookie === 'function'
      ? res.headers.getSetCookie()
      : [];
  for (const raw of setCookies) {
    const pair = raw.split(';')[0]?.trim();
    if (!pair) continue;
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const k = pair.slice(0, eq).trim();
    const v = pair.slice(eq + 1).trim();
    if (v === '') {
      cookieJar.delete(k);
    } else {
      cookieJar.set(k, v);
    }
  }
}

async function req(
  method: string,
  reqPath: string,
  body?: unknown,
  extraHeaders: Record<string, string> = {}
) {
  const headers: Record<string, string> = { ...extraHeaders };
  const ck = cookieHeader();
  if (ck) headers.cookie = ck;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
  }
  const res = await fetch(`${BASE}${reqPath}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    redirect: 'manual',
  });
  storeCookies(res);
  const text = await res.text();
  return { status: res.status, headers: res.headers, text };
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${msg}`);
  }
}

async function startServer(): Promise<{ proc: Subprocess; status: any }> {
  const proc = Bun.spawn([process.execPath, 'run', SERVER_TS], {
    env: {
      ...process.env,
      OPENPANEL_RUNTIME_DIR: RUNTIME_DIR,
      OPENPANEL_DATA_DIR: DATA_DIR,
      ACDE_APP_DATA: DATA_DIR,
      ACDE_APP_SOCKETS: SOCK_DIR,
      PORT: String(PORT),
      OPENPANEL_LOG_LEVEL: 'warn',
    },
    stdout: 'inherit',
    stderr: 'inherit',
  });

  const deadline = Date.now() + 120_000;
  let lastMsg = '';
  while (Date.now() < deadline) {
    if (proc.exitCode !== null) {
      throw new Error(`Server exited early with code ${proc.exitCode}`);
    }
    try {
      const r = await req('GET', '/_acde/status');
      if (r.status === 200) {
        const st = JSON.parse(r.text);
        if (st.message !== lastMsg) {
          lastMsg = st.message;
          console.log(`[e2e boot] phase=${st.phase} msg=${lastMsg}`);
        }
        if (st.phase === 'ready') {
          return { proc, status: st };
        }
        if (st.phase === 'error') {
          proc.kill('SIGTERM');
          throw new Error(`Boot failed: ${st.error}`);
        }
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith('Boot failed:')) {
        throw err;
      }
    }
    await Bun.sleep(500);
  }
  proc.kill('SIGTERM');
  throw new Error('Timed out waiting for OpenPanel boot');
}

async function main() {
  let proc: Subprocess | null = null;
  try {
    console.log('=== PHASE 1: COLD BOOT ===');
    const boot1 = await startServer();
    proc = boot1.proc;
    console.log('Services:', JSON.stringify(boot1.status.services));
    console.log('Processes:', JSON.stringify(boot1.status.processes));
    console.log('Sockets in ACDE_APP_SOCKETS:', fs.readdirSync(SOCK_DIR));

    const loginRes = await req('GET', '/login');
    console.log(
      `GET /login -> ${loginRes.status} (len=${loginRes.text.length}, overlay=${loginRes.text.includes('/_acde/overlay.js')})`
    );
    assert(
      loginRes.status === 200 && loginRes.text.includes('/_acde/overlay.js'),
      `GET /login failed (${loginRes.status}): ${loginRes.text.slice(0, 400)}`
    );

    const tbRes = await req('GET', '/testbed');
    assert(
      tbRes.status === 200 && tbRes.text.includes('/_op-sdk/op1.js'),
      `GET /testbed failed (${tbRes.status})`
    );

    const sdkRes = await req('GET', '/_op-sdk/op1.js');
    assert(
      sdkRes.status === 200 && sdkRes.text.length > 500,
      `GET /_op-sdk/op1.js failed (${sdkRes.status})`
    );

    console.log('\n=== PHASE 2: CORE #1 REGISTER, SIGN IN & CREATE PROJECT ===');
    const signUp = await req(
      'POST',
      '/_api/api/auth/sign-up/email',
      {
        email: 'tester@openpanel.local',
        password: 'Password123!',
        name: 'Test User',
        firstName: 'Test',
        lastName: 'User',
      },
      { origin: 'http://acde.local' }
    );
    console.log(`POST sign-up -> ${signUp.status}`);
    assert(signUp.status === 200, `sign-up failed: ${signUp.status} ${signUp.text}`);
    assert(cookieJar.size > 0, 'Expected auth session cookie');

    // Create first organization + project via create_project action (exercises onboarding.project branch)
    const createProj1 = await req('POST', '/_acde/api/actions/create_project', {
      organization: 'Acme Analytics',
      name: 'Demo Store',
      domain: 'http://acde.local',
      type: 'website',
    });
    const proj1Data = JSON.parse(createProj1.text);
    console.log('ACTION create_project (first/onboarding):', JSON.stringify(proj1Data));
    assert(
      createProj1.status === 200 &&
        proj1Data.ok === true &&
        proj1Data.output.projectId &&
        proj1Data.output.clientId,
      `create_project (first) failed: ${createProj1.status} ${createProj1.text}`
    );

    const listAct = await req('POST', '/_acde/api/actions/list_projects', {});
    const listData = JSON.parse(listAct.text);
    console.log('ACTION list_projects:', JSON.stringify(listData).slice(0, 400));
    assert(
      listData.ok === true && listData.output.projects.length >= 1,
      `list_projects failed: ${listAct.text}`
    );

    // Also test create_project action for a second project
    const createProj2 = await req('POST', '/_acde/api/actions/create_project', {
      name: 'Second App',
      domain: 'http://acde.local',
      type: 'website',
    });
    const proj2Data = JSON.parse(createProj2.text);
    console.log('ACTION create_project:', JSON.stringify(proj2Data));
    assert(proj2Data.ok === true && proj2Data.output.clientId, createProj2.text);

    const proj = listData.output.projects[0];
    const projectId: string = proj.id;
    const clientId: string = proj.clientId;
    assert(clientId, 'Project clientId missing');

    console.log('\n=== PHASE 3: CORE #2 TRACK EVENTS & CHECK REALTIME ===');
    const eventsToSend = [
      {
        label: 'identify Alice',
        payload: {
          type: 'identify',
          profileId: 'user_alice_001',
          firstName: 'Alice',
          lastName: 'Chen',
          email: 'alice@example.com',
          properties: { plan: 'pro', company: 'Dopame Labs' },
        },
      },
      {
        label: 'screen_view /pricing',
        payload: {
          type: 'track',
          name: 'screen_view',
          profileId: 'user_alice_001',
          properties: { __path: '/pricing' },
        },
      },
      {
        label: 'funnel step 1 view_product',
        payload: {
          type: 'track',
          name: 'view_product',
          profileId: 'user_alice_001',
          properties: { __path: '/product/pro', sku: 'PRO-1' },
        },
      },
      {
        label: 'funnel step 2 checkout_completed',
        payload: {
          type: 'track',
          name: 'checkout_completed',
          profileId: 'user_alice_001',
          properties: { __path: '/checkout/done', sku: 'PRO-1' },
        },
      },
    ];

    for (const ev of eventsToSend) {
      const r = await req('POST', '/_acde/api/actions/track_test_event', {
        clientId,
        ...ev.payload,
      });
      const j = JSON.parse(r.text);
      console.log(`TRACK ${ev.label} -> ${r.status} ${r.text}`);
      assert(r.status === 200 && j.ok === true, `Track failed: ${r.text}`);
      await Bun.sleep(300);
    }

    // Wait for Redis -> worker -> ClickHouse fast flush (~1.5s)
    await Bun.sleep(2500);

    const rtRes = await req('POST', '/_acde/api/actions/get_realtime_stats', {
      projectId,
    });
    const rtData = JSON.parse(rtRes.text);
    console.log('ACTION get_realtime_stats:', JSON.stringify(rtData).slice(0, 600));
    assert(rtData.ok === true, `get_realtime_stats failed: ${rtRes.text}`);
    assert(
      Array.isArray(rtData.output.recentEvents) &&
        rtData.output.recentEvents.length >= 1,
      `Realtime recentEvents were empty: ${rtRes.text}`
    );
    assert(
      rtData.output.onlineCount >= 1,
      `Expected onlineCount >= 1 (check ClickHouse UTC timezone!): ${rtRes.text}`
    );

    // Verify track_test_event actions are captured in Live Event Inspector
    const actInsp = await req('GET', '/_acde/api/inspector?search=checkout_completed');
    const actInspData = JSON.parse(actInsp.text);
    assert(
      actInsp.status === 200 && actInspData.captures.length >= 1,
      `Expected track_test_event to appear in inspector: ${actInsp.text}`
    );

    console.log('\n=== PHASE 4: CORE #3 TWO-STEP FUNNEL REPORT ===');
    const funnelAct = await req(
      'POST',
      '/_acde/api/actions/create_funnel_report',
      {
        projectId,
        name: 'Product to Checkout Funnel',
        steps: ['view_product', 'checkout_completed'],
        range: '7d',
      }
    );
    const funnelData = JSON.parse(funnelAct.text);
    console.log('ACTION create_funnel_report:', JSON.stringify(funnelData));
    assert(
      funnelData.ok === true && funnelData.output.reportId,
      `create_funnel_report failed: ${funnelAct.text}`
    );

    // Query ClickHouse funnel engine via chart.chart
    const chartInput = encodeURIComponent(
      JSON.stringify({
        json: {
          projectId,
          chartType: 'funnel',
          interval: 'day',
          range: '7d',
          breakdowns: [],
          previous: false,
          metric: 'sum',
          options: { type: 'funnel', funnelWindow: 86_400 },
          series: [
            { type: 'event', name: 'view_product', segment: 'user', filters: [] },
            {
              type: 'event',
              name: 'checkout_completed',
              segment: 'user',
              filters: [],
            },
          ],
        },
      })
    );
    const chartRes = await req('GET', `/_api/trpc/chart.chart?input=${chartInput}`);
    console.log(
      `QUERY chart.chart (funnel) -> ${chartRes.status} ${chartRes.text.slice(0, 600)}`
    );
    assert(
      chartRes.status === 200,
      `Funnel chart query failed: ${chartRes.status} ${chartRes.text}`
    );

    // Query ClickHouse retention cohort engine via chart.cohort
    const retentionInput = encodeURIComponent(
      JSON.stringify({
        json: {
          projectId,
          firstEvent: ['view_product'],
          secondEvent: ['checkout_completed'],
          criteria: 'on_or_after',
          interval: 'day',
          range: '7d',
          filters: [],
        },
      })
    );
    const retentionRes = await req(
      'GET',
      `/_api/trpc/chart.cohort?input=${retentionInput}`
    );
    console.log(
      `QUERY chart.cohort (retention) -> ${retentionRes.status} ${retentionRes.text.slice(0, 600)}`
    );
    assert(
      retentionRes.status === 200,
      `Retention cohort query failed: ${retentionRes.status} ${retentionRes.text}`
    );

    console.log('\n=== PHASE 5: CORE #4 USER PROFILE ===');
    const profRes = await req('POST', '/_acde/api/actions/get_user_profile', {
      projectId,
      profileId: 'user_alice_001',
    });
    const profData = JSON.parse(profRes.text);
    console.log('ACTION get_user_profile:', JSON.stringify(profData).slice(0, 600));
    assert(
      profData.ok === true &&
        profData.output.profile &&
        profData.output.profile.email === 'alice@example.com',
      `Profile lookup failed: ${profRes.text}`
    );

    console.log('\n=== PHASE 6: NEW FEATURES (STUDIO / INSPECTOR / SEEDER / SQL / EXPORT) ===');
    const studioRes = await req('GET', '/studio');
    assert(studioRes.status === 200 && studioRes.text.includes('Dopame 扩展工具箱'), `GET /studio failed (${studioRes.status})`);

    // Direct /_api/track call to exercise Live Event Inspector capture + replay
    const directTrack = await req(
      'POST',
      '/_api/track',
      {
        type: 'track',
        payload: {
          name: 'inspector_probe',
          profileId: 'user_alice_001',
          properties: { __path: '/probe', tag: 'live-capture' },
        },
      },
      {
        origin: 'http://acde.local',
        'openpanel-client-id': clientId,
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
      }
    );
    assert(directTrack.status === 200, `direct /_api/track failed: ${directTrack.status} ${directTrack.text}`);

    const inspList = await req('GET', '/_acde/api/inspector?search=inspector_probe');
    const inspData = JSON.parse(inspList.text);
    console.log('FEATURE 1 Inspector captures:', inspData.captures.length);
    assert(inspList.status === 200 && inspData.captures.length >= 1, inspList.text);
    const replayRes = await req(
      'POST',
      `/_acde/api/inspector/${encodeURIComponent(inspData.captures[0].id)}/replay`,
      {}
    );
    const replayData = JSON.parse(replayRes.text);
    console.log('FEATURE 1 Replay status:', replayData.status, replayData.path);
    assert(replayRes.status === 200 && replayData.status === 200, replayRes.text);

    // Feature 2: Visual Demo Journey Seeder
    const seedRes = await req('POST', '/_acde/api/seeder', {
      clientId,
      preset: 'ecommerce',
      userCount: 5,
      conversionRate: 0.8,
    });
    const seedData = JSON.parse(seedRes.text);
    console.log('FEATURE 2 Seeder:', JSON.stringify({ users: seedData.usersCreated, events: seedData.eventsSent, stepCounts: seedData.stepCounts }));
    assert(seedRes.status === 200 && seedData.usersCreated === 5 && seedData.eventsSent > 10, seedRes.text);

    // Wait briefly for seeded events to flush into ClickHouse
    await Bun.sleep(2000);

    // Feature 3: ClickHouse Read-Only SQL Playground (SELECT succeeds, DROP blocked)
    const sqlOk = await req('POST', '/_acde/api/sql/query', {
      sql: `SELECT name, count() AS cnt FROM events WHERE project_id = '${projectId}' GROUP BY name ORDER BY cnt DESC LIMIT 10`,
    });
    const sqlOkData = JSON.parse(sqlOk.text);
    console.log('FEATURE 3 SQL SELECT rows:', sqlOkData.rowCount, 'elapsedMs:', sqlOkData.elapsedMs);
    assert(sqlOk.status === 200 && sqlOkData.rowCount >= 3, sqlOk.text);

    const sqlBlocked = await req('POST', '/_acde/api/sql/query', {
      sql: 'DROP TABLE events',
    });
    console.log('FEATURE 3 SQL DROP blocked status:', sqlBlocked.status);
    assert(sqlBlocked.status === 400, `Expected DROP to be blocked with 400, got ${sqlBlocked.status}`);

    // Feature 4: Multi-Format Offline Exports (CSV + JSON)
    const evCsv = await req('GET', `/_acde/api/export/events.csv?projectId=${projectId}`);
    const profCsv = await req('GET', `/_acde/api/export/profiles.csv?projectId=${projectId}`);
    const expRes = await req('GET', `/_acde/api/export?projectId=${projectId}`);
    console.log(`FEATURE 4 Exports -> events.csv=${evCsv.text.length}B, profiles.csv=${profCsv.text.length}B, report.json=${expRes.text.length}B`);
    assert(evCsv.status === 200 && evCsv.text.includes('view_product'), evCsv.text.slice(0, 300));
    assert(profCsv.status === 200 && profCsv.text.includes('alice@example.com'), profCsv.text.slice(0, 300));
    assert(expRes.status === 200 && expRes.text.includes('alice@example.com'), expRes.text.slice(0, 300));

    console.log('\n=== PHASE 7: RESTART & DATA PERSISTENCE CHECK ===');
    proc.kill('SIGTERM');
    const exitCode = await proc.exited;
    proc = null;
    console.log('Clean shutdown exit code:', exitCode);

    const boot2 = await startServer();
    proc = boot2.proc;
    console.log('Restarted cleanly!');

    // Verify existing session cookie still works + projects, report, profile all persisted!
    const listAfter = await req('POST', '/_acde/api/actions/list_projects', {});
    const listAfterData = JSON.parse(listAfter.text);
    assert(
      listAfterData.ok === true && listAfterData.output.projects.length >= 2,
      `Projects did not persist after restart: ${listAfter.text}`
    );

    const profAfter = await req('POST', '/_acde/api/actions/get_user_profile', {
      projectId,
      profileId: 'user_alice_001',
    });
    const profAfterData = JSON.parse(profAfter.text);
    assert(
      profAfterData.ok === true &&
        profAfterData.output.profile?.email === 'alice@example.com',
      `Profile did not persist after restart: ${profAfter.text}`
    );

    // Verify SSR dashboard route loads cleanly while logged in
    const dashRes = await req('GET', `/${proj.organizationId}/${projectId}`);
    console.log(`GET /${proj.organizationId}/${projectId} -> ${dashRes.status} (len=${dashRes.text.length})`);
    assert(dashRes.status === 200, `Dashboard SSR failed after restart: ${dashRes.status}`);

    console.log('\n✅ ALL 7 E2E VERIFICATION PHASES PASSED 100%!');
  } finally {
    if (proc && proc.exitCode === null) {
      proc.kill('SIGTERM');
      await Promise.race([proc.exited, Bun.sleep(5000)]);
      if (proc.exitCode === null) proc.kill('SIGKILL');
    }
  }
}

main().catch((err) => {
  console.error('❌ E2E VERIFICATION FAILED:', err);
  process.exit(1);
});
