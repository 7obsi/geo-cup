// Player-centred reading of a TournamentView: next match, schedule, situation.

import { ordinal, type MatchView, type Side, type StandingRow, type TournamentView } from './engine';

export const sideId = (s: Side): string | null => (s.kind === 'player' ? s.id : null);

export function involves(m: MatchView, pid: string): boolean {
  return sideId(m.sideA) === pid || sideId(m.sideB) === pid;
}

export function opponentOf(m: MatchView, pid: string): Side {
  return sideId(m.sideA) === pid ? m.sideB : m.sideA;
}

export function playerMatches(v: TournamentView, pid: string): MatchView[] {
  return v.matches
    .filter((m) => involves(m, pid) && m.state !== 'void' && m.state !== 'skipped')
    .sort((a, b) => a.time - b.time || a.slot - b.slot);
}

export function nextMatch(v: TournamentView, pid: string): MatchView | null {
  return playerMatches(v, pid).find((m) => m.state === 'ready') ?? null;
}

/** The match a player moves to if they win `matchId` (brackets only). */
export function matchAfterWin(v: TournamentView, matchId: string): MatchView | null {
  return (
    v.matches.find(
      (m) =>
        m.state !== 'skipped' &&
        ((m.a.t === 'winner' && m.a.m === matchId) || (m.b.t === 'winner' && m.b.m === matchId)),
    ) ?? null
  );
}

export type ScheduleStatus = 'now' | 'next' | 'later' | 'won' | 'lost' | 'bye' | 'waiting' | 'if-win';

export interface ScheduleItem {
  match: MatchView;
  opponent: Side;
  status: ScheduleStatus;
}

export function playerSchedule(v: TournamentView, pid: string): ScheduleItem[] {
  const items: ScheduleItem[] = [];
  let open = 0;
  for (const m of playerMatches(v, pid)) {
    const opponent = opponentOf(m, pid);
    let status: ScheduleStatus;
    if (m.state === 'walkover') status = 'bye';
    else if (m.state === 'done') status = m.winnerId === pid ? 'won' : 'lost';
    else if (m.state === 'ready') status = open++ === 0 ? 'now' : open === 2 ? 'next' : 'later';
    else status = 'waiting';
    items.push({ match: m, opponent, status });
  }
  // In a bracket, show where a win would take the player.
  const now = items.find((i) => i.status === 'now');
  if (now && ['ko', 'winners', 'losers', 'playoff'].includes(now.match.stage)) {
    const after = matchAfterWin(v, now.match.id);
    if (after && !involves(after, pid)) {
      const fromA = after.a.t === 'winner' && after.a.m === now.match.id;
      items.push({ match: after, opponent: fromA ? after.sideB : after.sideA, status: 'if-win' });
    }
  }
  return items;
}

export function standingFor(v: TournamentView, pid: string): { row: StandingRow; title: string; advance?: number } | null {
  for (const g of v.groups) {
    const row = g.standings.rows.find((r) => r.playerId === pid);
    if (row) return { row, title: `Group ${g.letter}`, advance: g.advance };
  }
  const row = v.table?.rows.find((r) => r.playerId === pid);
  return row ? { row, title: v.style === 'swiss' ? 'Swiss table' : 'Table', advance: v.tableCut ?? undefined } : null;
}

export type Situation =
  | { kind: 'champion' }
  | { kind: 'play'; match: MatchView }
  | { kind: 'out'; text: string }
  | { kind: 'done'; text: string }
  | { kind: 'wait'; text: string; match?: MatchView };

/** What the player should see in the big card at the top of their view. */
export function playerSituation(v: TournamentView, pid: string): Situation {
  if (v.championId === pid) return { kind: 'champion' };
  const next = nextMatch(v, pid);
  if (next) return { kind: 'play', match: next };

  const mine = playerMatches(v, pid);
  const lost = mine.filter((m) => m.state === 'done' && m.loserId === pid);
  const lostIn = (stages: string[]) => lost.find((m) => stages.includes(m.stage));

  if (v.style === 'double' && lost.length >= 2) {
    return { kind: 'out', text: `Out after your second loss (${lost[lost.length - 1].roundTitle}).` };
  }
  const third = lostIn(['third']);
  if (third) return { kind: 'out', text: 'You finished fourth. Thanks for playing!' };
  const thirdWon = mine.find((m) => m.stage === 'third' && m.state === 'done' && m.winnerId === pid);
  if (thirdWon) return { kind: 'done', text: 'You finished third. Well played!' };
  const ko = lostIn(['ko', 'playoff']);
  if (ko) {
    const pendingThird = mine.find((m) => m.stage === 'third' && m.state !== 'done');
    if (pendingThird) return { kind: 'wait', text: 'Next up: the third-place match.', match: pendingThird };
    return {
      kind: 'out',
      text: ko.roundTitle === 'Final' || ko.roundTitle === 'Playoff final' ? 'Runner-up. So close!' : `Knocked out in the ${ko.roundTitle.toLowerCase()}.`,
    };
  }
  if (v.style === 'double' && lost.some((m) => m.stage === 'final')) {
    return { kind: 'out', text: 'Runner-up. So close!' };
  }

  const standing = standingFor(v, pid);
  if (v.style === 'groups' && standing && standing.advance) {
    const g = v.groups.find((x) => x.playerIds.includes(pid))!;
    if (g.standings.complete && !standing.row.tied && standing.row.pos > standing.advance) {
      return { kind: 'out', text: `You finished ${ordinal(standing.row.pos)} in ${standing.title}. Thanks for playing!` };
    }
  }
  if (v.style === 'rrko' && v.table?.complete && standing?.advance) {
    // Out if the player (and anyone level with them) finished below the cut.
    const posOf = new Map(v.table.rows.map((r) => [r.playerId, r.pos]));
    const level = v.table.unresolved.find((c) => c.includes(pid)) ?? [pid];
    const best = Math.min(...level.map((id) => posOf.get(id)!));
    if (best > standing.advance) {
      return {
        kind: 'out',
        text: `You finished ${ordinal(best)}${level.length > 1 ? ' (tied)' : ''} in the table; the top ${standing.advance} play the ${standing.advance === 2 ? 'final' : 'knockout'}. Thanks for playing!`,
      };
    }
  }
  if ((v.style === 'rr' || v.style === 'swiss') && v.table?.complete && standing) {
    const cut = v.style === 'swiss' && v.settings.swiss.topCut && v.n >= 4;
    if (!cut || (!standing.row.tied && standing.row.pos > 4)) {
      return { kind: 'done', text: `You finished ${ordinal(standing.row.pos)}${standing.row.tied ? ' (tied)' : ''}.` };
    }
  }

  const waiting = mine.find((m) => m.state === 'tbd');
  if (waiting) {
    const opp = opponentOf(waiting, pid);
    return {
      kind: 'wait',
      text: opp.kind === 'tbd' ? `Your next opponent: ${opp.text}.` : 'Waiting for your next opponent.',
      match: waiting,
    };
  }
  if (v.pendingRounds.length) {
    const r = v.pendingRounds[0];
    return { kind: 'wait', text: `Round ${r} pairings appear when round ${r - 1} finishes.` };
  }
  if (v.style === 'groups') return { kind: 'wait', text: 'Your group games are done. Waiting for the group stage to finish.' };
  if (v.style === 'rrko' && !v.table?.complete) {
    return { kind: 'wait', text: 'Your round-robin games are done. The knockout starts when the table is complete.' };
  }
  if (v.style === 'rrko' && v.ties.length) return { kind: 'wait', text: 'The admin is breaking a tie in the table. Your knockout match follows.' };
  return { kind: 'wait', text: 'Waiting for the other matches.' };
}
