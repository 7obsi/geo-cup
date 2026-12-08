// The tournament engine. A plan is never stored: it is a pure function of the
// style, settings, seeded players and recorded results. The Worker uses it to
// validate results; the browser uses it to draw the plan and player views.

import type { PlayerRecord, ResultRecord, Style, StyleSettings } from './types';
import { effectiveSettings, groupLayout, groupLetter, log2ceil, nextPow2, summarize } from './settings';
import {
  circleRounds,
  firstRoundPairs,
  knockoutSeeding,
  pairKey,
  snakeGroups,
  swissFirstRound,
  swissPairRound,
} from './seeding';

export type Stage =
  | 'group'
  | 'ko'
  | 'third'
  | 'winners'
  | 'losers'
  | 'final'
  | 'reset'
  | 'rr'
  | 'swiss'
  | 'playoff';

/** Where a match slot's player comes from (spec: sourceA / sourceB). */
export type Source =
  | { t: 'player'; id: string }
  | { t: 'bye' }
  | { t: 'winner'; m: string }
  | { t: 'loser'; m: string }
  | { t: 'group'; g: string; pos: number }
  | { t: 'rank'; ctx: string; pos: number };

export interface MatchDef {
  id: string;
  stage: Stage;
  round: number;
  slot: number;
  /** Global schedule round, used for "Round N" and ordering a player's schedule. */
  time: number;
  /** Short name used in placeholders: "QF1", "W1-3", "L final". */
  label: string;
  roundTitle: string;
  group?: string;
  a: Source;
  b: Source;
}

export type Side = { kind: 'player'; id: string } | { kind: 'bye' } | { kind: 'tbd'; text: string };

/**
 * tbd: a player is not known yet · ready: both known, no result · done: result recorded
 * walkover: one side is a bye, the other advances · void: both sides are byes
 * skipped: grand-final reset that turned out not to be needed
 */
export type MatchState = 'tbd' | 'ready' | 'done' | 'walkover' | 'void' | 'skipped';

export interface MatchView extends MatchDef {
  sideA: Side;
  sideB: Side;
  state: MatchState;
  winnerId: string | null;
  loserId: string | null;
  scoreA: number | null;
  scoreB: number | null;
  challengeUrl: string | null;
  /** A match that depends on this one already has a result, so this result can't change. */
  locked: boolean;
}

export interface StandingRow {
  playerId: string;
  pos: number;
  played: number;
  wins: number;
  losses: number;
  byes: number;
  points: number;
  /** Still level after wins, head-to-head and points: waiting for the admin's coin flip. */
  tied: boolean;
}

export interface Standings {
  ctx: string;
  rows: StandingRow[];
  complete: boolean;
  unresolved: string[][];
}

export interface RoundView {
  n: number;
  title: string;
  time: number;
  matchIds: string[];
  resting: string[];
}

export interface GroupView {
  letter: string;
  ctx: string;
  playerIds: string[];
  rounds: RoundView[];
  standings: Standings;
  advance: number;
}

export interface BracketView {
  key: string;
  title: string;
  note: string;
  columns: { title: string; matchIds: string[] }[];
  /** Draw a "Champion" column after the last one. */
  champion?: boolean;
}

export interface Tie {
  ctx: string;
  title: string;
  playerIds: string[];
}

export interface TournamentView {
  style: Style;
  settings: StyleSettings;
  n: number;
  seeded: string[];
  seedOf: Record<string, number>;
  nameOf: Record<string, string>;
  matches: MatchView[];
  byId: Record<string, MatchView>;
  groups: GroupView[];
  brackets: BracketView[];
  /** Round robin or Swiss rounds. */
  rounds: RoundView[];
  /** Swiss rounds not paired yet. */
  pendingRounds: number[];
  /** Overall table for round robin and Swiss. */
  table: Standings | null;
  /** How many places of the overall table go on to a knockout or playoff. */
  tableCut: number | null;
  championId: string | null;
  finished: boolean;
  /** Earliest schedule round that still has a match to play. */
  currentTime: number | null;
  ties: Tie[];
}

export interface EngineInput {
  style: Style;
  settings: StyleSettings;
  players: PlayerRecord[];
  results: Record<string, ResultRecord>;
  coinFlips: Record<string, Record<string, number>>;
}

const TERMINAL: ReadonlySet<MatchState> = new Set(['done', 'walkover', 'void', 'skipped']);
export const isTerminal = (m: MatchView) => TERMINAL.has(m.state);

export function ordinal(n: number): string {
  const t = n % 100;
  if (t >= 11 && t <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

/** Players by seed; players without a seed (lobby, late additions) follow in join order. */
export function seededOrder(players: readonly PlayerRecord[]): string[] {
  const seeded = players.filter((p) => p.seed != null).sort((a, b) => a.seed! - b.seed!);
  const rest = players.filter((p) => p.seed == null).sort((a, b) => a.joinedAt - b.joinedAt);
  return [...seeded, ...rest].map((p) => p.id);
}

const P = (id: string): Source => ({ t: 'player', id });
const BYE: Source = { t: 'bye' };
const W = (m: string): Source => ({ t: 'winner', m });
const L = (m: string): Source => ({ t: 'loser', m });
const tbd = (text: string): Side => ({ kind: 'tbd', text });

export function winnerOf(m: MatchView | undefined): string | null {
  return m && (m.state === 'done' || m.state === 'walkover') ? m.winnerId : null;
}

function settle(def: MatchDef, sideA: Side, sideB: Side, rec: ResultRecord | undefined): MatchView {
  const view: MatchView = {
    ...def,
    sideA,
    sideB,
    state: 'tbd',
    winnerId: null,
    loserId: null,
    scoreA: null,
    scoreB: null,
    challengeUrl: null,
    locked: false,
  };
  if (sideA.kind === 'bye' && sideB.kind === 'bye') view.state = 'void';
  else if (sideA.kind === 'bye' && sideB.kind === 'player') {
    view.state = 'walkover';
    view.winnerId = sideB.id;
  } else if (sideB.kind === 'bye' && sideA.kind === 'player') {
    view.state = 'walkover';
    view.winnerId = sideA.id;
  } else if (sideA.kind === 'player' && sideB.kind === 'player') {
    view.state = 'ready';
    // A record only counts if it was entered for exactly these two players.
    if (rec && rec.pa === sideA.id && rec.pb === sideB.id) {
      view.challengeUrl = rec.challengeUrl ?? null;
      if (rec.winnerId === sideA.id || rec.winnerId === sideB.id) {
        view.state = 'done';
        view.winnerId = rec.winnerId;
        view.loserId = rec.winnerId === sideA.id ? sideB.id : sideA.id;
        view.scoreA = rec.scoreA ?? null;
        view.scoreB = rec.scoreB ?? null;
      }
    }
  }
  return view;
}

class Builder {
  readonly matches: MatchView[] = [];
  readonly byId: Record<string, MatchView> = {};
  readonly groupStandings = new Map<string, Standings>();
  readonly rankTables = new Map<string, Standings>();
  readonly rankFeeders = new Map<string, string[]>();
  private readonly groupMatches = new Map<string, string[]>();
  private readonly deps = new Map<string, Set<string>>();

  constructor(private readonly results: Record<string, ResultRecord>) {}

  link(from: string, to: string) {
    let s = this.deps.get(from);
    if (!s) this.deps.set(from, (s = new Set()));
    s.add(to);
  }

  linkAll(from: readonly string[], to: string) {
    for (const f of from) this.link(f, to);
  }

  registerGroup(letter: string, matchIds: string[]) {
    this.groupMatches.set(letter, matchIds);
  }

  resolve(src: Source): Side {
    switch (src.t) {
      case 'player':
        return { kind: 'player', id: src.id };
      case 'bye':
        return { kind: 'bye' };
      case 'winner': {
        const m = this.byId[src.m];
        if (m.state === 'done' || m.state === 'walkover') return { kind: 'player', id: m.winnerId! };
        if (m.state === 'void') return { kind: 'bye' };
        return tbd(`Winner ${m.label}`);
      }
      case 'loser': {
        const m = this.byId[src.m];
        if (m.state === 'done') return { kind: 'player', id: m.loserId! };
        if (m.state === 'walkover' || m.state === 'void') return { kind: 'bye' };
        return tbd(`Loser ${m.label}`);
      }
      case 'group':
        return this.positionSide(this.groupStandings.get(src.g), src.pos, `${ordinal(src.pos)} Group ${src.g}`);
      case 'rank':
        return this.positionSide(
          this.rankTables.get(src.ctx),
          src.pos,
          src.ctx === 'swiss' ? `Swiss #${src.pos}` : `${ordinal(src.pos)} in table`,
        );
    }
  }

  private positionSide(st: Standings | undefined, pos: number, text: string): Side {
    if (!st || !st.complete) return tbd(text);
    const row = st.rows[pos - 1];
    if (!row) return { kind: 'bye' };
    return row.tied ? tbd(text) : { kind: 'player', id: row.playerId };
  }

  add(def: MatchDef): MatchView {
    for (const src of [def.a, def.b]) {
      if (src.t === 'winner' || src.t === 'loser') this.link(src.m, def.id);
      else if (src.t === 'group') this.linkAll(this.groupMatches.get(src.g) ?? [], def.id);
      else if (src.t === 'rank') this.linkAll(this.rankFeeders.get(src.ctx) ?? [], def.id);
    }
    return this.push(settle(def, this.resolve(def.a), this.resolve(def.b), this.results[def.id]));
  }

  /** Grand-final reset: only played if the losers-bracket side wins the grand final. */
  addReset(def: MatchDef, gf: MatchView): MatchView {
    this.link(gf.id, def.id);
    if (gf.state !== 'done') {
      return this.push(settle(def, tbd('Grand final rematch'), tbd('only if needed'), undefined));
    }
    if (gf.sideA.kind === 'player' && gf.winnerId === gf.sideA.id) {
      return this.push({ ...settle(def, gf.sideA, gf.sideB, undefined), state: 'skipped' });
    }
    return this.push(settle(def, gf.sideA, gf.sideB, this.results[def.id]));
  }

  private push(view: MatchView): MatchView {
    this.matches.push(view);
    this.byId[view.id] = view;
    return view;
  }

  computeLocks() {
    const memo = new Map<string, boolean>();
    const visit = (id: string): boolean => {
      const known = memo.get(id);
      if (known !== undefined) return known;
      memo.set(id, false);
      let locked = false;
      for (const d of this.deps.get(id) ?? []) {
        const m = this.byId[d];
        if (m && (m.state === 'done' || visit(d))) {
          locked = true;
          break;
        }
      }
      memo.set(id, locked);
      return locked;
    };
    for (const m of this.matches) m.locked = visit(m.id);
  }
}

/**
 * Standings with the spec's tiebreaks: wins → head-to-head (re-applied inside
 * smaller tied sets) → total GeoGuessr points → the admin's coin flip.
 */
export function computeStandings(
  ctx: string,
  playerIds: readonly string[],
  matches: readonly MatchView[],
  flips: Record<string, number> | undefined,
  byeIsWin: boolean,
): Standings {
  const stat = new Map<string, StandingRow>(
    playerIds.map((id) => [
      id,
      { playerId: id, pos: 0, played: 0, wins: 0, losses: 0, byes: 0, points: 0, tied: false },
    ]),
  );
  const h2h = new Map<string, number>();
  for (const m of matches) {
    if (m.state === 'done' && m.winnerId && m.loserId) {
      const w = stat.get(m.winnerId);
      const l = stat.get(m.loserId);
      if (!w || !l) continue;
      w.played++;
      l.played++;
      w.wins++;
      l.losses++;
      if (m.sideA.kind === 'player') stat.get(m.sideA.id)!.points += m.scoreA ?? 0;
      if (m.sideB.kind === 'player') stat.get(m.sideB.id)!.points += m.scoreB ?? 0;
      const k = `${m.winnerId}>${m.loserId}`;
      h2h.set(k, (h2h.get(k) ?? 0) + 1);
    } else if (m.state === 'walkover' && byeIsWin && m.winnerId) {
      const w = stat.get(m.winnerId);
      if (w) {
        w.wins++;
        w.byes++;
      }
    }
  }

  const seedIdx = new Map(playerIds.map((id, i) => [id, i]));
  const bySeed = (a: string, b: string) => seedIdx.get(a)! - seedIdx.get(b)!;
  const clusterBy = (ids: readonly string[], key: (id: string) => number): string[][] => {
    const buckets = new Map<number, string[]>();
    for (const id of ids) {
      const k = key(id);
      const list = buckets.get(k);
      if (list) list.push(id);
      else buckets.set(k, [id]);
    }
    return [...buckets.entries()].sort((x, y) => y[0] - x[0]).map(([, c]) => c.sort(bySeed));
  };
  const h2hWins = (id: string, cluster: readonly string[]) =>
    cluster.reduce((sum, o) => sum + (o === id ? 0 : (h2h.get(`${id}>${o}`) ?? 0)), 0);
  const coin = (c: string[]): string[][] =>
    flips && c.every((id) => typeof flips[id] === 'number') ? clusterBy(c, (id) => flips[id]) : [c];
  const breakTie = (cluster: string[], useH2H: boolean): string[][] => {
    if (cluster.length < 2) return [cluster];
    if (useH2H) {
      const sub = clusterBy(cluster, (id) => h2hWins(id, cluster));
      if (sub.length > 1) return sub.flatMap((c) => breakTie(c, true));
    }
    return clusterBy(cluster, (id) => stat.get(id)!.points).flatMap((c) => (c.length < 2 ? [c] : coin(c)));
  };

  const clusters = clusterBy(playerIds, (id) => stat.get(id)!.wins).flatMap((c) => breakTie(c, true));
  const rows: StandingRow[] = [];
  const unresolved: string[][] = [];
  for (const c of clusters) {
    if (c.length > 1) unresolved.push(c);
    for (const id of c) {
      const row = stat.get(id)!;
      row.tied = c.length > 1;
      row.pos = rows.length + 1;
      rows.push(row);
    }
  }
  return { ctx, rows, complete: matches.every(isTerminal), unresolved };
}

const koTitle = (count: number) =>
  count === 1 ? 'Final' : count === 2 ? 'Semi-finals' : count === 4 ? 'Quarter-finals' : `Round of ${count * 2}`;
const koLabel = (count: number, i: number) =>
  count === 1 ? 'Final' : count === 2 ? `SF${i}` : count === 4 ? `QF${i}` : `R${count * 2}-${i}`;

/** Single-elimination bracket; entrants[i] is seed i+1. Byes go to the top seeds. */
function buildBracket(
  b: Builder,
  entrants: readonly Source[],
  o: { prefix: string; stage: Stage; timeOffset: number; thirdPlace: boolean },
): { columns: BracketView['columns']; finalId: string; thirdId: string | null } {
  const q = entrants.length;
  const size = nextPow2(q);
  const k = log2ceil(size);
  const seedSrc = (s: number): Source => (s <= q ? entrants[s - 1] : BYE);
  const pairs = firstRoundPairs(size);
  const columns: BracketView['columns'] = [];
  let prev: string[] = [];
  for (let r = 1; r <= k; r++) {
    const count = size / 2 ** r;
    const ids: string[] = [];
    for (let i = 1; i <= count; i++) {
      const a = r === 1 ? seedSrc(pairs[i - 1][0]) : W(prev[2 * i - 2]);
      const c = r === 1 ? seedSrc(pairs[i - 1][1]) : W(prev[2 * i - 1]);
      const m = b.add({
        id: `${o.prefix}${r}-${i}`,
        stage: o.stage,
        round: r,
        slot: i,
        time: o.timeOffset + r,
        label: koLabel(count, i),
        roundTitle: koTitle(count),
        a,
        b: c,
      });
      ids.push(m.id);
    }
    columns.push({ title: koTitle(count), matchIds: ids });
    prev = ids;
  }
  let thirdId: string | null = null;
  if (o.thirdPlace && k >= 2) {
    const sf = columns[k - 2].matchIds;
    thirdId = b.add({
      id: `${o.prefix}3P`,
      stage: 'third',
      round: k,
      slot: 2,
      time: o.timeOffset + k,
      label: 'Third place',
      roundTitle: 'Third-place match',
      a: L(sf[0]),
      b: L(sf[1]),
    }).id;
  }
  return { columns, finalId: prev[0], thirdId };
}

function thirdPlaceBracket(id: string | null): BracketView[] {
  return id
    ? [{ key: 'third', title: 'Third-place match', note: 'Losing semi-finalists play off', columns: [{ title: 'Third place', matchIds: [id] }] }]
    : [];
}

function buildGroups(b: Builder, v: TournamentView, flips: EngineInput['coinFlips']) {
  const { groupSize, advance, thirdPlace } = v.settings.groups;
  const { count } = groupLayout(v.n, groupSize);
  const groups = snakeGroups(v.seeded, count);
  const letters = groups.map((_, gi) => groupLetter(gi));
  let maxRounds = 0;

  groups.forEach((ids, gi) => {
    const letter = letters[gi];
    const ctx = `group:${letter}`;
    const schedule = circleRounds(ids);
    maxRounds = Math.max(maxRounds, schedule.length);
    const rounds: RoundView[] = [];
    const all: string[] = [];
    schedule.forEach((r, ri) => {
      const matchIds = r.pairs.map(
        ([x, y], si) =>
          b.add({
            id: `G${letter}-${ri + 1}-${si + 1}`,
            stage: 'group',
            group: letter,
            round: ri + 1,
            slot: si + 1,
            time: ri + 1,
            label: `${letter}${ri + 1}-${si + 1}`,
            roundTitle: `Group ${letter}`,
            a: P(x),
            b: P(y),
          }).id,
      );
      all.push(...matchIds);
      rounds.push({ n: ri + 1, title: `Round ${ri + 1}`, time: ri + 1, matchIds, resting: r.resting });
    });
    b.registerGroup(letter, all);
    const standings = computeStandings(ctx, ids, all.map((id) => b.byId[id]), flips[ctx], false);
    b.groupStandings.set(letter, standings);
    v.groups.push({ letter, ctx, playerIds: ids, rounds, standings, advance });
    if (standings.complete) {
      for (const c of standings.unresolved) v.ties.push({ ctx, title: `Group ${letter}`, playerIds: c });
    }
  });

  const q = count * advance;
  if (q >= 2) {
    const entrants = knockoutSeeding(count, advance).map(
      ({ group, pos }): Source => ({ t: 'group', g: letters[group], pos }),
    );
    const br = buildBracket(b, entrants, { prefix: 'K', stage: 'ko', timeOffset: maxRounds, thirdPlace });
    const size = nextPow2(q);
    v.brackets.push({
      key: 'ko',
      title: 'Knockout',
      note: `${q} players · seeded from group positions${size > q ? ` · ${size - q} byes` : ''}`,
      columns: br.columns,
      champion: true,
    });
    v.brackets.push(...thirdPlaceBracket(br.thirdId));
    v.championId = winnerOf(b.byId[br.finalId]);
  } else {
    const st = b.groupStandings.get(letters[0]);
    const top = st?.rows[0];
    v.championId = st?.complete && top && !top.tied ? top.playerId : null;
  }
}

function buildSingle(b: Builder, v: TournamentView) {
  const size = nextPow2(v.n);
  const br = buildBracket(b, v.seeded.map(P), {
    prefix: 'R',
    stage: 'ko',
    timeOffset: 0,
    thirdPlace: v.settings.single.thirdPlace,
  });
  v.brackets.push({
    key: 'main',
    title: 'Bracket',
    note: `Seeded 1 vs ${size}, 2 vs ${size - 1} …${size > v.n ? ` · ${size - v.n} byes` : ''}`,
    columns: br.columns,
    champion: true,
  });
  v.brackets.push(...thirdPlaceBracket(br.thirdId));
  v.championId = winnerOf(b.byId[br.finalId]);
}

function buildDouble(b: Builder, v: TournamentView) {
  const size = nextPow2(v.n);
  const k = log2ceil(size);
  const pairs = firstRoundPairs(size);
  const seedSrc = (s: number): Source => (s <= v.n ? P(v.seeded[s - 1]) : BYE);

  // Winners bracket
  const wb: string[][] = [];
  const wCols: BracketView['columns'] = [];
  for (let r = 1; r <= k; r++) {
    const count = size / 2 ** r;
    const title = r === k ? 'W final' : r === k - 1 ? 'W semi-finals' : `W round ${r}`;
    const ids: string[] = [];
    for (let i = 1; i <= count; i++) {
      ids.push(
        b.add({
          id: `W${r}-${i}`,
          stage: 'winners',
          round: r,
          slot: i,
          time: r,
          label: r === k ? 'W final' : `W${r}-${i}`,
          roundTitle: title,
          a: r === 1 ? seedSrc(pairs[i - 1][0]) : W(wb[r - 2][2 * i - 2]),
          b: r === 1 ? seedSrc(pairs[i - 1][1]) : W(wb[r - 2][2 * i - 1]),
        }).id,
      );
    }
    wb.push(ids);
    wCols.push({ title, matchIds: ids });
  }

  // Losers bracket: 2(k-1) rounds. Odd rounds pair survivors; even rounds take the
  // losers of the next winners round, in reverse order to delay rematches.
  const lb: string[][] = [];
  const lCols: BracketView['columns'] = [];
  const lRounds = 2 * (k - 1);
  for (let r = 1; r <= lRounds; r++) {
    const isLast = r === lRounds;
    const title = isLast ? 'L final' : `L round ${r}`;
    const ids: string[] = [];
    let count: number;
    let src: (i: number) => [Source, Source];
    if (r === 1) {
      count = size / 4;
      src = (i) => [L(wb[0][2 * i - 2]), L(wb[0][2 * i - 1])];
    } else if (r % 2 === 0) {
      const j = r / 2;
      count = size / 2 ** (j + 1);
      src = (i) => [W(lb[r - 2][i - 1]), L(wb[j][count - i])];
    } else {
      const j = (r - 1) / 2;
      count = size / 2 ** (j + 2);
      src = (i) => [W(lb[r - 2][2 * i - 2]), W(lb[r - 2][2 * i - 1])];
    }
    for (let i = 1; i <= count; i++) {
      const [a, c] = src(i);
      ids.push(
        b.add({
          id: `L${r}-${i}`,
          stage: 'losers',
          round: r,
          slot: i,
          time: r + 1,
          label: isLast ? 'L final' : `L${r}-${i}`,
          roundTitle: title,
          a,
          b: c,
        }).id,
      );
    }
    lb.push(ids);
    lCols.push({ title, matchIds: ids });
  }

  const lbChampion = k === 1 ? L(wb[0][0]) : W(lb[lRounds - 1][0]);
  const gf = b.add({
    id: 'GF',
    stage: 'final',
    round: 1,
    slot: 1,
    time: 2 * k,
    label: 'Grand final',
    roundTitle: 'Grand final',
    a: W(wb[k - 1][0]),
    b: lbChampion,
  });
  const reset = v.settings.double.reset;
  const gfCols: BracketView['columns'] = [{ title: 'Grand final', matchIds: [gf.id] }];
  let champion = winnerOf(gf);
  if (reset) {
    const gf2 = b.addReset(
      {
        id: 'GF2',
        stage: 'reset',
        round: 2,
        slot: 1,
        time: 2 * k + 1,
        label: 'Reset',
        roundTitle: 'Grand final reset',
        a: W(gf.id),
        b: L(gf.id),
      },
      gf,
    );
    gfCols.push({ title: 'Reset (if needed)', matchIds: [gf2.id] });
    champion = gf2.state === 'skipped' ? winnerOf(gf) : gf2.state === 'done' ? gf2.winnerId : null;
  }

  v.brackets.push({ key: 'winners', title: 'Winners bracket', note: 'Losers drop to the losers bracket', columns: wCols });
  if (lCols.length) {
    v.brackets.push({ key: 'losers', title: 'Losers bracket', note: 'Second loss eliminates', columns: lCols });
  }
  v.brackets.push({
    key: 'final',
    title: 'Grand final',
    note: reset ? 'If the losers-bracket winner wins, a reset match decides it' : 'One match for the cup',
    columns: gfCols,
    champion: true,
  });
  v.championId = champion;
}

/** Everyone plays everyone `legs` times. The table (context "rr") can feed a knockout. */
function playRoundRobin(b: Builder, v: TournamentView, flips: EngineInput['coinFlips'], legs: number): Standings {
  const schedule = circleRounds(v.seeded);
  const per = schedule.length;
  const all: string[] = [];
  for (let leg = 0; leg < legs; leg++) {
    schedule.forEach((r, ri) => {
      const rn = leg * per + ri + 1;
      const matchIds = r.pairs.map(([x, y], si) => {
        const id = b.add({
          id: `RR-${rn}-${si + 1}`,
          stage: 'rr',
          round: rn,
          slot: si + 1,
          time: rn,
          label: `R${rn}-${si + 1}`,
          roundTitle: `Round ${rn}`,
          // Second leg: home and away swapped.
          a: P(leg ? y : x),
          b: P(leg ? x : y),
        }).id;
        all.push(id);
        return id;
      });
      v.rounds.push({ n: rn, title: `Round ${rn}`, time: rn, matchIds, resting: r.resting });
    });
  }
  const table = computeStandings('rr', v.seeded, all.map((id) => b.byId[id]), flips.rr, false);
  v.table = table;
  b.rankTables.set('rr', table);
  b.rankFeeders.set('rr', all);
  return table;
}

function buildRoundRobin(b: Builder, v: TournamentView, flips: EngineInput['coinFlips']) {
  const table = playRoundRobin(b, v, flips, v.settings.rr.legs);
  if (table.complete) {
    for (const c of table.unresolved) v.ties.push({ ctx: 'rr', title: 'Round robin table', playerIds: c });
    const top = table.rows[0];
    v.championId = top && !top.tied ? top.playerId : null;
  }
}

/** Round robin, then the top of the table plays a knockout seeded by finishing position. */
function buildRoundRobinKnockout(b: Builder, v: TournamentView, flips: EngineInput['coinFlips']) {
  const { legs, advance: q, thirdPlace } = v.settings.rrko;
  const table = playRoundRobin(b, v, flips, legs);
  v.tableCut = q;
  if (table.complete) {
    // Only ties that decide who qualifies, or where they are seeded, need the admin's coin flip.
    const posOf = new Map(table.rows.map((r) => [r.playerId, r.pos]));
    for (const c of table.unresolved) {
      if (c.some((id) => posOf.get(id)! <= q)) v.ties.push({ ctx: 'rr', title: 'Round robin table', playerIds: c });
    }
  }
  const entrants = Array.from({ length: q }, (_, i): Source => ({ t: 'rank', ctx: 'rr', pos: i + 1 }));
  const br = buildBracket(b, entrants, { prefix: 'K', stage: 'ko', timeOffset: v.rounds.length, thirdPlace });
  const byes = nextPow2(q) - q;
  v.brackets.push({
    key: 'ko',
    title: 'Knockout',
    note: `Top ${q} of the table, seeded by finishing position${byes ? ` · ${byes} bye${byes === 1 ? '' : 's'} for the top places` : ''}`,
    columns: br.columns,
    champion: true,
  });
  v.brackets.push(...thirdPlaceBracket(br.thirdId));
  v.championId = winnerOf(b.byId[br.finalId]);
}

function buildSwiss(b: Builder, v: TournamentView, flips: EngineInput['coinFlips']) {
  const totalRounds = v.settings.swiss.rounds!;
  const seedIdx = new Map(v.seeded.map((id, i) => [id, i]));
  const played = new Set<string>();
  const hadBye = new Set<string>();
  const all: string[] = [];
  let prev: string[] = [];

  for (let r = 1; r <= totalRounds; r++) {
    if (r > 1 && !prev.every((id) => isTerminal(b.byId[id]))) {
      for (let p = r; p <= totalRounds; p++) v.pendingRounds.push(p);
      break;
    }
    let pairing;
    if (r === 1) pairing = swissFirstRound(v.seeded);
    else {
      const st = computeStandings('swiss', v.seeded, all.map((id) => b.byId[id]), undefined, true);
      const row = new Map(st.rows.map((x) => [x.playerId, x]));
      const ranked = v.seeded
        .slice()
        .sort(
          (x, y) =>
            row.get(y)!.wins - row.get(x)!.wins ||
            row.get(y)!.points - row.get(x)!.points ||
            seedIdx.get(x)! - seedIdx.get(y)!,
        );
      pairing = swissPairRound(ranked, played, hadBye);
    }
    const ids: string[] = [];
    const base = { stage: 'swiss' as const, round: r, time: r, roundTitle: `Swiss round ${r}` };
    pairing.pairs.forEach(([x, y], i) => {
      played.add(pairKey(x, y));
      const m = b.add({ ...base, id: `S-${r}-${i + 1}`, slot: i + 1, label: `S${r}-${i + 1}`, a: P(x), b: P(y) });
      ids.push(m.id);
    });
    if (pairing.bye) {
      hadBye.add(pairing.bye);
      const m = b.add({ ...base, id: `S-${r}-bye`, slot: ids.length + 1, label: `S${r} bye`, a: P(pairing.bye), b: BYE });
      ids.push(m.id);
    }
    // Every match of a round depends on every result of the round before.
    for (const id of ids) b.linkAll(prev, id);
    v.rounds.push({ n: r, title: `Round ${r}`, time: r, matchIds: ids, resting: [] });
    all.push(...ids);
    prev = ids;
  }

  const table = computeStandings('swiss', v.seeded, all.map((id) => b.byId[id]), flips.swiss, true);
  table.complete = table.complete && v.pendingRounds.length === 0;
  v.table = table;
  b.rankTables.set('swiss', table);
  b.rankFeeders.set('swiss', prev);
  if (table.complete) {
    for (const c of table.unresolved) v.ties.push({ ctx: 'swiss', title: 'Swiss table', playerIds: c });
  }

  if (v.settings.swiss.topCut && v.n >= 4) {
    v.tableCut = 4;
    const rank = (pos: number): Source => ({ t: 'rank', ctx: 'swiss', pos });
    const base = { stage: 'playoff' as const, roundTitle: 'Playoff' };
    const sf1 = b.add({ ...base, id: 'PO-SF1', round: 1, slot: 1, time: totalRounds + 1, label: 'Playoff SF1', roundTitle: 'Playoff semi-final', a: rank(1), b: rank(4) });
    const sf2 = b.add({ ...base, id: 'PO-SF2', round: 1, slot: 2, time: totalRounds + 1, label: 'Playoff SF2', roundTitle: 'Playoff semi-final', a: rank(2), b: rank(3) });
    const f = b.add({ ...base, id: 'PO-F', round: 2, slot: 1, time: totalRounds + 2, label: 'Playoff final', roundTitle: 'Playoff final', a: W(sf1.id), b: W(sf2.id) });
    v.brackets.push({
      key: 'playoff',
      title: 'Top 4 playoff',
      note: 'Swiss #1 v #4 and #2 v #3 once all rounds are played',
      columns: [
        { title: 'Semi-finals', matchIds: [sf1.id, sf2.id] },
        { title: 'Final', matchIds: [f.id] },
      ],
      champion: true,
    });
    v.championId = winnerOf(f);
  } else if (table.complete) {
    const top = table.rows[0];
    v.championId = top && !top.tied ? top.playerId : null;
  }
}

/** Derives the full plan and live state for a style (defaults to the tournament's style). */
export function computeView(input: EngineInput, style: Style = input.style): TournamentView {
  const seeded = seededOrder(input.players);
  const n = seeded.length;
  const b = new Builder(input.results);
  const v: TournamentView = {
    style,
    settings: effectiveSettings(input.settings, n),
    n,
    seeded,
    seedOf: Object.fromEntries(seeded.map((id, i) => [id, i + 1])),
    nameOf: Object.fromEntries(input.players.map((p) => [p.id, p.name])),
    matches: b.matches,
    byId: b.byId,
    groups: [],
    brackets: [],
    rounds: [],
    pendingRounds: [],
    table: null,
    tableCut: null,
    championId: null,
    finished: false,
    currentTime: null,
    ties: [],
  };
  if (n >= 2) {
    const flips = input.coinFlips ?? {};
    if (style === 'groups') buildGroups(b, v, flips);
    else if (style === 'single') buildSingle(b, v);
    else if (style === 'double') buildDouble(b, v);
    else if (style === 'rr') buildRoundRobin(b, v, flips);
    else if (style === 'rrko') buildRoundRobinKnockout(b, v, flips);
    else buildSwiss(b, v, flips);
  }
  b.computeLocks();
  for (const m of b.matches) {
    if (m.state === 'ready' && (v.currentTime === null || m.time < v.currentTime)) v.currentTime = m.time;
  }
  v.finished = v.championId !== null && v.pendingRounds.length === 0 && b.matches.every(isTerminal);
  return v;
}

/** One-paragraph description of the generated plan (Plan page header). */
export function describePlan(v: TournamentView): string {
  const { matches, rounds } = summarize(v.style, v.settings, v.n);
  if (v.n < 2) return 'At least 2 players are needed for a plan.';
  switch (v.style) {
    case 'groups': {
      const g = v.groups.length;
      const sizes = v.groups.map((x) => x.playerIds.length);
      const min = Math.min(...sizes);
      const max = Math.max(...sizes);
      const groupRounds = Math.max(...v.groups.map((x) => x.rounds.length));
      const adv = v.settings.groups.advance;
      const q = g * adv;
      return (
        `${g} group${g === 1 ? '' : 's'} of ${min === max ? min : `${min}–${max}`} play a round robin (${groupRounds} round${groupRounds === 1 ? '' : 's'}). ` +
        (q >= 2
          ? `The top ${adv} of each group go into a ${q}-player knockout. `
          : 'The group winner takes the cup. ') +
        `${matches} matches in total.`
      );
    }
    case 'single':
      return `One loss and you are out. ${rounds} round${rounds === 1 ? '' : 's'}, ${matches} matches, the quickest way to a champion.`;
    case 'double':
      return `Nobody is out until their second loss. Winners and losers brackets meet in a grand final. Up to ${matches} matches.`;
    case 'rr':
      return `Everyone plays everyone${v.settings.rr.legs === 2 ? ' twice' : ' once'}: ${rounds} rounds, ${matches} matches. The table decides the winner; head-to-head breaks ties.`;
    case 'rrko': {
      const { legs, advance: q } = v.settings.rrko;
      const byes = nextPow2(q) - q;
      const ko =
        q === 2
          ? 'Then the top 2 of the table play the final.'
          : `Then the top ${q} of the table play a knockout seeded by finishing position${byes ? `, the top ${byes} with a bye` : ''}; 1st and 2nd can only meet in the final.`;
      return `Everyone plays everyone${legs === 2 ? ' twice' : ' once'} over ${v.rounds.length} round${v.rounds.length === 1 ? '' : 's'}. ${ko} ${matches} matches in total.`;
    }
    case 'swiss': {
      const r = v.settings.swiss.rounds!;
      const cut = v.settings.swiss.topCut && v.n >= 4;
      return `${r} Swiss rounds, ${matches} matches. Everyone plays every round; best record wins, total GeoGuessr points break ties.${cut ? ' The top 4 finish with a playoff.' : ''}`;
    }
  }
}
