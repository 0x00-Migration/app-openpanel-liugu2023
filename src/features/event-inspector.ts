export interface CapturedTrackEvent {
  id: string;
  timestamp: string;
  method: string;
  path: string;
  clientId: string;
  origin: string;
  eventType: string;
  eventName: string;
  profileId: string;
  status: number;
  durationMs: number;
  requestBody: unknown;
  responseBody: unknown;
  error?: string;
}

const MAX_CAPTURES = 200;
const captures: CapturedTrackEvent[] = [];
let seq = 0;

export function recordTrackCapture(
  entry: Omit<CapturedTrackEvent, 'id' | 'timestamp'>
): CapturedTrackEvent {
  seq += 1;
  const item: CapturedTrackEvent = {
    id: `cap_${Date.now()}_${seq}`,
    timestamp: new Date().toISOString(),
    ...entry,
  };
  captures.unshift(item);
  if (captures.length > MAX_CAPTURES) {
    captures.length = MAX_CAPTURES;
  }
  return item;
}

export function listTrackCaptures(opts?: {
  status?: 'ok' | 'error';
  search?: string;
  limit?: number;
}): CapturedTrackEvent[] {
  const limit = Math.min(Math.max(opts?.limit ?? 100, 1), MAX_CAPTURES);
  const q = (opts?.search ?? '').trim().toLowerCase();
  return captures
    .filter((c) => {
      if (opts?.status === 'ok' && (c.status < 200 || c.status >= 300)) {
        return false;
      }
      if (opts?.status === 'error' && c.status >= 200 && c.status < 300) {
        return false;
      }
      if (q) {
        const hay = `${c.eventType} ${c.eventName} ${c.clientId} ${c.profileId} ${c.path}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    })
    .slice(0, limit);
}

export function clearTrackCaptures(): { cleared: number } {
  const cleared = captures.length;
  captures.length = 0;
  return { cleared };
}

export async function replayTrackCapture(
  id: string,
  apiBaseUrl: string,
  publicOrigin: string
): Promise<CapturedTrackEvent> {
  const orig = captures.find((c) => c.id === id);
  if (!orig) {
    throw new Error(`Captured event not found: ${id}`);
  }
  const startedAt = performance.now();
  const bodyStr =
    typeof orig.requestBody === 'string'
      ? orig.requestBody
      : JSON.stringify(orig.requestBody ?? {});
  const res = await fetch(`${apiBaseUrl}/track`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: orig.origin || publicOrigin,
      ...(orig.clientId ? { 'openpanel-client-id': orig.clientId } : {}),
      'openpanel-sdk-name': 'dopame-replay',
      'openpanel-sdk-version': '1.0.0',
      'user-agent':
        'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
    },
    body: bodyStr,
  });
  const durationMs = Math.round(performance.now() - startedAt);
  const respText = await res.text();
  let responseBody: unknown = respText;
  try {
    responseBody = JSON.parse(respText);
  } catch {
    // keep raw text
  }
  return recordTrackCapture({
    method: 'POST',
    path: '/track (replay)',
    clientId: orig.clientId,
    origin: orig.origin || publicOrigin,
    eventType: orig.eventType,
    eventName: orig.eventName,
    profileId: orig.profileId,
    status: res.status,
    durationMs,
    requestBody: orig.requestBody,
    responseBody,
    error: res.ok ? undefined : respText.slice(0, 300),
  });
}

export function extractTrackSummary(rawBody: unknown): {
  eventType: string;
  eventName: string;
  profileId: string;
} {
  if (!rawBody || typeof rawBody !== 'object') {
    return { eventType: 'unknown', eventName: '', profileId: '' };
  }
  const obj = rawBody as Record<string, unknown>;
  const eventType = typeof obj.type === 'string' ? obj.type : 'unknown';
  const payload =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : {};
  const eventName =
    typeof payload.name === 'string'
      ? payload.name
      : eventType === 'identify'
        ? 'identify'
        : eventType;
  const profileId =
    typeof payload.profileId === 'string' || typeof payload.profileId === 'number'
      ? String(payload.profileId)
      : '';
  return { eventType, eventName, profileId };
}
