import {
  extractTrackSummary,
  recordTrackCapture,
} from './features/event-inspector';

export interface ActionContext {
  apiBaseUrl: string;
  publicOrigin: string;
  cookieHeader: string;
  getServiceStatus: () => Record<string, unknown>;
}

async function callTrpcQuery<T = unknown>(
  apiBaseUrl: string,
  procedure: string,
  input: unknown,
  cookieHeader: string
): Promise<T> {
  const url = new URL(`${apiBaseUrl}/trpc/${procedure}`);
  if (input !== undefined) {
    url.searchParams.set('input', JSON.stringify({ json: input }));
  }
  const res = await fetch(url.toString(), {
    headers: {
      accept: 'application/json',
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`tRPC ${procedure} failed (${res.status}): ${text}`);
  }
  const parsed = JSON.parse(text);
  return (parsed?.result?.data?.json ?? parsed?.result?.data ?? parsed) as T;
}

async function callTrpcMutation<T = unknown>(
  apiBaseUrl: string,
  procedure: string,
  input: unknown,
  cookieHeader: string
): Promise<T> {
  const res = await fetch(`${apiBaseUrl}/trpc/${procedure}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      ...(cookieHeader ? { cookie: cookieHeader } : {}),
    },
    body: JSON.stringify({ json: input }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`tRPC ${procedure} failed (${res.status}): ${text}`);
  }
  const parsed = JSON.parse(text);
  return (parsed?.result?.data?.json ?? parsed?.result?.data ?? parsed) as T;
}

interface OrgItem {
  id: string;
  name: string;
}

interface ProjectWithClients {
  id: string;
  name: string;
  domain?: string | null;
  organizationId: string;
  types?: string[];
  clients?: Array<{
    id: string;
    name: string;
    mode?: string;
    type?: string;
  }>;
}

export async function listUserProjects(ctx: ActionContext) {
  const organizations = await callTrpcQuery<OrgItem[]>(
    ctx.apiBaseUrl,
    'organization.list',
    undefined,
    ctx.cookieHeader
  );

  const projects: Array<{
    id: string;
    name: string;
    domain: string | null;
    organizationId: string;
    organizationName: string;
    clientId: string | null;
    clients: Array<{ id: string; name: string; mode?: string }>;
  }> = [];

  for (const org of organizations ?? []) {
    const list = await callTrpcQuery<ProjectWithClients[]>(
      ctx.apiBaseUrl,
      'project.list',
      { organizationId: org.id },
      ctx.cookieHeader
    );
    for (const proj of list ?? []) {
      const full = await callTrpcQuery<ProjectWithClients>(
        ctx.apiBaseUrl,
        'project.getProjectWithClients',
        { projectId: proj.id },
        ctx.cookieHeader
      ).catch(() => proj);

      const clients = (full?.clients ?? []).map((c) => ({
        id: c.id,
        name: c.name,
        mode: c.mode,
      }));
      const preferred =
        clients.find((c) => c.mode === 'write') ?? clients[0] ?? null;

      projects.push({
        id: proj.id,
        name: proj.name,
        domain: proj.domain ?? null,
        organizationId: org.id,
        organizationName: org.name,
        clientId: preferred?.id ?? null,
        clients,
      });
    }
  }

  return { organizations: organizations ?? [], projects };
}

async function resolveProject(
  ctx: ActionContext,
  projectId?: string
): Promise<{
  id: string;
  name: string;
  organizationId: string;
  clientId: string | null;
}> {
  const { projects } = await listUserProjects(ctx);
  if (projects.length === 0) {
    throw new Error('No projects found. Please sign in and create a project first.');
  }
  const match = projectId
    ? projects.find((p) => p.id === projectId)
    : projects[0];
  if (!match) {
    throw new Error(`Project not found: ${projectId}`);
  }
  return match;
}

export async function executeAction(
  name: string,
  args: Record<string, unknown>,
  ctx: ActionContext
): Promise<{ ok: true; output: unknown } | { error: { code: string; message: string } }> {
  try {
    switch (name) {
      case 'list_projects': {
        const data = await listUserProjects(ctx);
        return { ok: true, output: data };
      }

      case 'create_project': {
        const projectName =
          typeof args.name === 'string' ? args.name.trim() : '';
        if (projectName.length < 3) {
          return {
            error: {
              code: 'bad_args',
              message: 'Project name must be at least 3 characters',
            },
          };
        }
        const { organizations } = await listUserProjects(ctx);
        const orgId =
          typeof args.organizationId === 'string' && args.organizationId
            ? args.organizationId
            : organizations[0]?.id;
        const rawDomain =
          typeof args.domain === 'string' && args.domain.trim()
            ? args.domain.trim()
            : ctx.publicOrigin;
        const domain = /^https?:\/\//.test(rawDomain)
          ? rawDomain
          : `https://${rawDomain}`;
        const kind =
          args.type === 'app' || args.type === 'backend'
            ? args.type
            : 'website';

        const created = orgId
          ? await callTrpcMutation<{
              id: string;
              organizationId: string;
              clients?: Array<{ id: string }>;
            }>(
              ctx.apiBaseUrl,
              'project.create',
              {
                organizationId: orgId,
                project: projectName,
                domain,
                cors: [ctx.publicOrigin, new URL(domain).origin],
                website: kind === 'website',
                app: kind === 'app',
                backend: kind === 'backend',
              },
              ctx.cookieHeader
            )
          : await callTrpcMutation<{
              id: string;
              projectId?: string;
              organizationId: string;
              project?: { id: string; organizationId: string };
              client?: { id: string };
            }>(
              ctx.apiBaseUrl,
              'onboarding.project',
              {
                organization:
                  typeof args.organization === 'string' && args.organization.trim()
                    ? args.organization.trim()
                    : 'My Workspace',
                project: projectName,
                domain,
                cors: [ctx.publicOrigin, new URL(domain).origin],
                website: kind === 'website',
                app: kind === 'app',
                backend: kind === 'backend',
              },
              ctx.cookieHeader
            ).then((r) => ({
              id: r.projectId ?? r.project?.id ?? r.id,
              organizationId: r.organizationId ?? r.project?.organizationId ?? '',
              clients: r.client
                ? [r.client]
                : r.projectId
                  ? [{ id: r.id }]
                  : [],
            }));

        const resolvedOrgId = created.organizationId || orgId || '';
        const full = await callTrpcQuery<ProjectWithClients>(
          ctx.apiBaseUrl,
          'project.getProjectWithClients',
          { projectId: created.id },
          ctx.cookieHeader
        ).catch(() => null);
        const clientId = full?.clients?.[0]?.id ?? created.clients?.[0]?.id ?? '';

        return {
          ok: true,
          output: {
            projectId: created.id,
            organizationId: resolvedOrgId,
            clientId,
            dashboardPath: `/${resolvedOrgId}/${created.id}`,
          },
        };
      }

      case 'track_test_event': {
        let clientId =
          typeof args.clientId === 'string' ? args.clientId.trim() : '';
        if (!clientId) {
          const proj = await resolveProject(
            ctx,
            typeof args.projectId === 'string' ? args.projectId : undefined
          );
          if (!proj.clientId) {
            return {
              error: {
                code: 'missing_client',
                message: 'Project has no clientId configured',
              },
            };
          }
          clientId = proj.clientId;
        }

        const eventType = args.type === 'identify' ? 'identify' : 'track';
        let body: Record<string, unknown>;
        if (eventType === 'identify') {
          const profileId =
            typeof args.profileId === 'string' && args.profileId.trim()
              ? args.profileId.trim()
              : `user_${Date.now()}`;
          body = {
            type: 'identify',
            payload: {
              profileId,
              ...(typeof args.firstName === 'string'
                ? { firstName: args.firstName }
                : {}),
              ...(typeof args.lastName === 'string'
                ? { lastName: args.lastName }
                : {}),
              ...(typeof args.email === 'string' ? { email: args.email } : {}),
              properties:
                args.properties && typeof args.properties === 'object'
                  ? args.properties
                  : {},
            },
          };
        } else {
          const eventName =
            typeof args.name === 'string' && args.name.trim()
              ? args.name.trim()
              : 'screen_view';
          const props =
            args.properties && typeof args.properties === 'object'
              ? { ...(args.properties as Record<string, unknown>) }
              : {};
          if (!props.__path) {
            props.__path = '/testbed';
          }
          body = {
            type: 'track',
            payload: {
              name: eventName,
              ...(typeof args.profileId === 'string' && args.profileId.trim()
                ? { profileId: args.profileId.trim() }
                : {}),
              properties: props,
            },
          };
        }

        const startedAt = performance.now();
        const trackRes = await fetch(`${ctx.apiBaseUrl}/track`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ctx.publicOrigin,
            'openpanel-client-id': clientId,
            'openpanel-sdk-name': 'dopame-action',
            'openpanel-sdk-version': '1.0.0',
            'user-agent':
              'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
          },
          body: JSON.stringify(body),
        });
        const durationMs = Math.round(performance.now() - startedAt);
        const respText = await trackRes.text();
        let resJson: Record<string, unknown> = {};
        try {
          resJson = JSON.parse(respText);
        } catch {
          resJson = {};
        }
        const summary = extractTrackSummary(body);
        recordTrackCapture({
          method: 'POST',
          path: '/track (action)',
          clientId,
          origin: ctx.publicOrigin,
          eventType: summary.eventType,
          eventName: summary.eventName,
          profileId: summary.profileId,
          status: trackRes.status,
          durationMs,
          requestBody: body,
          responseBody: Object.keys(resJson).length > 0 ? resJson : respText,
          error: trackRes.ok ? undefined : respText.slice(0, 300),
        });
        if (!trackRes.ok) {
          return {
            error: {
              code: 'track_failed',
              message: respText || JSON.stringify(resJson),
            },
          };
        }
        return {
          ok: true,
          output: {
            status: trackRes.status,
            deviceId: typeof resJson.deviceId === 'string' ? resJson.deviceId : '',
            sessionId: typeof resJson.sessionId === 'string' ? resJson.sessionId : '',
          },
        };
      }

      case 'get_realtime_stats': {
        const proj = await resolveProject(
          ctx,
          typeof args.projectId === 'string' ? args.projectId : undefined
        );
        const [onlineCount, eventPage, activeSessions, recentSessions] =
          await Promise.all([
            callTrpcQuery<number>(
              ctx.apiBaseUrl,
              'realtime.onlineCount',
              { projectId: proj.id },
              ctx.cookieHeader
            ).catch(() => 0),
            callTrpcQuery<{ data?: unknown[] } | unknown[]>(
              ctx.apiBaseUrl,
              'event.events',
              { projectId: proj.id, filters: [] },
              ctx.cookieHeader
            ).catch(() => ({ data: [] })),
            callTrpcQuery<unknown[]>(
              ctx.apiBaseUrl,
              'realtime.activeSessions',
              { projectId: proj.id },
              ctx.cookieHeader
            ).catch(() => []),
            callTrpcQuery<unknown[]>(
              ctx.apiBaseUrl,
              'realtime.recentSessions',
              { projectId: proj.id },
              ctx.cookieHeader
            ).catch(() => []),
          ]);
        const eventsList = Array.isArray(eventPage)
          ? eventPage
          : Array.isArray(eventPage?.data)
            ? eventPage.data
            : [];
        return {
          ok: true,
          output: {
            projectId: proj.id,
            onlineCount: Number(onlineCount ?? 0) || 0,
            recentEvents: eventsList.slice(0, 20),
            activeSessions: Array.isArray(activeSessions) ? activeSessions : [],
            recentSessions: Array.isArray(recentSessions) ? recentSessions : [],
          },
        };
      }

      case 'create_funnel_report': {
        const reportName =
          typeof args.name === 'string' && args.name.trim()
            ? args.name.trim()
            : 'Two-Step Funnel';
        const steps = Array.isArray(args.steps)
          ? args.steps.filter((s): s is string => typeof s === 'string' && Boolean(s.trim()))
          : [];
        if (steps.length < 2) {
          return {
            error: {
              code: 'bad_args',
              message: 'Funnel requires at least 2 step event names in `steps`',
            },
          };
        }
        const proj = await resolveProject(
          ctx,
          typeof args.projectId === 'string' ? args.projectId : undefined
        );
        const range = typeof args.range === 'string' && args.range ? args.range : '7d';

        // Ensure a dashboard exists for the project
        let dashboards = await callTrpcQuery<Array<{ id: string; name: string }>>(
          ctx.apiBaseUrl,
          'dashboard.list',
          { projectId: proj.id },
          ctx.cookieHeader
        );
        let dashboardId = dashboards?.[0]?.id;
        if (!dashboardId) {
          const createdDash = await callTrpcMutation<{ id: string }>(
            ctx.apiBaseUrl,
            'dashboard.create',
            { name: 'Default Dashboard', projectId: proj.id },
            ctx.cookieHeader
          );
          dashboardId = createdDash.id;
        }

        const reportPayload = {
          name: reportName,
          chartType: 'funnel',
          interval: 'day',
          range,
          breakdowns: [],
          previous: false,
          metric: 'sum',
          lineType: 'monotone',
          options: {
            type: 'funnel',
            funnelWindow: 86_400,
          },
          series: steps.map((stepName) => ({
            type: 'event',
            name: stepName,
            segment: 'user',
            filters: [],
          })),
        };

        const saved = await callTrpcMutation<{ id: string }>(
          ctx.apiBaseUrl,
          'report.create',
          {
            dashboardId,
            report: reportPayload,
          },
          ctx.cookieHeader
        );

        // Compute live funnel step counts to return directly to the caller
        let funnelSummary: Array<{ step: string; count: number; percent: number }> = [];
        try {
          const funnelData = await callTrpcQuery<{
            current?: Array<{
              steps?: Array<{ event?: { name?: string }; count?: number; percent?: number }>;
            }>;
          }>(
            ctx.apiBaseUrl,
            'chart.funnel',
            { ...reportPayload, projectId: proj.id },
            ctx.cookieHeader
          );
          const primary = funnelData?.current?.[0]?.steps ?? [];
          funnelSummary = primary.map((s, idx) => ({
            step: s.event?.name ?? steps[idx] ?? `Step ${idx + 1}`,
            count: Number(s.count ?? 0),
            percent: Number(s.percent ?? 0),
          }));
        } catch {
          funnelSummary = [];
        }

        return {
          ok: true,
          output: {
            reportId: saved.id,
            dashboardId,
            projectId: proj.id,
            reportPath: `/${proj.organizationId}/${proj.id}/reports/${saved.id}`,
            steps,
            funnelSummary,
          },
        };
      }

      case 'get_user_profile': {
        const proj = await resolveProject(
          ctx,
          typeof args.projectId === 'string' ? args.projectId : undefined
        );
        const profileId =
          typeof args.profileId === 'string' ? args.profileId.trim() : '';
        if (profileId) {
          const [profile, metrics, activity] = await Promise.all([
            callTrpcQuery<Record<string, unknown> | null>(
              ctx.apiBaseUrl,
              'profile.byId',
              { projectId: proj.id, profileId },
              ctx.cookieHeader
            ),
            callTrpcQuery<Record<string, unknown> | null>(
              ctx.apiBaseUrl,
              'profile.metrics',
              { projectId: proj.id, profileId },
              ctx.cookieHeader
            ).catch(() => null),
            callTrpcQuery<unknown>(
              ctx.apiBaseUrl,
              'profile.activity',
              { projectId: proj.id, profileId },
              ctx.cookieHeader
            ).catch(() => null),
          ]);
          return {
            ok: true,
            output: {
              projectId: proj.id,
              profile: profile ?? {},
              profiles: profile ? [profile] : [],
              metrics,
              activity,
              profilePath: `/${proj.organizationId}/${proj.id}/profiles/${encodeURIComponent(profileId)}`,
            },
          };
        }

        const list = await callTrpcQuery<{ data?: unknown[] } | unknown[]>(
          ctx.apiBaseUrl,
          'profile.list',
          { projectId: proj.id, isExternal: true, take: 50, range: '3m', filters: [] },
          ctx.cookieHeader
        );
        const profiles = Array.isArray(list) ? list : (list?.data ?? []);
        return {
          ok: true,
          output: {
            projectId: proj.id,
            profile: {},
            profiles,
            profilePath: `/${proj.organizationId}/${proj.id}/profiles/identified`,
          },
        };
      }

      default:
        return {
          error: {
            code: 'unknown_action',
            message: `Unknown action: ${name}`,
          },
        };
    }
  } catch (err) {
    return {
      error: {
        code: 'action_failed',
        message: err instanceof Error ? err.message : String(err),
      },
    };
  }
}

export async function exportProjectSnapshot(
  ctx: ActionContext,
  projectId?: string
) {
  const proj = await resolveProject(ctx, projectId);
  const [realtime, profiles] = await Promise.all([
    executeAction('get_realtime_stats', { projectId: proj.id }, ctx),
    executeAction('get_user_profile', { projectId: proj.id }, ctx),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    project: proj,
    services: ctx.getServiceStatus(),
    realtime: 'ok' in realtime ? realtime.output : realtime.error,
    profiles: 'ok' in profiles ? profiles.output : profiles.error,
  };
}
