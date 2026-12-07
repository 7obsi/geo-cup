// One Durable Object per tournament: it owns the state (in its SQLite-backed
// storage) and pushes every change to connected browsers over WebSockets.

import { DurableObject } from 'cloudflare:workers';
import { TournamentService, type KV } from './service';

export interface Env {
  TOURNAMENTS: DurableObjectNamespace<TournamentDO>;
}

/** Tournaments untouched for this long are deleted. */
const IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_BODY = 20_000;

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function storageKV(storage: DurableObjectStorage): KV {
  const BATCH = 128; // storage.put/delete accept at most 128 keys per call
  return {
    get: (key) => storage.get(key),
    list: (prefix) => storage.list({ prefix }),
    async put(entries) {
      const keys = Object.keys(entries);
      for (let i = 0; i < keys.length; i += BATCH) {
        await storage.put(Object.fromEntries(keys.slice(i, i + BATCH).map((k) => [k, entries[k]])));
      }
    },
    async delete(keys) {
      for (let i = 0; i < keys.length; i += BATCH) await storage.delete(keys.slice(i, i + BATCH));
    },
  };
}

export class TournamentDO extends DurableObject<Env> {
  private service: TournamentService;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.service = new TournamentService(storageKV(ctx.storage));
    ctx.blockConcurrencyWhile(() => this.service.load());
    // Answer client keep-alives without waking the object from hibernation.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  /** Called by the Worker when creating a tournament (RPC). */
  async init(code: string, name: string, adminTokenHash: string): Promise<boolean> {
    const created = await this.service.init(code, name, adminTokenHash);
    if (created) await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
    return created;
  }

  async fetch(request: Request): Promise<Response> {
    // Path: /api/t/<code>/<...segments>
    const segments = new URL(request.url).pathname.split('/').filter(Boolean).slice(3).map(decodeURIComponent);
    if (segments.length === 1 && segments[0] === 'ws') return this.upgrade(request);

    let body: unknown;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const text = await request.text();
      if (text.length > MAX_BODY) return json(413, { error: 'Request too large.' });
      if (text) {
        try {
          body = JSON.parse(text);
        } catch {
          return json(400, { error: 'Invalid JSON.' });
        }
      }
    }
    const res = await this.service.handle({
      method: request.method,
      segments,
      header: (name) => request.headers.get(name),
      body,
    });
    if (res.changed) {
      this.broadcast();
      await this.ctx.storage.setAlarm(Date.now() + IDLE_TTL_MS);
    }
    return json(res.status, res.body);
  }

  private upgrade(request: Request): Response {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json(426, { error: 'Expected a WebSocket upgrade.' });
    }
    if (!this.service.exists) return json(404, { error: 'Tournament not found.' });
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.send(this.message());
    return new Response(null, { status: 101, webSocket: client });
  }

  private message(): string {
    return JSON.stringify({ type: 'tournament:updated', snapshot: this.service.snapshot() });
  }

  private broadcast() {
    const msg = this.message();
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.send(msg);
      } catch {
        // The socket is closing; the client reconnects and gets a fresh snapshot.
      }
    }
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (message === 'sync' && this.service.exists) ws.send(this.message());
  }

  async webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'closing');
    } catch {
      // already closed
    }
  }

  async alarm() {
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1001, 'Tournament expired');
      } catch {
        // ignore
      }
    }
    await this.ctx.storage.deleteAll();
    this.service = new TournamentService(storageKV(this.ctx.storage));
  }
}
