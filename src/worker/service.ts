// All tournament rules on the server side, independent of Cloudflare APIs so it
// can be unit-tested in Node. The Durable Object feeds it requests and storage.

import { computeView } from '../shared/engine';
import { clamp, defaultMatchSettings, defaultSettings, MAX_KNOCKOUT, seedingFor } from '../shared/settings';
import { shuffle } from '../shared/seeding';
import {
  MAX_PLAYERS,
  STYLES,
  type MatchSettings,
  type PlayerRecord,
  type ResultRecord,
  type Snapshot,
  type Status,
  type Style,
  type StyleSettings,
} from '../shared/types';
import { checkLink, checkName, checkTournamentName, nameKey } from '../shared/validate';
import { randomId, randomToken, safeEqual, secureRandom, sha256Hex } from './security';

/** Minimal key-value storage (Durable Object storage in production, a Map in tests). */
export interface KV {
  get<T>(key: string): Promise<T | undefined>;
  list<T>(prefix: string): Promise<Map<string, T>>;
  put(entries: Record<string, unknown>): Promise<void>;
  delete(keys: string[]): Promise<void>;
}

export interface StoredTournament {
  code: string;
  name: string;
  adminTokenHash: string;
  status: Status;
  style: Style;
  settings: StyleSettings;
  matchSettings: MatchSettings;
  coinFlips: Record<string, Record<string, number>>;
  version: number;
  createdAt: number;
  startedAt: number | null;
}

export interface StoredPlayer {
  id: string;
  name: string;
  key: string;
  deviceTokenHash: string | null;
  seed: number | null;
  joinedAt: number;
  manual: boolean;
  removed: boolean;
}

export interface ApiRequest {
  method: string;
  /** Path segments after /api/t/<code>. */
  segments: string[];
  header(name: string): string | null;
  body: unknown;
}

export interface ApiResponse {
  status: number;
  body: unknown;
  /** Something was saved: push the new snapshot to every connected client. */
  changed: boolean;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);

function mergeSettings(cur: StyleSettings, patch: unknown): StyleSettings {
  const next: StyleSettings = structuredClone(cur);
  if (!isObj(patch)) return next;
  const { groups, single, double, rr, rrko, swiss } = patch;
  if (isObj(groups)) {
    if (isInt(groups.groupSize)) next.groups.groupSize = clamp(groups.groupSize, 3, 8);
    if (isInt(groups.advance)) next.groups.advance = clamp(groups.advance, 1, 4);
    if (typeof groups.thirdPlace === 'boolean') next.groups.thirdPlace = groups.thirdPlace;
  }
  if (isObj(single)) {
    if (single.seeding === 'random' || single.seeding === 'order') next.single.seeding = single.seeding;
    if (typeof single.thirdPlace === 'boolean') next.single.thirdPlace = single.thirdPlace;
  }
  if (isObj(double)) {
    if (double.seeding === 'random' || double.seeding === 'order') next.double.seeding = double.seeding;
    if (typeof double.reset === 'boolean') next.double.reset = double.reset;
  }
  if (isObj(rr) && isInt(rr.legs)) next.rr.legs = clamp(rr.legs, 1, 2);
  if (isObj(rrko)) {
    if (isInt(rrko.legs)) next.rrko.legs = clamp(rrko.legs, 1, 2);
    if (isInt(rrko.advance)) next.rrko.advance = clamp(rrko.advance, 2, MAX_KNOCKOUT);
    if (typeof rrko.thirdPlace === 'boolean') next.rrko.thirdPlace = rrko.thirdPlace;
  }
  if (isObj(swiss)) {
    if (swiss.rounds === null) next.swiss.rounds = null;
    else if (isInt(swiss.rounds)) next.swiss.rounds = clamp(swiss.rounds, 2, 9);
    if (typeof swiss.topCut === 'boolean') next.swiss.topCut = swiss.topCut;
  }
  return next;
}

function mergeMatchSettings(cur: MatchSettings, patch: unknown): MatchSettings {
  const next = { ...cur };
  if (!isObj(patch)) return next;
  if (typeof patch.map === 'string') {
    const map = patch.map.trim().replace(/\s+/g, ' ');
    if (!map || [...map].length > 60) throw new HttpError(400, 'Map names must be 1–60 characters.');
    next.map = map;
  }
  if (isInt(patch.rounds)) next.rounds = clamp(patch.rounds, 1, 10);
  if (patch.rules === 'move' || patch.rules === 'nomove' || patch.rules === 'nmpz') next.rules = patch.rules;
  return next;
}

function checkScore(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  if (!isInt(v) || v < 0 || v > 1_000_000) throw new HttpError(400, 'Scores must be whole numbers between 0 and 1,000,000.');
  return v;
}

export class TournamentService {
  private t: StoredTournament | null = null;
  private players = new Map<string, StoredPlayer>();
  private results = new Map<string, ResultRecord>();
  private dirty = new Set<string>();
  private deleted = new Set<string>();
  private queue: Promise<unknown> = Promise.resolve();
  private lastJoin = 0;

  constructor(
    private readonly kv: KV,
    private readonly clock: () => number = Date.now,
    private readonly random: () => number = secureRandom,
  ) {}

  async load(): Promise<void> {
    this.t = (await this.kv.get<StoredTournament>('t')) ?? null;
    // Tournaments saved before a style existed get that style's defaults.
    if (this.t) this.t.settings = { ...defaultSettings(), ...this.t.settings };
    this.players = new Map([...(await this.kv.list<StoredPlayer>('p:')).values()].map((p) => [p.id, p]));
    this.results = new Map(
      [...(await this.kv.list<ResultRecord>('r:')).entries()].map(([k, r]) => [k.slice(2), r]),
    );
    this.lastJoin = Math.max(0, ...[...this.players.values()].map((p) => p.joinedAt));
  }

  get exists(): boolean {
    return this.t !== null;
  }

  /** Creates the tournament; false if this code is already taken. */
  init(code: string, name: string, adminTokenHash: string): Promise<boolean> {
    return this.exclusive(async () => {
      if (this.t) return false;
      this.t = {
        code,
        name,
        adminTokenHash,
        status: 'lobby',
        style: 'groups',
        settings: defaultSettings(),
        matchSettings: defaultMatchSettings(),
        coinFlips: {},
        version: 1,
        createdAt: this.clock(),
        startedAt: null,
      };
      this.dirty.add('t');
      await this.flush();
      return true;
    });
  }

  snapshot(): Snapshot {
    const t = this.tournament();
    return {
      code: t.code,
      name: t.name,
      status: t.status,
      version: t.version,
      style: t.style,
      settings: t.settings,
      matchSettings: t.matchSettings,
      players: this.activePlayers().map(({ id, name, seed, joinedAt, manual }) => ({ id, name, seed, joinedAt, manual })),
      results: Object.fromEntries(this.results),
      coinFlips: t.coinFlips,
      createdAt: t.createdAt,
      startedAt: t.startedAt,
    };
  }

  async handle(req: ApiRequest): Promise<ApiResponse> {
    if (!this.t) return { status: 404, body: { error: 'Tournament not found.' }, changed: false };
    if (req.method === 'GET' && req.segments.length === 0) {
      return { status: 200, body: this.snapshot(), changed: false };
    }
    try {
      return await this.exclusive(() => this.mutate(req));
    } catch (e) {
      if (e instanceof HttpError) return { status: e.status, body: { error: e.message }, changed: false };
      throw e;
    }
  }

  // ---- routing ------------------------------------------------------------

  private async mutate(req: ApiRequest): Promise<ApiResponse> {
    const [a, b, c, extra] = req.segments;
    const method = req.method;
    const body: Obj = isObj(req.body) ? req.body : {};
    let out: Obj = {};

    if (extra !== undefined) throw new HttpError(404, 'Not found.');
    if (a === 'join' && !b && method === 'POST') out = await this.join(body.name);
    else if (a === 'me' && !b && method === 'POST') out = await this.me(req);
    else if (a === 'me' && b === 'name' && !c && method === 'POST') out = await this.rename(req, body.name);
    else if (a === 'matches' && b && c === 'link' && method === 'POST') out = await this.setLink(req, b, body.url);
    else if (a === 'admin') {
      await this.requireAdmin(req);
      if (b === 'check' && !c && method === 'POST') out = { ok: true };
      else if (b === 'players' && !c && method === 'POST') this.addPlayer(body.name);
      else if (b === 'players' && c && method === 'DELETE') this.removePlayer(c);
      else if (b === 'config' && !c && method === 'PATCH') this.updateConfig(body);
      else if (b === 'start' && !c && method === 'POST') this.start();
      else if (b === 'reopen' && !c && method === 'POST') this.reopen();
      else if (b === 'reshuffle' && !c && method === 'POST') this.reshuffle();
      else if (b === 'results' && c && method === 'PUT') this.setResult(c, body);
      else if (b === 'results' && c && method === 'DELETE') this.clearResult(c);
      else if (b === 'coinflip' && !c && method === 'POST') this.coinFlip(body.ctx);
      else throw new HttpError(404, 'Not found.');
    } else throw new HttpError(404, 'Not found.');

    const changed = this.dirty.size > 0 || this.deleted.size > 0;
    if (changed) {
      this.tournament().version++;
      this.dirty.add('t');
      await this.flush();
    }
    return { status: 200, body: { ...out, snapshot: this.snapshot() }, changed };
  }

  // ---- players --------------------------------------------------------------

  private async join(rawName: unknown): Promise<Obj> {
    if (this.tournament().status !== 'lobby') {
      throw new HttpError(409, 'The tournament has already started. Ask the admin to add you.');
    }
    const name = this.newName(rawName);
    const deviceToken = randomToken();
    const player = this.createPlayer(name, await sha256Hex(deviceToken), false);
    return { player: { id: player.id, name: player.name }, deviceToken };
  }

  private async me(req: ApiRequest): Promise<Obj> {
    const p = await this.playerFromToken(req);
    return { player: p && !p.removed ? { id: p.id, name: p.name } : null, removed: !!p?.removed };
  }

  private async rename(req: ApiRequest, rawName: unknown): Promise<Obj> {
    if (this.tournament().status !== 'lobby') throw new HttpError(409, 'Names can only change while the lobby is open.');
    const p = await this.playerFromToken(req);
    if (!p || p.removed) throw new HttpError(403, 'You are not in this tournament.');
    const name = this.newName(rawName, p.id);
    p.name = name;
    p.key = nameKey(name);
    this.dirty.add(`p:${p.id}`);
    return { player: { id: p.id, name: p.name } };
  }

  private addPlayer(rawName: unknown) {
    this.requirePlanEditable('The player list is locked because results have been entered.');
    const name = this.newName(rawName);
    const player = this.createPlayer(name, null, true);
    if (this.tournament().status === 'running') {
      player.seed = Math.max(0, ...this.activePlayers().map((p) => p.seed ?? 0)) + 1;
      this.resetPlanRecords();
    }
  }

  private removePlayer(id: string) {
    this.requirePlanEditable('The player list is locked because results have been entered.');
    const p = this.players.get(id);
    if (!p || p.removed) throw new HttpError(404, 'That player is not in the tournament.');
    p.removed = true;
    p.seed = null;
    this.dirty.add(`p:${p.id}`);
    if (this.tournament().status === 'running') {
      this.activePlayers()
        .sort((x, y) => (x.seed ?? Infinity) - (y.seed ?? Infinity))
        .forEach((x, i) => this.setSeed(x, i + 1));
      this.resetPlanRecords();
    }
  }

  private newName(raw: unknown, selfId?: string): string {
    const checked = checkName(raw);
    if (!checked.ok) throw new HttpError(400, checked.error);
    const key = nameKey(checked.value);
    if (this.activePlayers().some((p) => p.key === key && p.id !== selfId)) {
      throw new HttpError(409, 'That name is already taken in this tournament.');
    }
    return checked.value;
  }

  private createPlayer(name: string, deviceTokenHash: string | null, manual: boolean): StoredPlayer {
    if (this.activePlayers().length >= MAX_PLAYERS) throw new HttpError(409, `The lobby is full (${MAX_PLAYERS} players).`);
    this.lastJoin = Math.max(this.clock(), this.lastJoin + 1);
    const player: StoredPlayer = {
      id: randomId(),
      name,
      key: nameKey(name),
      deviceTokenHash,
      seed: null,
      joinedAt: this.lastJoin,
      manual,
      removed: false,
    };
    this.players.set(player.id, player);
    this.dirty.add(`p:${player.id}`);
    return player;
  }

  // ---- configuration and lifecycle ------------------------------------------

  private updateConfig(body: Obj) {
    const t = this.tournament();
    if (body.name !== undefined) {
      const name = checkTournamentName(body.name);
      if (!name.ok) throw new HttpError(400, name.error);
      t.name = name.value;
    }
    if (body.matchSettings !== undefined) t.matchSettings = mergeMatchSettings(t.matchSettings, body.matchSettings);
    if (body.style !== undefined || body.settings !== undefined) {
      const style = body.style === undefined ? t.style : body.style;
      if (typeof style !== 'string' || !STYLES.includes(style as Style)) throw new HttpError(400, 'Unknown tournament style.');
      const settings = mergeSettings(t.settings, body.settings);
      const before = JSON.stringify([t.style, t.settings]);
      if (before !== JSON.stringify([style, settings])) {
        this.requirePlanEditable('The style is locked because results have been entered.');
        t.style = style as Style;
        t.settings = settings;
        if (t.status === 'running') {
          if (seedingFor(t.style, t.settings) === 'order') this.seedByJoinOrder();
          this.resetPlanRecords();
        }
      }
    }
    this.dirty.add('t');
  }

  private start() {
    const t = this.tournament();
    if (t.status !== 'lobby') throw new HttpError(409, 'The tournament has already started.');
    const active = this.activePlayers();
    if (active.length < 2) throw new HttpError(409, 'At least 2 players are needed to start.');
    if (seedingFor(t.style, t.settings) === 'order') this.seedByJoinOrder();
    else this.seedRandomly();
    t.status = 'running';
    t.startedAt = this.clock();
    this.resetPlanRecords();
  }

  private reopen() {
    const t = this.tournament();
    if (t.status === 'lobby') throw new HttpError(409, 'The lobby is already open.');
    this.requirePlanEditable('The lobby can’t reopen because results have been entered.');
    t.status = 'lobby';
    t.startedAt = null;
    for (const p of this.activePlayers()) this.setSeed(p, null);
    this.resetPlanRecords();
  }

  private reshuffle() {
    if (this.tournament().status === 'lobby') throw new HttpError(409, 'Seeds are drawn when the tournament starts.');
    this.requirePlanEditable('Seeds are locked because results have been entered.');
    this.seedRandomly();
    this.resetPlanRecords();
  }

  // ---- results --------------------------------------------------------------

  private setResult(matchId: string, body: Obj) {
    const m = this.playableMatch(matchId);
    if (m.locked) throw new HttpError(409, 'A later match already has a result. Clear that one first.');
    const a = m.sideA.kind === 'player' ? m.sideA.id : '';
    const b = m.sideB.kind === 'player' ? m.sideB.id : '';
    if (body.winnerId !== a && body.winnerId !== b) throw new HttpError(400, 'The winner must be one of the two players.');
    const prev = this.results.get(matchId);
    const keepLink = prev && prev.pa === a && prev.pb === b ? prev.challengeUrl : undefined;
    const rec: ResultRecord = { pa: a, pb: b, winnerId: body.winnerId, at: this.clock() };
    const scoreA = checkScore(body.scoreA);
    const scoreB = checkScore(body.scoreB);
    if (scoreA !== undefined) rec.scoreA = scoreA;
    if (scoreB !== undefined) rec.scoreB = scoreB;
    if (keepLink) rec.challengeUrl = keepLink;
    this.putResult(matchId, rec);
    this.refreshStatus();
  }

  private clearResult(matchId: string) {
    const m = this.playableMatch(matchId);
    if (m.state !== 'done') throw new HttpError(409, 'This match has no result yet.');
    if (m.locked) throw new HttpError(409, 'A later match already has a result. Clear that one first.');
    const prev = this.results.get(matchId)!;
    this.putResult(matchId, prev.challengeUrl ? { pa: prev.pa, pb: prev.pb, challengeUrl: prev.challengeUrl } : null);
    this.refreshStatus();
  }

  private async setLink(req: ApiRequest, matchId: string, rawUrl: unknown): Promise<Obj> {
    const m = this.playableMatch(matchId);
    const a = m.sideA.kind === 'player' ? m.sideA.id : '';
    const b = m.sideB.kind === 'player' ? m.sideB.id : '';
    if (!(await this.isAdmin(req))) {
      const p = await this.playerFromToken(req);
      if (!p || p.removed || (p.id !== a && p.id !== b)) {
        throw new HttpError(403, 'Only the two players or the admin can set this link.');
      }
    }
    const url = checkLink(rawUrl);
    if (!url.ok) throw new HttpError(400, url.error);
    const prev = this.results.get(matchId);
    const rec: ResultRecord = prev && prev.pa === a && prev.pb === b ? { ...prev } : { pa: a, pb: b };
    if (url.value) rec.challengeUrl = url.value;
    else delete rec.challengeUrl;
    this.putResult(matchId, rec.winnerId || rec.challengeUrl ? rec : null);
    return {};
  }

  private coinFlip(ctx: unknown) {
    const t = this.tournament();
    if (t.status === 'lobby') throw new HttpError(409, 'Nothing to decide yet.');
    const ties = this.view().ties.filter((x) => x.ctx === ctx);
    if (!ties.length || typeof ctx !== 'string') throw new HttpError(409, 'There is no tie to break here.');
    const flips = { ...(t.coinFlips[ctx] ?? {}) };
    for (const tie of ties) for (const id of tie.playerIds) flips[id] = this.random();
    t.coinFlips = { ...t.coinFlips, [ctx]: flips };
    this.dirty.add('t');
    this.refreshStatus();
  }

  // ---- helpers ----------------------------------------------------------------

  private tournament(): StoredTournament {
    if (!this.t) throw new HttpError(404, 'Tournament not found.');
    return this.t;
  }

  private activePlayers(): StoredPlayer[] {
    return [...this.players.values()].filter((p) => !p.removed).sort((a, b) => a.joinedAt - b.joinedAt);
  }

  private hasResults(): boolean {
    for (const r of this.results.values()) if (r.winnerId) return true;
    return false;
  }

  /** Before the first result the plan can still change (players, style, seeds). */
  private requirePlanEditable(message: string) {
    if (this.tournament().status !== 'lobby' && this.hasResults()) throw new HttpError(409, message);
  }

  private view() {
    const t = this.tournament();
    const players: PlayerRecord[] = this.activePlayers().map(({ id, name, seed, joinedAt, manual }) => ({
      id,
      name,
      seed,
      joinedAt,
      manual,
    }));
    return computeView({
      style: t.style,
      settings: t.settings,
      players,
      results: Object.fromEntries(this.results),
      coinFlips: t.coinFlips,
    });
  }

  private playableMatch(matchId: string) {
    if (this.tournament().status === 'lobby') throw new HttpError(409, 'The tournament hasn’t started yet.');
    const m = this.view().byId[matchId];
    if (!m) throw new HttpError(404, 'Match not found.');
    if (m.state !== 'ready' && m.state !== 'done') throw new HttpError(409, 'Both players need to be known first.');
    return m;
  }

  private refreshStatus() {
    const t = this.tournament();
    if (t.status === 'lobby') return;
    const status: Status = this.view().finished ? 'finished' : 'running';
    if (status !== t.status) {
      t.status = status;
      this.dirty.add('t');
    }
  }

  private setSeed(p: StoredPlayer, seed: number | null) {
    if (p.seed !== seed) {
      p.seed = seed;
      this.dirty.add(`p:${p.id}`);
    }
  }

  private seedByJoinOrder() {
    this.activePlayers().forEach((p, i) => this.setSeed(p, i + 1));
  }

  private seedRandomly() {
    shuffle(this.activePlayers(), this.random).forEach((p, i) => this.setSeed(p, i + 1));
  }

  /** The plan changed shape: old results, links and coin flips no longer apply. */
  private resetPlanRecords() {
    for (const id of [...this.results.keys()]) this.putResult(id, null);
    const t = this.tournament();
    if (Object.keys(t.coinFlips).length) {
      t.coinFlips = {};
      this.dirty.add('t');
    }
  }

  private putResult(matchId: string, rec: ResultRecord | null) {
    const key = `r:${matchId}`;
    if (rec) {
      this.results.set(matchId, rec);
      this.deleted.delete(key);
      this.dirty.add(key);
    } else if (this.results.delete(matchId)) {
      this.dirty.delete(key);
      this.deleted.add(key);
    }
  }

  private async isAdmin(req: ApiRequest): Promise<boolean> {
    const auth = req.header('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
    if (!token) return false;
    return safeEqual(await sha256Hex(token), this.tournament().adminTokenHash);
  }

  private async requireAdmin(req: ApiRequest) {
    if (!(await this.isAdmin(req))) throw new HttpError(401, 'This admin link is not valid.');
  }

  private async playerFromToken(req: ApiRequest): Promise<StoredPlayer | null> {
    const token = req.header('x-device-token');
    if (!token) return null;
    const hash = await sha256Hex(token);
    for (const p of this.players.values()) {
      if (p.deviceTokenHash && safeEqual(p.deviceTokenHash, hash)) return p;
    }
    return null;
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async flush() {
    const entries: Record<string, unknown> = {};
    for (const key of this.dirty) {
      if (key === 't') entries.t = this.t;
      else if (key.startsWith('p:')) entries[key] = this.players.get(key.slice(2));
      else if (key.startsWith('r:')) entries[key] = this.results.get(key.slice(2));
    }
    const deletions = [...this.deleted];
    this.dirty.clear();
    this.deleted.clear();
    try {
      if (Object.keys(entries).length) await this.kv.put(entries);
      if (deletions.length) await this.kv.delete(deletions);
    } catch (e) {
      // Keep memory and storage in step: reload what was actually saved.
      await this.load();
      throw e;
    }
  }
}
