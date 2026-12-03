import { recordTrackCapture } from './event-inspector';

export type SeedPreset = 'ecommerce' | 'saas' | 'custom';

export interface SeedDemoOptions {
  clientId: string;
  preset: SeedPreset;
  userCount: number;
  conversionRate: number; // 0.1 - 1.0
  customSteps?: string[];
}

export interface SeedDemoResult {
  preset: SeedPreset;
  steps: string[];
  usersCreated: number;
  eventsSent: number;
  stepCounts: Record<string, number>;
  sampleProfiles: Array<{ profileId: string; name: string; email: string; plan: string }>;
}

const PRESET_STEPS: Record<Exclude<SeedPreset, 'custom'>, string[]> = {
  ecommerce: ['view_product', 'add_to_cart', 'checkout_completed'],
  saas: ['landing_viewed', 'signup_started', 'workspace_created', 'subscription_activated'],
};

const FIRST_NAMES = [
  'Alice', 'Bob', 'Carol', 'David', 'Elena', 'Frank', 'Grace', 'Henry',
  'Iris', 'Jack', 'Kira', 'Leo', 'Mia', 'Noah', 'Olivia', 'Paul',
  'Quinn', 'Ruby', 'Sam', 'Tina',
];
const LAST_NAMES = [
  'Chen', 'Lin', 'Park', 'Wang', 'Zhang', 'Liu', 'Kim', 'Tanaka',
  'Smith', 'Miller', 'Brown', 'Davis', 'Wilson', 'Taylor', 'Clark',
];
const COMPANIES = [
  'Dopame Labs', 'Nebula AI', 'Acme Cloud', 'Vertex Studio',
  'Pulse Data', 'Orbit Systems', 'SignalWorks',
];
const PLANS = ['free', 'pro', 'team', 'enterprise'];
const PATHS = ['/pricing', '/features', '/products/pro', '/docs', '/checkout'];

export async function runDemoSeeder(
  opts: SeedDemoOptions,
  apiBaseUrl: string,
  publicOrigin: string
): Promise<SeedDemoResult> {
  const userCount = Math.min(Math.max(Math.round(opts.userCount || 8), 1), 50);
  const conversionRate = Math.min(Math.max(opts.conversionRate || 0.7, 0.1), 1.0);
  const steps =
    opts.preset === 'custom' && opts.customSteps && opts.customSteps.length >= 2
      ? opts.customSteps.map((s) => s.trim()).filter(Boolean)
      : PRESET_STEPS[opts.preset === 'saas' ? 'saas' : 'ecommerce'];

  const stepCounts: Record<string, number> = {};
  for (const st of steps) stepCounts[st] = 0;

  let eventsSent = 0;
  const sampleProfiles: SeedDemoResult['sampleProfiles'] = [];
  const batchTag = Date.now().toString(36).slice(-4);

  const send = async (
    userIdx: number,
    body: Record<string, unknown>,
    eventName: string,
    profileId: string
  ) => {
    const startedAt = performance.now();
    // Vary synthetic IP per user so OpenPanel resolves distinct visitor sessions
    const ipOctet = (userIdx % 200) + 10;
    const res = await fetch(`${apiBaseUrl}/track`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: publicOrigin,
        'openpanel-client-id': opts.clientId,
        'openpanel-sdk-name': 'dopame-seeder',
        'openpanel-sdk-version': '1.0.0',
        'x-forwarded-for': `203.0.113.${ipOctet}`,
        'user-agent': `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${120 + (userIdx % 10)}.0.0.0 Safari/537.36`,
      },
      body: JSON.stringify(body),
    });
    const durationMs = Math.round(performance.now() - startedAt);
    const respText = await res.text();
    let responseBody: unknown = respText;
    try {
      responseBody = JSON.parse(respText);
    } catch {
      // keep raw
    }
    recordTrackCapture({
      method: 'POST',
      path: '/track (seeder)',
      clientId: opts.clientId,
      origin: publicOrigin,
      eventType: String(body.type ?? 'track'),
      eventName,
      profileId,
      status: res.status,
      durationMs,
      requestBody: body,
      responseBody,
      error: res.ok ? undefined : respText.slice(0, 300),
    });
    if (!res.ok) {
      throw new Error(`Seeder /track failed (${res.status}): ${respText}`);
    }
    eventsSent += 1;
  };

  for (let i = 0; i < userCount; i++) {
    const firstName = FIRST_NAMES[i % FIRST_NAMES.length]!;
    const lastName = LAST_NAMES[(i * 3) % LAST_NAMES.length]!;
    const company = COMPANIES[i % COMPANIES.length]!;
    const plan = PLANS[i % PLANS.length]!;
    const profileId = `demo_${batchTag}_${String(i + 1).padStart(3, '0')}`;
    const email = `${firstName.toLowerCase()}.${lastName.toLowerCase()}.${batchTag}${i + 1}@demo.local`;

    if (sampleProfiles.length < 5) {
      sampleProfiles.push({
        profileId,
        name: `${firstName} ${lastName}`,
        email,
        plan,
      });
    }

    // 1. Identify user profile
    await send(
      i,
      {
        type: 'identify',
        payload: {
          profileId,
          firstName,
          lastName,
          email,
          properties: { plan, company, cohort: opts.preset, seededBy: 'dopame-studio' },
        },
      },
      'identify',
      profileId
    );

    // 2. Initial screen_view
    await send(
      i,
      {
        type: 'track',
        payload: {
          name: 'screen_view',
          profileId,
          properties: {
            __path: PATHS[i % PATHS.length],
            preset: opts.preset,
            plan,
          },
        },
      },
      'screen_view',
      profileId
    );

    // 3. Multi-step funnel progression using deterministic conversion curve
    for (let sIdx = 0; sIdx < steps.length; sIdx++) {
      const stepName = steps[sIdx]!;
      // Step 0 happens for 100% of users; subsequent steps drop deterministically by conversionRate
      const threshold = Math.round(userCount * conversionRate ** sIdx);
      if (i >= Math.max(1, threshold)) {
        break;
      }
      await send(
        i,
        {
          type: 'track',
          payload: {
            name: stepName,
            profileId,
            properties: {
              __path: `/${opts.preset}/${stepName}`,
              stepIndex: sIdx + 1,
              plan,
              preset: opts.preset,
            },
          },
        },
        stepName,
        profileId
      );
      stepCounts[stepName] = (stepCounts[stepName] ?? 0) + 1;
    }
  }

  return {
    preset: opts.preset,
    steps,
    usersCreated: userCount,
    eventsSent,
    stepCounts,
    sampleProfiles,
  };
}
