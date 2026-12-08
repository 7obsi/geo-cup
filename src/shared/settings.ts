import type { MatchSettings, MoveRules, Style, StyleSettings } from './types';

export const STYLE_INFO: Record<Style, { title: string; desc: string }> = {
  groups: { title: 'Groups → knockout', desc: 'Round-robin groups, top players go to a bracket.' },
  single: { title: 'Single elimination', desc: 'Lose once and you are out. Fastest.' },
  double: { title: 'Double elimination', desc: 'Two losses to go out. Winners and losers brackets.' },
  rr: { title: 'Round robin', desc: 'Everyone plays everyone. Most games, fairest table.' },
  rrko: { title: 'Round robin → knockout', desc: 'Everyone plays everyone, then the top of the table plays a bracket.' },
  swiss: { title: 'Swiss', desc: 'Fixed rounds, paired against similar records.' },
};

export const RULES_LABEL: Record<MoveRules, string> = {
  move: 'Moving allowed',
  nomove: 'No move',
  nmpz: 'NMPZ',
};

export function defaultSettings(): StyleSettings {
  return {
    groups: { groupSize: 4, advance: 2, thirdPlace: false },
    single: { seeding: 'random', thirdPlace: false },
    double: { seeding: 'random', reset: true },
    rr: { legs: 1 },
    rrko: { legs: 1, advance: 4, thirdPlace: false },
    swiss: { rounds: null, topCut: false },
  };
}

/** Largest knockout after a round robin. */
export const MAX_KNOCKOUT = 16;

export function defaultMatchSettings(): MatchSettings {
  return { map: 'World', rounds: 5, rules: 'move' };
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function nextPow2(x: number): number {
  let p = 1;
  while (p < x) p *= 2;
  return p;
}

/** ceil(log2 x) for x >= 1 (0 for x <= 1). */
export function log2ceil(x: number): number {
  return x <= 1 ? 0 : Math.ceil(Math.log2(x));
}

/** A, B, …, Z, AA, AB, … */
export function groupLetter(i: number): string {
  let s = '';
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

/** Snake order: A,B,C,D,D,C,B,A,A,B,… */
export function snakeGroupIndex(seedIndex: number, groupCount: number): number {
  const cycle = Math.floor(seedIndex / groupCount);
  const pos = seedIndex % groupCount;
  return cycle % 2 === 0 ? pos : groupCount - 1 - pos;
}

/** Number of groups and each group's size for n players (sizes differ by at most one). */
export function groupLayout(n: number, groupSize: number): { count: number; sizes: number[] } {
  if (n < 1) return { count: 0, sizes: [] };
  const count = Math.ceil(n / groupSize);
  const sizes = new Array<number>(count).fill(0);
  for (let i = 0; i < n; i++) sizes[snakeGroupIndex(i, count)]++;
  return { count, sizes };
}

export function autoSwissRounds(n: number): number {
  return clamp(log2ceil(n), 2, 9);
}

/** Upper bound for "Players in the knockout" after a round robin of n players. */
export function maxKnockout(n: number): number {
  return clamp(n, 2, MAX_KNOCKOUT);
}

/** Upper bound for "Advance per group" with n players: never more than the smallest group. */
export function maxAdvance(groupSize: number, n: number): number {
  const { sizes } = groupLayout(Math.max(n, 2), clamp(groupSize, 3, 8));
  return clamp(sizes.length ? Math.min(...sizes) : 2, 1, 4);
}

/**
 * Settings clamped to what makes sense for n players. Stored settings keep the
 * admin's choice; everything that generates or counts uses this.
 */
export function effectiveSettings(s: StyleSettings, n: number): StyleSettings {
  const groupSize = clamp(Math.round(s.groups.groupSize), 3, 8);
  // Tournaments saved before this style existed have no settings for it.
  const rrko = s.rrko ?? defaultSettings().rrko;
  return {
    groups: {
      groupSize,
      advance: clamp(Math.round(s.groups.advance), 1, maxAdvance(groupSize, n)),
      thirdPlace: !!s.groups.thirdPlace,
    },
    single: { seeding: s.single.seeding === 'order' ? 'order' : 'random', thirdPlace: !!s.single.thirdPlace },
    double: { seeding: s.double.seeding === 'order' ? 'order' : 'random', reset: !!s.double.reset },
    rr: { legs: clamp(Math.round(s.rr.legs), 1, 2) },
    rrko: {
      legs: clamp(Math.round(rrko.legs), 1, 2),
      advance: clamp(Math.round(rrko.advance), 2, maxKnockout(n)),
      thirdPlace: !!rrko.thirdPlace,
    },
    swiss: {
      rounds: s.swiss.rounds == null ? autoSwissRounds(n) : clamp(Math.round(s.swiss.rounds), 2, 9),
      topCut: !!s.swiss.topCut,
    },
  };
}

/** Seeding method used when the plan is generated for this style. */
export function seedingFor(style: Style, s: StyleSettings): 'random' | 'order' {
  if (style === 'single') return s.single.seeding;
  if (style === 'double') return s.double.seeding;
  return 'random';
}

export interface Summary {
  matches: number;
  rounds: number;
  text: string;
}

const plural = (k: number, word: string) => `${k} ${word}${k === 1 ? '' : 's'}`;

/** Numbers shown before Start (spec section 2). Matches count real games only: byes are not matches. */
export function summarize(style: Style, raw: StyleSettings, n: number): Summary {
  if (n < 2) {
    return { matches: 0, rounds: 0, text: `${plural(n, 'player')} so far. At least 2 are needed to start.` };
  }
  const s = effectiveSettings(raw, n);
  switch (style) {
    case 'groups': {
      const { count: g, sizes } = groupLayout(n, s.groups.groupSize);
      const adv = s.groups.advance;
      const q = g * adv;
      const groupMatches = sizes.reduce((sum, k) => sum + (k * (k - 1)) / 2, 0);
      const third = s.groups.thirdPlace && q >= 4 ? 1 : 0;
      const koMatches = q >= 2 ? q - 1 + third : 0;
      const groupRounds = Math.max(...sizes.map((k) => (k % 2 === 0 ? k - 1 : k)));
      const size = nextPow2(q);
      const minK = Math.min(...sizes);
      const maxK = Math.max(...sizes);
      const ofSize = minK === maxK ? `${minK}` : `${minK}–${maxK}`;
      const ko =
        q >= 2
          ? `${q}-player knockout${size > q ? ` (${plural(size - q, 'bye')})` : ''}`
          : 'the group winner is champion';
      return {
        matches: groupMatches + koMatches,
        rounds: groupRounds + log2ceil(q),
        text: `${n} players → ${plural(g, 'group')} of ${ofSize} → top ${adv} advance → ${ko}.`,
      };
    }
    case 'single': {
      const rounds = log2ceil(n);
      const size = 2 ** rounds;
      const third = s.single.thirdPlace && n >= 4 ? 1 : 0;
      return {
        matches: n - 1 + third,
        rounds,
        text: `${n} players → ${size}-slot bracket${size > n ? ` with ${plural(size - n, 'bye')}` : ''} → ${plural(rounds, 'round')} to a champion.`,
      };
    }
    case 'double': {
      const reset = s.double.reset ? 1 : 0;
      return {
        matches: 2 * n - 2 + reset,
        rounds: 2 * log2ceil(n) + reset,
        text: `${n} players → winners and losers brackets → grand final. Nobody is out until their second loss.`,
      };
    }
    case 'rr': {
      const legs = s.rr.legs;
      return {
        matches: (legs * n * (n - 1)) / 2,
        rounds: legs * (n % 2 === 0 ? n - 1 : n),
        text: `${n} players → everyone plays everyone${legs === 2 ? ' twice' : ''} → winner tops the table.`,
      };
    }
    case 'rrko': {
      const { legs, advance: q, thirdPlace } = s.rrko;
      const size = nextPow2(q);
      const third = thirdPlace && q >= 4 ? 1 : 0;
      return {
        matches: (legs * n * (n - 1)) / 2 + q - 1 + third,
        rounds: legs * (n % 2 === 0 ? n - 1 : n) + log2ceil(q),
        text: `${n} players → everyone plays everyone${legs === 2 ? ' twice' : ''} → top ${q} → ${q}-player knockout${size > q ? ` (${plural(size - q, 'bye')})` : ''}.`,
      };
    }
    case 'swiss': {
      const r = s.swiss.rounds ?? autoSwissRounds(n);
      const cut = s.swiss.topCut && n >= 4;
      return {
        matches: r * Math.floor(n / 2) + (cut ? 3 : 0),
        rounds: r + (cut ? 2 : 0),
        text: `${n} players → ${r} Swiss rounds, paired by record${cut ? ' → top 4 playoff.' : ' → best record wins.'}`,
      };
    }
  }
}
