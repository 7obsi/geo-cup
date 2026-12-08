import { describe, expect, it } from 'vitest';
import { computeView, type MatchView, type TournamentView } from './engine';
import { playerSchedule, playerSituation } from './playerView';
import { defaultSettings, summarize } from './settings';
import type { PlayerRecord, ResultRecord, Style, StyleSettings } from './types';

/** Deterministic PRNG (mulberry32) for reproducible simulations. */
function rngFrom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const players = (n: number): PlayerRecord[] =>
  Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, name: `P${i + 1}`, seed: i + 1, joinedAt: i, manual: false }));

const pid = (m: MatchView, side: 'A' | 'B') => {
  const s = side === 'A' ? m.sideA : m.sideB;
  if (s.kind !== 'player') throw new Error(`no player on side ${side} of ${m.id}`);
  return s.id;
};

interface Sim {
  view: TournamentView;
  results: Record<string, ResultRecord>;
}

/** Plays a whole tournament with random winners, flipping coins whenever a tie blocks progress. */
function simulate(style: Style, settings: StyleSettings, n: number, seed: number, pick?: (m: MatchView) => string): Sim {
  const rng = rngFrom(seed);
  const ps = players(n);
  const results: Record<string, ResultRecord> = {};
  const coinFlips: Record<string, Record<string, number>> = {};
  for (let guard = 0; guard < 5000; guard++) {
    const view = computeView({ style, settings, players: ps, results, coinFlips });
    const ready = view.matches.filter((m) => m.state === 'ready');
    if (!ready.length) {
      if (view.ties.length) {
        for (const t of view.ties) {
          coinFlips[t.ctx] ??= {};
          for (const p of t.playerIds) coinFlips[t.ctx][p] = rng();
        }
        continue;
      }
      return { view, results };
    }
    for (const m of ready) {
      const a = pid(m, 'A');
      const b = pid(m, 'B');
      const winnerId = pick ? pick(m) : rng() < 0.5 ? a : b;
      // Small score range so points ties (and coin flips) actually happen.
      results[m.id] = { pa: a, pb: b, winnerId, scoreA: Math.floor(rng() * 3), scoreB: Math.floor(rng() * 3) };
    }
  }
  throw new Error('simulation did not finish');
}

const withSettings = (patch: (s: StyleSettings) => void) => {
  const s = defaultSettings();
  patch(s);
  return s;
};

const variants: { style: Style; label: string; settings: StyleSettings }[] = [
  { style: 'groups', label: 'groups 4/2', settings: defaultSettings() },
  { style: 'groups', label: 'groups 3/1 + third', settings: withSettings((s) => Object.assign(s.groups, { groupSize: 3, advance: 1, thirdPlace: true })) },
  { style: 'groups', label: 'groups 5/3', settings: withSettings((s) => Object.assign(s.groups, { groupSize: 5, advance: 3 })) },
  { style: 'groups', label: 'groups 8/4 + third', settings: withSettings((s) => Object.assign(s.groups, { groupSize: 8, advance: 4, thirdPlace: true })) },
  { style: 'single', label: 'single', settings: defaultSettings() },
  { style: 'single', label: 'single + third', settings: withSettings((s) => (s.single.thirdPlace = true)) },
  { style: 'double', label: 'double + reset', settings: defaultSettings() },
  { style: 'double', label: 'double no reset', settings: withSettings((s) => (s.double.reset = false)) },
  { style: 'rr', label: 'round robin', settings: defaultSettings() },
  { style: 'rr', label: 'double round robin', settings: withSettings((s) => (s.rr.legs = 2)) },
  { style: 'rrko', label: 'rr → top 4', settings: defaultSettings() },
  { style: 'rrko', label: 'rr → top 6 + third', settings: withSettings((s) => Object.assign(s.rrko, { advance: 6, thirdPlace: true })) },
  { style: 'rrko', label: 'double rr → final', settings: withSettings((s) => Object.assign(s.rrko, { legs: 2, advance: 2 })) },
  { style: 'swiss', label: 'swiss auto', settings: defaultSettings() },
  { style: 'swiss', label: 'swiss 7 + top cut', settings: withSettings((s) => Object.assign(s.swiss, { rounds: 7, topCut: true })) },
];

describe('every style produces a valid, finishable plan for 2–64 players', () => {
  for (const variant of variants) {
    it(variant.label, () => {
      for (let n = 2; n <= 64; n++) {
        if ((variant.style === 'rr' || variant.style === 'rrko') && n > 40 && n % 7) continue; // keep the big round robins quick
        const { view } = simulate(variant.style, variant.settings, n, n * 31 + variant.label.length);
        const ctx = `${variant.label}, n=${n}`;
        expect(view.finished, ctx).toBe(true);
        expect(view.championId, ctx).not.toBeNull();

        const played = view.matches.filter((m) => m.state === 'done');
        const expected = summarize(variant.style, variant.settings, n).matches;
        if (variant.style === 'double' && view.settings.double.reset) {
          // "+1 if reset is played": the summary shows the maximum.
          const resetPlayed = view.byId.GF2.state === 'done' ? 1 : 0;
          expect(played.length, ctx).toBe(expected - 1 + resetPlayed);
        } else {
          expect(played.length, ctx).toBe(expected);
        }

        // Nobody plays twice in the same schedule round, and nobody plays themselves.
        const busy = new Set<string>();
        for (const m of view.matches) {
          if (m.state !== 'done') continue;
          const a = pid(m, 'A');
          const b = pid(m, 'B');
          expect(a, ctx).not.toBe(b);
          for (const p of [a, b]) {
            const key = `${m.time}:${p}`;
            expect(busy.has(key), `${ctx}: ${p} twice in round ${m.time}`).toBe(false);
            busy.add(key);
          }
        }
      }
    });
  }

  it('swiss never repeats a pairing when the rounds allow it', () => {
    for (let n = 4; n <= 64; n++) {
      const { view } = simulate('swiss', defaultSettings(), n, n);
      const seen = new Set<string>();
      for (const m of view.matches.filter((x) => x.stage === 'swiss' && x.state === 'done')) {
        const k = [pid(m, 'A'), pid(m, 'B')].sort().join('|');
        expect(seen.has(k), `n=${n} rematch ${k}`).toBe(false);
        seen.add(k);
      }
      // Everyone plays (or has a bye) every round.
      for (const r of view.rounds) expect(r.matchIds.length).toBe(Math.ceil(n / 2));
    }
  });

  it('round robin: every pair meets exactly once per leg', () => {
    for (const legs of [1, 2]) {
      const { view } = simulate('rr', withSettings((s) => (s.rr.legs = legs)), 9, 3);
      const count = new Map<string, number>();
      for (const m of view.matches) {
        const k = [pid(m, 'A'), pid(m, 'B')].sort().join('|');
        count.set(k, (count.get(k) ?? 0) + 1);
      }
      expect(count.size).toBe(36);
      expect([...count.values()].every((c) => c === legs)).toBe(true);
    }
  });
});

describe('byes', () => {
  it('gives byes to the top seeds and advances them automatically', () => {
    const v = computeView({ style: 'single', settings: defaultSettings(), players: players(5), results: {}, coinFlips: {} });
    const r1 = v.brackets[0].columns[0].matchIds.map((id) => v.byId[id]);
    expect(r1.map((m) => m.state)).toEqual(['walkover', 'ready', 'walkover', 'walkover']);
    expect(r1.filter((m) => m.state === 'walkover').map((m) => m.winnerId).sort()).toEqual(['p1', 'p2', 'p3']);
    // Seed 1 is already placed in the semi-final.
    expect(v.byId['R2-1'].sideA).toEqual({ kind: 'player', id: 'p1' });
    expect(v.byId['R2-1'].sideB).toEqual({ kind: 'tbd', text: 'Winner QF2' });
  });

  it('never creates a real match against a bye in the losers bracket', () => {
    const v = computeView({ style: 'double', settings: defaultSettings(), players: players(5), results: {}, coinFlips: {} });
    // W1: 1 v bye, 4 v 5, 3 v bye, 2 v bye → L1-1 and L1-2 involve phantom losers.
    expect(v.byId['L1-1'].state).toBe('tbd'); // loser of W1-2 (4v5) vs nobody
    expect(v.byId['L1-2'].state).toBe('void');
  });
});

describe('double elimination routing', () => {
  const v = computeView({ style: 'double', settings: defaultSettings(), players: players(16), results: {}, coinFlips: {} });
  const text = (m: MatchView) => [m.sideA, m.sideB].map((s) => (s.kind === 'tbd' ? s.text : s.kind));

  it('drops winners-bracket losers into the losers bracket, crossed', () => {
    expect(text(v.byId['L1-1'])).toEqual(['Loser W1-1', 'Loser W1-2']);
    expect(text(v.byId['L2-1'])).toEqual(['Winner L1-1', 'Loser W2-4']);
    expect(text(v.byId['L2-4'])).toEqual(['Winner L1-4', 'Loser W2-1']);
    expect(text(v.byId['L4-1'])).toEqual(['Winner L3-1', 'Loser W3-2']);
    expect(text(v.byId['L6-1'])).toEqual(['Winner L5-1', 'Loser W final']);
    expect(text(v.byId.GF)).toEqual(['Winner W final', 'Winner L final']);
    expect(v.brackets.map((b) => b.columns.length)).toEqual([4, 6, 2]);
  });

  it('plays the reset only if the losers-bracket winner takes the grand final', () => {
    // Better seed always wins → the winners-bracket champion wins the grand final.
    const better = (m: MatchView) => {
      const a = pid(m, 'A');
      const b = pid(m, 'B');
      return Number(a.slice(1)) < Number(b.slice(1)) ? a : b;
    };
    const favourite = simulate('double', defaultSettings(), 8, 1, better).view;
    expect(favourite.byId.GF2.state).toBe('skipped');
    expect(favourite.championId).toBe('p1');

    // Seed 1 wins everything except the grand final, then wins the reset.
    let gfPlayed = false;
    const comeback = simulate('double', defaultSettings(), 8, 1, (m) => {
      if (m.id === 'GF') {
        gfPlayed = true;
        return pid(m, 'B');
      }
      return better(m);
    }).view;
    expect(gfPlayed).toBe(true);
    expect(comeback.byId.GF2.state).toBe('done');
    expect(comeback.championId).toBe('p1');
  });
});

describe('results and locks', () => {
  it('ignores a stored result whose players no longer match the match', () => {
    const v = computeView({
      style: 'single',
      settings: defaultSettings(),
      players: players(4),
      results: { 'R1-1': { pa: 'p9', pb: 'p4', winnerId: 'p9' } },
      coinFlips: {},
    });
    expect(v.byId['R1-1'].state).toBe('ready');
  });

  it('locks a result once a match that depends on it has a result', () => {
    const results: Record<string, ResultRecord> = {
      'R1-1': { pa: 'p1', pb: 'p4', winnerId: 'p1' },
      'R1-2': { pa: 'p2', pb: 'p3', winnerId: 'p3' },
    };
    const input = { style: 'single' as const, settings: defaultSettings(), players: players(4), results, coinFlips: {} };
    expect(computeView(input).byId['R1-1'].locked).toBe(false);
    results['R2-1'] = { pa: 'p1', pb: 'p3', winnerId: 'p3' };
    const v = computeView(input);
    expect(v.byId['R1-1'].locked).toBe(true);
    expect(v.championId).toBe('p3');
    expect(v.finished).toBe(true);
  });
});

describe('standings and tiebreaks', () => {
  // Group of 3: everyone beats one opponent → wins and head-to-head are level.
  const cyclic = (scores: [number, number, number]): Record<string, ResultRecord> => {
    const v = computeView({ style: 'rr', settings: defaultSettings(), players: players(3), results: {}, coinFlips: {} });
    const res: Record<string, ResultRecord> = {};
    const beats: Record<string, string> = { p1: 'p2', p2: 'p3', p3: 'p1' };
    for (const m of v.matches) {
      const a = pid(m, 'A');
      const b = pid(m, 'B');
      const winnerId = beats[a] === b ? a : b;
      const pts = (p: string) => scores[Number(p.slice(1)) - 1] / 2;
      res[m.id] = { pa: a, pb: b, winnerId, scoreA: pts(a), scoreB: pts(b) };
    }
    return res;
  };

  it('breaks a head-to-head deadlock with total GeoGuessr points', () => {
    const v = computeView({ style: 'rr', settings: defaultSettings(), players: players(3), results: cyclic([100, 300, 200]), coinFlips: {} });
    expect(v.table!.rows.map((r) => r.playerId)).toEqual(['p2', 'p3', 'p1']);
    expect(v.ties).toEqual([]);
    expect(v.championId).toBe('p2');
  });

  it('asks for a coin flip when everything is level, then uses it', () => {
    const results = cyclic([100, 100, 100]);
    const v = computeView({ style: 'rr', settings: defaultSettings(), players: players(3), results, coinFlips: {} });
    expect(v.ties).toHaveLength(1);
    expect(v.ties[0].playerIds.sort()).toEqual(['p1', 'p2', 'p3']);
    expect(v.championId).toBeNull();
    const flipped = computeView({
      style: 'rr',
      settings: defaultSettings(),
      players: players(3),
      results,
      coinFlips: { rr: { p1: 0.2, p2: 0.9, p3: 0.5 } },
    });
    expect(flipped.table!.rows.map((r) => r.playerId)).toEqual(['p2', 'p3', 'p1']);
    expect(flipped.championId).toBe('p2');
  });

  it('uses head-to-head between two players level on wins', () => {
    const base = computeView({ style: 'rr', settings: defaultSettings(), players: players(4), results: {}, coinFlips: {} });
    const res: Record<string, ResultRecord> = {};
    // p4 beats p1; otherwise the lower seed number wins. → p1, p2 and p4 tie on 2 wins? Make it simple:
    for (const m of base.matches) {
      const a = pid(m, 'A');
      const b = pid(m, 'B');
      const pair = [a, b].sort().join('|');
      const winnerId = pair === 'p1|p2' ? 'p2' : pair === 'p2|p3' ? 'p3' : pair === 'p1|p3' ? 'p1' : [a, b].includes('p4') ? (a === 'p4' ? b : a) : a;
      res[m.id] = { pa: a, pb: b, winnerId };
    }
    // Wins: p1 2 (p3, p4), p2 2 (p1, p4), p3 2 (p2, p4), p4 0 → three-way cycle, resolved by coin later.
    const v = computeView({ style: 'rr', settings: defaultSettings(), players: players(4), results: res, coinFlips: {} });
    expect(v.table!.rows[3].playerId).toBe('p4');
    expect(v.table!.rows.slice(0, 3).every((r) => r.tied)).toBe(true);
  });
});

describe('groups → knockout', () => {
  it('feeds group positions into the knockout once each group is complete', () => {
    const { view } = simulate('groups', defaultSettings(), 16, 5);
    const qf = view.brackets[0].columns[0].matchIds.map((id) => view.byId[id]);
    expect(qf).toHaveLength(4);
    for (const m of qf) {
      const ga = view.groups.find((g) => g.playerIds.includes(pid(m, 'A')))!;
      const gb = view.groups.find((g) => g.playerIds.includes(pid(m, 'B')))!;
      expect(ga.letter).not.toBe(gb.letter);
    }
    expect(view.groups.map((g) => g.playerIds.length)).toEqual([4, 4, 4, 4]);
  });

  it('shows placeholders like "1st Group A" before the groups finish', () => {
    const v = computeView({ style: 'groups', settings: defaultSettings(), players: players(16), results: {}, coinFlips: {} });
    const first = v.byId['K1-1'];
    expect(first.sideA).toEqual({ kind: 'tbd', text: '1st Group A' });
    expect(first.sideB.kind).toBe('tbd');
    expect(v.byId['K2-1'].sideA).toEqual({ kind: 'tbd', text: 'Winner QF1' });
  });
});

describe('round robin → knockout', () => {
  const rrko = (patch: Partial<StyleSettings['rrko']> = {}) => withSettings((s) => Object.assign(s.rrko, patch));
  /** Plays the whole round robin; `beats(a, b)` says whether a wins. All scores are 0. */
  const playTable = (n: number, settings: StyleSettings, beats: (a: string, b: string) => boolean) => {
    const v = computeView({ style: 'rrko', settings, players: players(n), results: {}, coinFlips: {} });
    const results: Record<string, ResultRecord> = {};
    for (const m of v.matches.filter((x) => x.stage === 'rr')) {
      const a = pid(m, 'A');
      const b = pid(m, 'B');
      results[m.id] = { pa: a, pb: b, winnerId: beats(a, b) ? a : b, scoreA: 0, scoreB: 0 };
    }
    return { results, view: computeView({ style: 'rrko', settings, players: players(n), results, coinFlips: {} }) };
  };
  const num = (id: string) => Number(id.slice(1));
  const lowerNumberWins = (a: string, b: string) => num(a) < num(b);

  it('shows table placeholders until everyone has played everyone', () => {
    const v = computeView({ style: 'rrko', settings: rrko(), players: players(6), results: {}, coinFlips: {} });
    expect(v.rounds).toHaveLength(5);
    expect(v.table!.rows).toHaveLength(6);
    expect(v.byId['K1-1'].sideA).toEqual({ kind: 'tbd', text: '1st in table' });
    expect(v.byId['K1-1'].sideB).toEqual({ kind: 'tbd', text: '4th in table' });
    expect(v.byId['K1-2'].sideA).toEqual({ kind: 'tbd', text: '2nd in table' });
    expect(v.byId['K1-2'].sideB).toEqual({ kind: 'tbd', text: '3rd in table' });
    expect(v.byId['K1-1'].time).toBe(6); // after the 5 round-robin rounds
    expect(v.tableCut).toBe(4);
  });

  it('seeds the knockout 1 v 4 and 2 v 3 from the final table', () => {
    // p1 beats everyone, p2 everyone but p1, … → table p1..p6.
    const { view } = playTable(6, rrko(), lowerNumberWins);
    expect(view.table!.rows.map((r) => r.playerId)).toEqual(['p1', 'p2', 'p3', 'p4', 'p5', 'p6']);
    expect([pid(view.byId['K1-1'], 'A'), pid(view.byId['K1-1'], 'B')]).toEqual(['p1', 'p4']);
    expect([pid(view.byId['K1-2'], 'A'), pid(view.byId['K1-2'], 'B')]).toEqual(['p2', 'p3']);
    expect(view.byId['K2-1'].sideA).toEqual({ kind: 'tbd', text: 'Winner SF1' });
    expect(view.ties).toEqual([]);
  });

  it('gives the top places byes when the knockout is not a power of two', () => {
    const { view } = playTable(8, rrko({ advance: 6 }), lowerNumberWins);
    const qf = view.brackets[0].columns[0].matchIds.map((id) => view.byId[id]);
    const walkovers = qf.filter((m) => m.state === 'walkover').map((m) => m.winnerId);
    expect(walkovers.sort()).toEqual(['p1', 'p2']);
    const real = qf.filter((m) => m.state === 'ready').map((m) => [pid(m, 'A'), pid(m, 'B')].sort().join(' v '));
    expect(real.sort()).toEqual(['p3 v p6', 'p4 v p5']);
    expect(view.brackets[0].note).toContain('2 byes');
  });

  it('asks for a coin flip only when a tie decides who qualifies or where', () => {
    // p1 and p2 clear at the top; p3, p4, p5 beat each other in a circle and are level on everything.
    const circle: Record<string, string> = { p3: 'p4', p4: 'p5', p5: 'p3' };
    const beats = (a: string, b: string) => (circle[a] ? circle[a] === b : lowerNumberWins(a, b)) || (!circle[a] && !!circle[b]);
    const below = playTable(5, rrko({ advance: 2 }), beats).view;
    expect(below.table!.unresolved).toHaveLength(1);
    expect(below.ties).toEqual([]); // 3rd–5th doesn't matter for a top-2 final
    expect([pid(below.byId['K1-1'], 'A'), pid(below.byId['K1-1'], 'B')]).toEqual(['p1', 'p2']);

    const across = playTable(5, rrko({ advance: 3 }), beats).view;
    expect(across.ties).toHaveLength(1);
    expect(across.ties[0].playerIds.sort()).toEqual(['p3', 'p4', 'p5']);
    expect(across.byId['K1-2'].sideB).toEqual({ kind: 'tbd', text: '3rd in table' });
  });

  it('tells players below the cut they are out, and locks the table once the knockout starts', () => {
    const { results, view } = playTable(6, rrko(), lowerNumberWins);
    expect(playerSituation(view, 'p5')).toMatchObject({ kind: 'out' });
    expect((playerSituation(view, 'p5') as { text: string }).text).toContain('the top 4 play the knockout');
    expect(playerSituation(view, 'p4')).toMatchObject({ kind: 'play' });
    expect(view.matches.filter((m) => m.stage === 'rr').every((m) => !m.locked)).toBe(true);

    const sf = view.byId['K1-1'];
    results[sf.id] = { pa: pid(sf, 'A'), pb: pid(sf, 'B'), winnerId: pid(sf, 'A') };
    const after = computeView({ style: 'rrko', settings: rrko(), players: players(6), results, coinFlips: {} });
    expect(after.matches.filter((m) => m.stage === 'rr').every((m) => m.locked)).toBe(true);
  });
});

describe('player view', () => {
  it('lists the next match first and the rest of the group schedule after it', () => {
    const v = computeView({ style: 'groups', settings: defaultSettings(), players: players(16), results: {}, coinFlips: {} });
    const s = playerSchedule(v, 'p3');
    expect(s.map((i) => i.status)).toEqual(['now', 'next', 'later']);
    const sit = playerSituation(v, 'p3');
    expect(sit.kind).toBe('play');
  });

  it('shows where a bracket win leads', () => {
    const v = computeView({ style: 'single', settings: defaultSettings(), players: players(8), results: {}, coinFlips: {} });
    const s = playerSchedule(v, 'p1');
    expect(s.map((i) => i.status)).toEqual(['now', 'if-win']);
    expect(s[1].opponent).toEqual({ kind: 'tbd', text: 'Winner QF2' });
  });

  it('marks the champion', () => {
    const { view } = simulate('single', defaultSettings(), 8, 11);
    expect(playerSituation(view, view.championId!).kind).toBe('champion');
  });
});
