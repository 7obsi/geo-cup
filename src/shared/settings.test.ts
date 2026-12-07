import { describe, expect, it } from 'vitest';
import { defaultSettings, effectiveSettings, groupLayout, maxAdvance, summarize } from './settings';
import type { StyleSettings } from './types';

const s = (patch: (x: StyleSettings) => void = () => {}) => {
  const x = defaultSettings();
  patch(x);
  return x;
};
const nums = (style: Parameters<typeof summarize>[0], settings: StyleSettings, n: number) => {
  const { matches, rounds } = summarize(style, settings, n);
  return { matches, rounds };
};

describe('summary numbers (spec section 2)', () => {
  it('groups → knockout', () => {
    // 16 players, groups of 4, top 2: 4 × 6 group matches + 7 knockout matches.
    expect(nums('groups', s(), 16)).toEqual({ matches: 31, rounds: 3 + 3 });
    expect(nums('groups', s((x) => (x.groups.thirdPlace = true)), 16)).toEqual({ matches: 32, rounds: 6 });
    // 10 players, groups of 4 → 3 groups (4, 3, 3): 6 + 3 + 3 = 12; 6 qualifiers → 5 KO matches, 2 byes.
    expect(groupLayout(10, 4).sizes.sort()).toEqual([3, 3, 4]);
    expect(nums('groups', s(), 10)).toEqual({ matches: 17, rounds: 3 + 3 });
    expect(summarize('groups', s(), 10).text).toContain('6-player knockout (2 byes)');
    // One group, one qualifier: no knockout at all.
    expect(nums('groups', s((x) => Object.assign(x.groups, { groupSize: 8, advance: 1 })), 6)).toEqual({ matches: 15, rounds: 5 });
  });

  it('single elimination', () => {
    expect(nums('single', s(), 16)).toEqual({ matches: 15, rounds: 4 });
    expect(nums('single', s(), 13)).toEqual({ matches: 12, rounds: 4 });
    expect(summarize('single', s(), 13).text).toContain('16-slot bracket with 3 byes');
    expect(nums('single', s((x) => (x.single.thirdPlace = true)), 13)).toEqual({ matches: 13, rounds: 4 });
    // A third-place match needs two real semi-finals.
    expect(nums('single', s((x) => (x.single.thirdPlace = true)), 3)).toEqual({ matches: 2, rounds: 2 });
  });

  it('double elimination', () => {
    expect(nums('double', s(), 16).matches).toBe(31);
    expect(nums('double', s((x) => (x.double.reset = false)), 16).matches).toBe(30);
    expect(nums('double', s((x) => (x.double.reset = false)), 7).matches).toBe(12);
  });

  it('round robin', () => {
    expect(nums('rr', s(), 16)).toEqual({ matches: 120, rounds: 15 });
    expect(nums('rr', s(), 5)).toEqual({ matches: 10, rounds: 5 });
    expect(nums('rr', s((x) => (x.rr.legs = 2)), 16)).toEqual({ matches: 240, rounds: 30 });
  });

  it('swiss', () => {
    expect(nums('swiss', s(), 16)).toEqual({ matches: 32, rounds: 4 });
    expect(nums('swiss', s(), 7)).toEqual({ matches: 9, rounds: 3 });
    expect(nums('swiss', s((x) => (x.swiss.topCut = true)), 16)).toEqual({ matches: 35, rounds: 6 });
    expect(nums('swiss', s((x) => (x.swiss.rounds = 9)), 16)).toEqual({ matches: 72, rounds: 9 });
    // Default rounds = ceil(log2 n), at least 2.
    expect(nums('swiss', s(), 2).rounds).toBe(2);
    expect(nums('swiss', s(), 100).rounds).toBe(7);
  });

  it('needs two players', () => {
    expect(nums('groups', s(), 1)).toEqual({ matches: 0, rounds: 0 });
  });
});

describe('effective settings', () => {
  it('never lets more players advance than the smallest group has', () => {
    const x = s((v) => Object.assign(v.groups, { groupSize: 3, advance: 4 }));
    expect(maxAdvance(3, 7)).toBe(2); // 7 players, groups of 3 → 3, 2, 2
    expect(effectiveSettings(x, 7).groups.advance).toBe(2);
    expect(effectiveSettings(x, 12).groups.advance).toBe(3);
  });

  it('clamps out-of-range values', () => {
    const x = s((v) => {
      v.groups.groupSize = 20;
      v.rr.legs = 5;
      v.swiss.rounds = 1;
    });
    const e = effectiveSettings(x, 16);
    expect(e.groups.groupSize).toBe(8);
    expect(e.rr.legs).toBe(2);
    expect(e.swiss.rounds).toBe(2);
  });
});
