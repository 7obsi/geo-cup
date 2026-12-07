// HTTP calls and the identities kept in localStorage.

import type { Snapshot, Style, StyleSettings, MatchSettings } from '../shared/types';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
  admin?: string | null;
  device?: string | null;
}

export async function request<T>(path: string, { method = 'GET', body, admin, device }: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (admin) headers.authorization = `Bearer ${admin}`;
  if (device) headers['x-device-token'] = device;
  let res: Response;
  // A timeout keeps one stuck request from holding up the admin queue below.
  const signal = AbortSignal.timeout(15_000);
  try {
    res = await fetch(`/api${path}`, { method, headers, signal, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'TimeoutError') throw new ApiError(0, 'The server took too long to answer. Try again.');
    throw new ApiError(0, 'No connection. Check your internet and try again.');
  }
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // empty, non-JSON or timed-out body
  }
  if (!res.ok) {
    const message = (data as { error?: string } | null)?.error ?? `Something went wrong (${res.status}).`;
    throw new ApiError(res.status, message);
  }
  return data as T;
}

export interface WithSnapshot {
  snapshot: Snapshot;
}

export interface ConfigPatch {
  name?: string;
  style?: Style;
  settings?: Partial<{ [K in keyof StyleSettings]: Partial<StyleSettings[K]> }>;
  matchSettings?: Partial<MatchSettings>;
}

export function adminApi(code: string, token: string) {
  // Admin requests go out one at a time, so the server applies them in click order:
  // a quick style change followed by Start must not start with the old style.
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(work: () => Promise<T>): Promise<T> => {
    const run = queue.then(work);
    queue = run.catch(() => undefined);
    return run;
  };
  const call = (method: string, path: string, body?: unknown) =>
    serial(() => request<WithSnapshot>(`/t/${code}/admin/${path}`, { method, body, admin: token }));
  const id = encodeURIComponent;
  return {
    check: () => call('POST', 'check'),
    addPlayer: (name: string) => call('POST', 'players', { name }),
    removePlayer: (playerId: string) => call('DELETE', `players/${id(playerId)}`),
    config: (patch: ConfigPatch) => call('PATCH', 'config', patch),
    start: () => call('POST', 'start'),
    reopen: () => call('POST', 'reopen'),
    reshuffle: () => call('POST', 'reshuffle'),
    setResult: (matchId: string, body: { winnerId: string; scoreA?: number; scoreB?: number }) =>
      call('PUT', `results/${id(matchId)}`, body),
    clearResult: (matchId: string) => call('DELETE', `results/${id(matchId)}`),
    coinflip: (ctx: string) => call('POST', 'coinflip', { ctx }),
    setLink: (matchId: string, url: string) =>
      serial(() => request<WithSnapshot>(`/t/${code}/matches/${id(matchId)}/link`, { method: 'POST', body: { url }, admin: token })),
  };
}
export type AdminApi = ReturnType<typeof adminApi>;

// ---- localStorage --------------------------------------------------------

export interface PlayerIdentity {
  id: string;
  token: string;
}

export interface RecentEntry {
  code: string;
  name: string;
  role: 'admin' | 'player';
  at: number;
}

function read<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // storage full or disabled: the session still works until reload
  }
}

export const store = {
  player: (code: string) => read<PlayerIdentity>(`geocup:player:${code}`),
  setPlayer: (code: string, ident: PlayerIdentity | null) => write(`geocup:player:${code}`, ident),
  admin: (code: string) => read<string>(`geocup:admin:${code}`),
  setAdmin: (code: string, token: string) => write(`geocup:admin:${code}`, token),
  recent: () => read<RecentEntry[]>('geocup:recent') ?? [],
  remember(entry: Omit<RecentEntry, 'at'>) {
    const list = store.recent().filter((e) => !(e.code === entry.code && e.role === entry.role));
    write('geocup:recent', [{ ...entry, at: Date.now() }, ...list].slice(0, 12));
  },
};

export const joinUrl = (code: string) => `${location.origin}/join/${code}`;
export const adminUrl = (code: string, token: string) => `${location.origin}/admin/${code}#key=${token}`;
