import { beforeEach, describe, expect, it } from 'vitest';
import type { Snapshot } from '../shared/types';
import { sha256Hex } from './security';
import { TournamentService, type KV } from './service';

class MemoryKV implements KV {
  readonly data = new Map<string, unknown>();
  async get<T>(key: string) {
    return structuredClone(this.data.get(key)) as T | undefined;
  }
  async list<T>(prefix: string) {
    const out = new Map<string, T>();
    for (const [k, v] of this.data) if (k.startsWith(prefix)) out.set(k, structuredClone(v) as T);
    return out;
  }
  async put(entries: Record<string, unknown>) {
    for (const [k, v] of Object.entries(entries)) this.data.set(k, structuredClone(v));
  }
  async delete(keys: string[]) {
    for (const k of keys) this.data.delete(k);
  }
}

const ADMIN = 'admin-secret-token';

interface Client {
  call(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<{ status: number; body: any }>;
}

function client(service: TournamentService): Client {
  return {
    async call(method, path, body, headers = {}) {
      const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
      const res = await service.handle({
        method,
        segments: path.split('/').filter(Boolean),
        header: (n) => lower[n.toLowerCase()] ?? null,
        body,
      });
      return { status: res.status, body: res.body };
    },
  };
}

const admin = { authorization: `Bearer ${ADMIN}` };

describe('TournamentService', () => {
  let kv: MemoryKV;
  let service: TournamentService;
  let api: Client;
  let tick = 1_000;

  beforeEach(async () => {
    kv = new MemoryKV();
    let r = 0;
    service = new TournamentService(kv, () => tick++, () => ((r = (r * 9301 + 49297) % 233280), r / 233280));
    expect(await service.init('GEO7K', 'GeoGuessr Cup', await sha256Hex(ADMIN))).toBe(true);
    api = client(service);
  });

  const join = async (name: string) => api.call('POST', 'join', { name });
  const snapshot = async (): Promise<Snapshot> => (await api.call('GET', '')).body;

  it('refuses a second init for the same code', async () => {
    expect(await service.init('GEO7K', 'Other', 'x')).toBe(false);
  });

  it('lets players join with a valid, unique name', async () => {
    const res = await join('  Lena ');
    expect(res.status).toBe(200);
    expect(res.body.player.name).toBe('Lena');
    expect(res.body.deviceToken).toMatch(/^[\w-]{20,}$/);
    expect(res.body.snapshot.players.map((p: { name: string }) => p.name)).toEqual(['Lena']);

    expect((await join('')).body.error).toBe('Please enter a name.');
    expect((await join('   ')).status).toBe(400);
    expect((await join('x'.repeat(25))).status).toBe(400);
    const dup = await join('LENA');
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/already taken/);
  });

  it('identifies a returning device and lets it change its name while the lobby is open', async () => {
    const { body } = await join('Lena');
    const device = { 'x-device-token': body.deviceToken };
    expect((await api.call('POST', 'me', undefined, device)).body.player).toEqual(body.player);
    expect((await api.call('POST', 'me', undefined, { 'x-device-token': 'nope' })).body.player).toBeNull();
    await join('Ben');
    expect((await api.call('POST', 'me/name', { name: 'ben' }, device)).status).toBe(409);
    const renamed = await api.call('POST', 'me/name', { name: 'Lena B.' }, device);
    expect(renamed.body.player.name).toBe('Lena B.');
  });

  it('requires the admin token for admin actions', async () => {
    expect((await api.call('POST', 'admin/start')).status).toBe(401);
    expect((await api.call('POST', 'admin/start', undefined, { authorization: 'Bearer wrong' })).status).toBe(401);
    expect((await api.call('POST', 'admin/check', undefined, admin)).status).toBe(200);
  });

  it('runs the lobby → start → results flow', async () => {
    for (const n of ['Ava', 'Ben', 'Chloé']) await join(n);
    expect((await api.call('POST', 'admin/players', { name: 'Dev' }, admin)).status).toBe(200);
    const ava = (await snapshot()).players[0];
    expect((await api.call('DELETE', `admin/players/${ava.id}`, undefined, admin)).status).toBe(200);
    expect((await api.call('POST', 'admin/players', { name: 'Ava' }, admin)).status).toBe(200);

    const cfg = await api.call('PATCH', 'admin/config', { style: 'single', settings: { single: { seeding: 'order' } } }, admin);
    expect(cfg.body.snapshot.style).toBe('single');

    const started = await api.call('POST', 'admin/start', undefined, admin);
    expect(started.status).toBe(200);
    const snap: Snapshot = started.body.snapshot;
    expect(snap.status).toBe('running');
    // Join order seeding: Ben, Chloé, Dev, Ava.
    expect([...snap.players].sort((a, b) => a.seed! - b.seed!).map((p) => p.name)).toEqual(['Ben', 'Chloé', 'Dev', 'Ava']);

    // Self-join is closed; the admin can still add before the first result.
    expect((await join('Late')).status).toBe(409);
    expect((await api.call('POST', 'admin/players', { name: 'Late' }, admin)).status).toBe(200);
    const late = (await snapshot()).players.find((p) => p.name === 'Late')!;
    expect(late.seed).toBe(5);
    expect((await api.call('DELETE', `admin/players/${late.id}`, undefined, admin)).status).toBe(200);

    const ids = Object.fromEntries((await snapshot()).players.map((p) => [p.name, p.id]));
    // R1-1 is seed 1 (Ben) v seed 4 (Ava).
    expect((await api.call('PUT', 'admin/results/R1-1', { winnerId: ids.Dev }, admin)).status).toBe(400);
    expect((await api.call('PUT', 'admin/results/R2-1', { winnerId: ids.Ben }, admin)).status).toBe(409);
    const r = await api.call('PUT', 'admin/results/R1-1', { winnerId: ids.Ava, scoreA: 12000, scoreB: 18000 }, admin);
    expect(r.status).toBe(200);
    expect(r.body.snapshot.results['R1-1']).toMatchObject({ pa: ids.Ben, pb: ids.Ava, winnerId: ids.Ava, scoreB: 18000 });

    // Now the plan is locked.
    expect((await api.call('POST', 'admin/reshuffle', undefined, admin)).status).toBe(409);
    expect((await api.call('POST', 'admin/players', { name: 'Later' }, admin)).status).toBe(409);
    expect((await api.call('PATCH', 'admin/config', { style: 'rr' }, admin)).status).toBe(409);
    // Match settings can still change.
    expect((await api.call('PATCH', 'admin/config', { matchSettings: { map: 'A Diverse World', rules: 'nmpz' } }, admin)).status).toBe(200);

    await api.call('PUT', 'admin/results/R1-2', { winnerId: ids.Dev }, admin);
    const fin = await api.call('PUT', 'admin/results/R2-1', { winnerId: ids.Dev }, admin);
    expect(fin.body.snapshot.status).toBe('finished');
    // R1-1 feeds the final, which has a result → locked.
    expect((await api.call('DELETE', 'admin/results/R1-1', undefined, admin)).status).toBe(409);
    expect((await api.call('DELETE', 'admin/results/R2-1', undefined, admin)).body.snapshot.status).toBe('running');
    expect((await api.call('DELETE', 'admin/results/R1-1', undefined, admin)).status).toBe(200);
  });

  it('needs two players to start, and can reopen the lobby before results', async () => {
    await join('Solo');
    expect((await api.call('POST', 'admin/start', undefined, admin)).status).toBe(409);
    await join('Duo');
    expect((await api.call('POST', 'admin/start', undefined, admin)).status).toBe(200);
    const reopened = await api.call('POST', 'admin/reopen', undefined, admin);
    expect(reopened.body.snapshot.status).toBe('lobby');
    expect(reopened.body.snapshot.players.every((p: { seed: unknown }) => p.seed === null)).toBe(true);
  });

  it('lets the two players (or the admin) attach a challenge link', async () => {
    const a = (await join('Ava')).body;
    const b = (await join('Ben')).body;
    const c = (await join('Cleo')).body;
    await api.call('PATCH', 'admin/config', { style: 'rr' }, admin);
    await api.call('POST', 'admin/start', undefined, admin);
    const snap = await snapshot();
    const { computeView } = await import('../shared/engine');
    const view = computeView(snap);
    const m = view.matches.find((x) => x.state === 'ready' && [x.sideA, x.sideB].some((s) => s.kind === 'player' && s.id === a.player.id))!;
    const other = [a, b, c].find((p) => ![m.sideA, m.sideB].some((s) => s.kind === 'player' && s.id === p.player.id))!;
    const url = 'https://www.geoguessr.com/challenge/AbC123';

    const denied = await api.call('POST', `matches/${m.id}/link`, { url }, { 'x-device-token': other.deviceToken });
    expect(denied.status).toBe(403);
    const bad = await api.call('POST', `matches/${m.id}/link`, { url: 'javascript:alert(1)' }, { 'x-device-token': a.deviceToken });
    expect(bad.status).toBe(400);
    const ok = await api.call('POST', `matches/${m.id}/link`, { url }, { 'x-device-token': a.deviceToken });
    expect(ok.body.snapshot.results[m.id].challengeUrl).toBe(url);
    const cleared = await api.call('POST', `matches/${m.id}/link`, { url: '' }, admin);
    expect(cleared.body.snapshot.results[m.id]).toBeUndefined();
  });

  it('breaks a final tie with a coin flip', async () => {
    const ps = [(await join('A')).body, (await join('B')).body, (await join('C')).body];
    await api.call('PATCH', 'admin/config', { style: 'rr' }, admin);
    await api.call('POST', 'admin/start', undefined, admin);
    const { computeView } = await import('../shared/engine');
    const beats: Record<string, string> = { [ps[0].player.id]: ps[1].player.id, [ps[1].player.id]: ps[2].player.id, [ps[2].player.id]: ps[0].player.id };
    for (const m of computeView(await snapshot()).matches) {
      const x = (m.sideA as { id: string }).id;
      const y = (m.sideB as { id: string }).id;
      await api.call('PUT', `admin/results/${m.id}`, { winnerId: beats[x] === y ? x : y }, admin);
    }
    expect(computeView(await snapshot()).ties).toHaveLength(1);
    expect((await api.call('POST', 'admin/coinflip', { ctx: 'group:A' }, admin)).status).toBe(409);
    const flipped = await api.call('POST', 'admin/coinflip', { ctx: 'rr' }, admin);
    expect(flipped.body.snapshot.status).toBe('finished');
    expect(computeView(flipped.body.snapshot).championId).not.toBeNull();
  });

  it('accepts round robin → knockout settings, clamped', async () => {
    const res = await api.call('PATCH', 'admin/config', { style: 'rrko', settings: { rrko: { legs: 2, advance: 99, thirdPlace: true } } }, admin);
    expect(res.status).toBe(200);
    expect(res.body.snapshot.style).toBe('rrko');
    expect(res.body.snapshot.settings.rrko).toEqual({ legs: 2, advance: 16, thirdPlace: true });
    const bad = await api.call('PATCH', 'admin/config', { settings: { rrko: { advance: 'lots', legs: 0 } } }, admin);
    expect(bad.body.snapshot.settings.rrko).toEqual({ legs: 1, advance: 16, thirdPlace: true });
  });

  it('gives tournaments saved before a style existed that style’s defaults', async () => {
    const stored = (await kv.get<{ settings: Record<string, unknown> }>('t'))!;
    delete stored.settings.rrko;
    await kv.put({ t: stored });
    const reloaded = new TournamentService(kv);
    await reloaded.load();
    expect(reloaded.snapshot().settings.rrko).toEqual({ legs: 1, advance: 4, thirdPlace: false });
  });

  it('persists everything and reloads it', async () => {
    await join('Ava');
    await join('Ben');
    await api.call('POST', 'admin/start', undefined, admin);
    const before = await snapshot();
    const reloaded = new TournamentService(kv);
    await reloaded.load();
    expect(reloaded.snapshot()).toEqual(before);
  });

  it('returns 404 for unknown routes and tournaments', async () => {
    expect((await api.call('POST', 'nope')).status).toBe(404);
    const empty = new TournamentService(new MemoryKV());
    await empty.load();
    expect((await client(empty).call('GET', '')).status).toBe(404);
  });
});
