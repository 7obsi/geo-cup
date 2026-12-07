// Pure generation building blocks: shuffling, snake groups, circle-method
// round robin, bracket seed order, knockout seeding from groups, Swiss pairing.

import { nextPow2, snakeGroupIndex } from './settings';

export type Rng = () => number; // uniform in [0, 1)

export function shuffle<T>(items: readonly T[], rng: Rng): T[] {
  const a = items.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Splits seeded items into groups in snake order (A,B,C,D,D,C,B,A,…). Each group keeps seed order. */
export function snakeGroups<T>(seeded: readonly T[], groupCount: number): T[][] {
  const groups: T[][] = Array.from({ length: groupCount }, () => []);
  seeded.forEach((item, i) => groups[snakeGroupIndex(i, groupCount)].push(item));
  return groups;
}

export interface CircleRound<T> {
  pairs: [T, T][];
  resting: T[];
}

/**
 * Circle method: fix the first entry, rotate the rest one step each round.
 * With an odd count a BYE slot is added; whoever meets it rests that round.
 */
export function circleRounds<T>(items: readonly T[]): CircleRound<T>[] {
  if (items.length < 2) return [];
  const BYE = Symbol('bye');
  const arr: (T | typeof BYE)[] = items.length % 2 ? [...items, BYE] : [...items];
  const m = arr.length;
  const rounds: CircleRound<T>[] = [];
  for (let r = 0; r < m - 1; r++) {
    const pairs: [T, T][] = [];
    const resting: T[] = [];
    for (let i = 0; i < m / 2; i++) {
      const a = arr[i];
      const b = arr[m - 1 - i];
      if (a === BYE) resting.push(b as T);
      else if (b === BYE) resting.push(a);
      else pairs.push([a, b]);
    }
    rounds.push({ pairs, resting });
    arr.splice(1, 0, arr.pop()!);
  }
  return rounds;
}

/**
 * Seed at each bracket position for a bracket of `size` slots (a power of two).
 * Neighbouring positions meet in round 1, and seeds 1 and 2 can only meet in the final.
 * For 16 the round-1 pairs are 1–16, 8–9, 5–12, 4–13, 3–14, 6–11, 7–10, 2–15.
 */
export function bracketOrder(size: number): number[] {
  if (size < 2) return [1];
  let order = [1, 2];
  while (order.length < size) {
    const n = order.length * 2;
    order = order.flatMap((s, i) => (i % 2 === 0 ? [s, n + 1 - s] : [n + 1 - s, s]));
  }
  return order;
}

/** Round-1 pairs in bracket order, better seed first. */
export function firstRoundPairs(size: number): [number, number][] {
  const order = bracketOrder(size);
  const pairs: [number, number][] = [];
  for (let i = 0; i + 1 < order.length; i += 2) {
    const x = order[i];
    const y = order[i + 1];
    pairs.push(x < y ? [x, y] : [y, x]);
  }
  return pairs;
}

/** Round in which bracket positions a and b (0-based) would meet; 1 = first round. */
export function meetingRound(a: number, b: number): number {
  return 32 - Math.clz32(a ^ b);
}

/**
 * Knockout seeds for qualifiers from groups. Index = seed - 1.
 * Group winners take seeds 1..g; every lower tier is placed so each player is
 * as far as possible in the bracket from players of their own group
 * (for 4 groups, top 2: A1–B2, C1–D2, B1–A2, D1–C2 with A1 and A2 in opposite halves).
 */
export function knockoutSeeding(groupCount: number, advance: number): { group: number; pos: number }[] {
  const q = groupCount * advance;
  if (q === 0) return [];
  const order = bracketOrder(nextPow2(q));
  const posOfSeed: number[] = [];
  order.forEach((seed, pos) => (posOfSeed[seed] = pos));

  const result: { group: number; pos: number }[] = new Array(q);
  const placed: number[][] = Array.from({ length: groupCount }, () => []);
  for (let gi = 0; gi < groupCount; gi++) {
    result[gi] = { group: gi, pos: 1 };
    placed[gi].push(posOfSeed[gi + 1]);
  }
  for (let tier = 2; tier <= advance; tier++) {
    const available: number[] = [];
    for (let s = (tier - 1) * groupCount + 1; s <= tier * groupCount; s++) available.push(s);
    for (let gi = 0; gi < groupCount; gi++) {
      let best = -1;
      let bestScore = -1;
      for (const s of available) {
        const score = Math.min(...placed[gi].map((p) => meetingRound(posOfSeed[s], p)));
        // Prefer the latest possible meeting; on a tie take the lower-ranked seed slot.
        if (score > bestScore || (score === bestScore && s > best)) {
          best = s;
          bestScore = score;
        }
      }
      available.splice(available.indexOf(best), 1);
      result[best - 1] = { group: gi, pos: tier };
      placed[gi].push(posOfSeed[best]);
    }
  }
  return result;
}

const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

export interface SwissPairing {
  pairs: [string, string][];
  bye: string | null;
  rematches: number;
}

/** Round 1: top half against bottom half by seed (1 v n/2+1, …); with odd n the lowest seed gets the bye. */
export function swissFirstRound(seeded: readonly string[]): SwissPairing {
  const list = seeded.slice();
  const bye = list.length % 2 ? list.pop()! : null;
  const half = list.length / 2;
  return { pairs: list.slice(0, half).map((p, i) => [p, list[half + i]] as [string, string]), bye, rematches: 0 };
}

/**
 * Later rounds. `ranked` is sorted by wins, then points, then seed. The lowest-ranked
 * player without a bye sits out; the rest are paired top-down, each with the next
 * player they have not met (backtracking when a later player would be left without
 * a fresh opponent). Only if no rematch-free pairing exists are rematches allowed.
 */
export function swissPairRound(
  ranked: readonly string[],
  played: ReadonlySet<string>,
  hadBye: ReadonlySet<string>,
): SwissPairing {
  let list = ranked.slice();
  let bye: string | null = null;
  if (list.length % 2) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (!hadBye.has(list[i])) {
        bye = list[i];
        break;
      }
    }
    bye ??= list[list.length - 1];
    list = list.filter((p) => p !== bye);
  }
  const met = (a: string, b: string) => played.has(pairKey(a, b));

  let budget = 200_000;
  const solve = (rest: string[]): [string, string][] | null => {
    if (rest.length === 0) return [];
    if (--budget < 0) return null;
    const [p, ...others] = rest;
    for (let j = 0; j < others.length; j++) {
      if (met(p, others[j])) continue;
      const sub = solve(others.filter((_, i) => i !== j));
      if (sub) return [[p, others[j]], ...sub];
    }
    return null;
  };

  const clean = solve(list);
  if (clean) return { pairs: clean, bye, rematches: 0 };

  const pairs: [string, string][] = [];
  const rest = list.slice();
  let rematches = 0;
  while (rest.length) {
    const p = rest.shift()!;
    let j = rest.findIndex((q) => !met(p, q));
    if (j < 0) {
      j = 0;
      rematches++;
    }
    pairs.push([p, rest.splice(j, 1)[0]]);
  }
  return { pairs, bye, rematches };
}

export { pairKey };
