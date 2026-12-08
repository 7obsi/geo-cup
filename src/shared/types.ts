// Shared data shapes. The Worker stores and sends a Snapshot; every view
// (lobby summary, plan, player view) is derived from it with the engine.

/** rrko: everyone plays everyone, then the top of the table plays a knockout. */
export type Style = 'groups' | 'single' | 'double' | 'rr' | 'rrko' | 'swiss';
export const STYLES: readonly Style[] = ['groups', 'single', 'double', 'rr', 'rrko', 'swiss'];

export type Seeding = 'random' | 'order';
export type MoveRules = 'move' | 'nomove' | 'nmpz';
export type Status = 'lobby' | 'running' | 'finished';

export interface StyleSettings {
  groups: { groupSize: number; advance: number; thirdPlace: boolean };
  single: { seeding: Seeding; thirdPlace: boolean };
  double: { seeding: Seeding; reset: boolean };
  rr: { legs: number };
  /** advance: how many of the table go into the knockout (2–16). */
  rrko: { legs: number; advance: number; thirdPlace: boolean };
  /** rounds: null means "auto" = ceil(log2 n), clamped to 2–9. */
  swiss: { rounds: number | null; topCut: boolean };
}

export interface MatchSettings {
  map: string;
  rounds: number;
  rules: MoveRules;
}

export interface PlayerRecord {
  id: string;
  name: string;
  /** 1-based seed, assigned at Start; null while the lobby is open. */
  seed: number | null;
  joinedAt: number;
  /** Added by the admin rather than self-joined. */
  manual: boolean;
}

export interface ResultRecord {
  /** Players the record was entered for; a record whose players no longer match the match is ignored. */
  pa?: string;
  pb?: string;
  winnerId?: string;
  scoreA?: number;
  scoreB?: number;
  challengeUrl?: string;
  at?: number;
}

export interface Snapshot {
  code: string;
  name: string;
  status: Status;
  version: number;
  style: Style;
  settings: StyleSettings;
  matchSettings: MatchSettings;
  /** Active players in join order. */
  players: PlayerRecord[];
  results: Record<string, ResultRecord>;
  /** context ("group:A", "rr", "swiss") -> playerId -> random tiebreak value. */
  coinFlips: Record<string, Record<string, number>>;
  createdAt: number;
  startedAt: number | null;
}

export const MAX_PLAYERS = 128;
export const MAX_NAME_LENGTH = 24;
