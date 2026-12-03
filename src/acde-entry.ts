/**
 * Pure acde 2.0 backend entry (`backend.entry` in `acde.config.jsonc`).
 * Imports ONLY `acde:backend` (zero `node:*`, `bun:*`, or npm imports).
 * Spawns the bundled Linux x86_64 `runtime/bun` native worker running
 * `runtime/supervisor.js --stdio-bridge` and multiplexes HTTP requests/responses
 * over framed stdio.
 */

import { info, signal, spawnWorker } from 'acde:backend';

interface AcdeWorker {
  readonly pid: number;
  readonly exited: Promise<{ code: number | null; signal: string | null }>;
  write(bytes: Uint8Array): Promise<void>;
  closeStdin(): Promise<void>;
  terminate(): void;
}

interface PendingReq {
  resolve: (res: Response) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const FRAME_PREFIX = '\x1eACDE_RES:';
const REQUEST_TIMEOUT_MS = 120_000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

const bunUrl = new URL('../runtime/bun', import.meta.url);
const supervisorPath = decodeURIComponent(
  new URL('../runtime/supervisor.js', import.meta.url).pathname
);
const runtimeDir = decodeURIComponent(
  new URL('../runtime', import.meta.url).pathname
);

let worker: AcdeWorker | null = null;
let stdoutBuf = '';
let nextReqId = 0;
let shuttingDown = false;
const pending = new Map<number, PendingReq>();

function bytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return '';
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function rejectAllPending(reason: string): void {
  for (const [id, entry] of pending) {
    clearTimeout(entry.timer);
    entry.reject(new Error(reason));
    pending.delete(id);
  }
}

function handleStdoutLine(line: string): void {
  if (!line.startsWith(FRAME_PREFIX)) {
    if (line.trim()) {
      console.log(`[supervisor] ${line}`);
    }
    return;
  }
  let msg: {
    id: number;
    status: number;
    headers: Array<[string, string]>;
    bodyBase64?: string;
    error?: string;
  };
  try {
    msg = JSON.parse(line.slice(FRAME_PREFIX.length));
  } catch (err) {
    console.error('[acde-entry] Failed to parse worker frame:', err);
    return;
  }
  const entry = pending.get(msg.id);
  if (!entry) return;
  pending.delete(msg.id);
  clearTimeout(entry.timer);

  if (msg.error) {
    entry.resolve(
      new Response(msg.error, {
        status: msg.status || 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      })
    );
    return;
  }

  const headers = new Headers();
  for (const [k, v] of msg.headers ?? []) {
    try {
      headers.append(k, v);
    } catch {
      // ignore invalid header
    }
  }
  const status = msg.status || 200;
  const noBody = status === 204 || status === 304 || status === 205;
  const bodyBytes = noBody ? null : base64ToBytes(msg.bodyBase64 || '');
  entry.resolve(new Response(bodyBytes, { status, headers }));
}

function ensureWorker(): AcdeWorker {
  if (worker) return worker;

  const args = [
    'run',
    supervisorPath,
    '--stdio-bridge',
    '--runtime-dir',
    runtimeDir,
  ];
  const dataDir = info?.env?.OPENPANEL_DATA_DIR;
  if (typeof dataDir === 'string' && dataDir) {
    args.push('--data-dir', dataDir);
  }

  stdoutBuf = '';
  const spawned = spawnWorker(bunUrl, args, {
    stdout(chunk: Uint8Array) {
      stdoutBuf += decoder.decode(chunk, { stream: true });
      let nl = stdoutBuf.indexOf('\n');
      while (nl !== -1) {
        const line = stdoutBuf.slice(0, nl).replace(/\r$/, '');
        stdoutBuf = stdoutBuf.slice(nl + 1);
        handleStdoutLine(line);
        nl = stdoutBuf.indexOf('\n');
      }
    },
    stderr(chunk: Uint8Array) {
      const text = decoder.decode(chunk).trim();
      if (text) console.error(text);
    },
    error(err: Error) {
      console.error('[acde-entry] Worker error:', err);
    },
  }) as AcdeWorker;

  worker = spawned;
  spawned.exited.then(({ code, signal: exitSignal }) => {
    if (worker === spawned) {
      worker = null;
    }
    rejectAllPending(
      `OpenPanel supervisor exited (code=${code}, signal=${exitSignal})`
    );
    if (!shuttingDown && !signal?.aborted) {
      console.error(
        `[acde-entry] Supervisor exited unexpectedly (code=${code}, signal=${exitSignal}); will restart on next request`
      );
    }
  });

  return spawned;
}

signal?.addEventListener('abort', () => {
  shuttingDown = true;
  if (worker) {
    try {
      worker.terminate();
    } catch {
      // ignore
    }
    worker = null;
  }
  rejectAllPending('Backend shutting down');
});

// Start booting PostgreSQL / Redis / ClickHouse / OpenPanel immediately on load
ensureWorker();

export default {
  async fetch(request: Request): Promise<Response> {
    if (shuttingDown) {
      return new Response('OpenPanel is shutting down', { status: 503 });
    }
    const w = ensureWorker();
    const url = new URL(request.url);
    const id = ++nextReqId;
    const method = request.method.toUpperCase();
    const headers: Array<[string, string]> = [];
    request.headers.forEach((value, key) => {
      headers.push([key, value]);
    });

    let bodyBase64 = '';
    if (method !== 'GET' && method !== 'HEAD') {
      const buf = new Uint8Array(await request.arrayBuffer());
      if (buf.length > 0) {
        bodyBase64 = bytesToBase64(buf);
      }
    }

    return await new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(new Response('Gateway timeout waiting for OpenPanel worker', { status: 504 }));
      }, REQUEST_TIMEOUT_MS);

      pending.set(id, { resolve, reject, timer });

      const frame = `${JSON.stringify({
        id,
        method,
        path: `${url.pathname}${url.search}`,
        headers,
        bodyBase64,
      })}\n`;

      w.write(encoder.encode(frame)).catch((err) => {
        if (pending.delete(id)) {
          clearTimeout(timer);
          resolve(
            new Response(`Worker write error: ${String(err)}`, { status: 502 })
          );
        }
      });
    });
  },

  async shutdown(): Promise<void> {
    shuttingDown = true;
    const w = worker;
    worker = null;
    rejectAllPending('Backend shutting down');
    if (w) {
      try {
        await w.closeStdin();
      } catch {
        // ignore
      }
      try {
        w.terminate();
      } catch {
        // ignore
      }
      await Promise.race([
        w.exited,
        new Promise<void>((r) => setTimeout(r, 3000)),
      ]);
    }
  },
};
