import { describe, expect, it } from 'vitest';
import {
  bracketOrder,
  circleRounds,
  firstRoundPairs,
  knockoutSeeding,
  meetingRound,
  pairKey,
  shuffle,
  snakeGroups,
  swissFirstRound,
  swissPairRound,
} from './seeding';
import { groupLetter } from './settings';

const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => i + from);

/** Deterministic PRNG (mulberry32) for reproducible tests. */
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

describe('snake grouping', () => {
  it('deals 16 seeds into 4 balanced groups A,B,C,D,D,C,B,A,…', () => {
    expect(snakeGroups(range(16), 4)).toEqual([
      [1, 8, 9, 16],
      [2, 7, 10, 15],
      [3, 6, 11, 14],
      [4, 5, 12, 13],
    ]);
  });

  it('keeps group sizes within one of each other for uneven counts', () => {
    for (let n = 2; n <= 64; n++) {
      for (let size = 3; size <= 8; size++) {
        const g = Math.ceil(n / size);
        const groups = snakeGroups(range(n), g);
        const sizes = groups.map((x) => x.length);
        expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
        expect(sizes.reduce((s, k) => s + k, 0)).toBe(n);
        expect(Math.min(...sizes)).toBeGreaterThanOrEqual(2);
      }
    }
  });

  it('names groups A…Z then AA', () => {
    expect([0, 1, 25, 26, 27].map(groupLetter)).toEqual(['A', 'B', 'Z', 'AA', 'AB']);
  });
});

describe('circle-method round robin', () => {
  for (const n of [2, 3, 4, 5, 6, 7, 8, 9, 16, 17]) {
    it(`pairs everyone exactly once with ${n} players`, () => {
      const rounds = circleRounds(range(n));
      expect(rounds).toHaveLength(n % 2 === 0 ? n - 1 : n);
      const seen = new Map<string, number>();
      for (const r of rounds) {
        const inRound = new Set<number>();
        for (const [a, b] of r.pairs) {
          expect(a).not.toBe(b);
          expect(inRound.has(a) || inRound.has(b)).toBe(false);
          inRound.add(a);
          inRound.add(b);
          const k = a < b ? `${a}-${b}` : `${b}-${a}`;
          seen.set(k, (seen.get(k) ?? 0) + 1);
        }
        // Odd counts: exactly one player rests each round.
        expect(r.resting).toHaveLength(n % 2);
        expect(inRound.size + r.resting.length).toBe(n);
      }
      expect(seen.size).toBe((n * (n - 1)) / 2);
      expect([...seen.values()].every((c) => c === 1)).toBe(true);
    });
  }

  it('fixes the first player and rotates the rest (top seeds meet last)', () => {
    const rounds = circleRounds([1, 2, 3, 4]);
    expect(rounds.map((r) => r.pairs)).toEqual([
      [[1, 4], [2, 3]],
      [[1, 3], [4, 2]],
      [[1, 2], [3, 4]],
    ]);
  });
});

describe('bracket seed order', () => {
  it('matches the spec for 16: 1–16, 8–9, 5–12, 4–13, 3–14, 6–11, 7–10, 2–15', () => {
    expect(firstRoundPairs(16)).toEqual([
      [1, 16], [8, 9], [5, 12], [4, 13], [3, 14], [6, 11], [7, 10], [2, 15],
    ]);
  });

  for (const size of [2, 4, 8, 16, 32, 64, 128]) {
    it(`keeps top seeds apart until the late rounds (size ${size})`, () => {
      const order = bracketOrder(size);
      expect([...order].sort((a, b) => a - b)).toEqual(range(size));
      for (const [a, b] of firstRoundPairs(size)) expect(a + b).toBe(size + 1);
      // Seeds 1..2^j sit in different blocks of size/2^j, so they can't meet before the last j rounds.
      for (let blocks = 2; blocks <= size; blocks *= 2) {
        const blockOf = new Map(order.map((s, pos) => [s, Math.floor(pos / (size / blocks))]));
        const top = range(blocks).map((s) => blockOf.get(s));
        expect(new Set(top).size).toBe(blocks);
      }
    });
  }

  it('computes the round two positions meet in', () => {
    expect(meetingRound(0, 1)).toBe(1);
    expect(meetingRound(0, 2)).toBe(2);
    expect(meetingRound(3, 4)).toBe(3);
    expect(meetingRound(0, 15)).toBe(4);
  });
});

describe('knockout seeding from groups', () => {
  const label = (s: { group: number; pos: number }) => `${groupLetter(s.group)}${s.pos}`;

  it('reproduces the spec example for 4 groups, top 2', () => {
    const seeds = knockoutSeeding(4, 2);
    const pairs = firstRoundPairs(8).map(([a, b]) => [label(seeds[a - 1]), label(seeds[b - 1])].join('–'));
    expect(new Set(pairs)).toEqual(new Set(['A1–B2', 'C1–D2', 'B1–A2', 'D1–C2']));
  });

  for (let g = 2; g <= 16; g++) {
    it(`never pairs group-mates in round 1 and splits them across halves (${g} groups, top 2)`, () => {
      const seeds = knockoutSeeding(g, 2);
      const q = g * 2;
      let size = 1;
      while (size < q) size *= 2;
      const order = bracketOrder(size);
      const posOf = new Map<string, number>();
      order.forEach((s, pos) => {
        if (s <= q) posOf.set(label(seeds[s - 1]), pos);
      });
      for (let gi = 0; gi < g; gi++) {
        const a = posOf.get(`${groupLetter(gi)}1`)!;
        const b = posOf.get(`${groupLetter(gi)}2`)!;
        expect(meetingRound(a, b)).toBe(Math.log2(size));
      }
    });
  }
});

describe('swiss pairing', () => {
  it('pairs top half against bottom half in round 1', () => {
    expect(swissFirstRound(['1', '2', '3', '4', '5', '6', '7', '8']).pairs).toEqual([
      ['1', '5'], ['2', '6'], ['3', '7'], ['4', '8'],
    ]);
  });

  it('gives the round-1 bye to the lowest seed with an odd count', () => {
    const r = swissFirstRound(['1', '2', '3', '4', '5', '6', '7']);
    expect(r.bye).toBe('7');
    expect(r.pairs).toEqual([['1', '4'], ['2', '5'], ['3', '6']]);
  });

  it('backtracks instead of forcing a rematch', () => {
    // Top-down greedy would give a–b and then the rematch c–d.
    const played = new Set([pairKey('c', 'd')]);
    const r = swissPairRound(['a', 'b', 'c', 'd'], played, new Set());
    expect(r.rematches).toBe(0);
    expect(r.pairs).toEqual([['a', 'c'], ['b', 'd']]);
  });

  it('gives the bye to the lowest-ranked player who has not had one', () => {
    const r = swissPairRound(['a', 'b', 'c', 'd', 'e'], new Set(), new Set(['e']));
    expect(r.bye).toBe('d');
  });

  it('avoids rematches over many random rounds', () => {
    const rng = rngFrom(7);
    for (const n of [6, 8, 12, 16, 33, 64]) {
      const ids = range(n).map(String);
      const played = new Set<string>();
      const hadBye = new Set<string>();
      const rounds = Math.min(6, n - 1);
      for (let r = 0; r < rounds; r++) {
        const ranked = shuffle(ids, rng);
        const res = swissPairRound(ranked, played, hadBye);
        expect(res.rematches).toBe(0);
        for (const [a, b] of res.pairs) played.add(pairKey(a, b));
        if (res.bye) {
          expect(hadBye.has(res.bye)).toBe(false);
          hadBye.add(res.bye);
        }
      }
    }
  });

  it('falls back to a rematch only when none can be avoided', () => {
    const played = new Set([pairKey('a', 'b')]);
    const r = swissPairRound(['a', 'b'], played, new Set());
    expect(r.rematches).toBe(1);
    expect(r.pairs).toEqual([['a', 'b']]);
  });
});
