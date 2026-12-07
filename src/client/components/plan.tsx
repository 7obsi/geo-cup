// Plan building blocks shared by the admin plan, the players' read-only plan
// and the player's own view.

import type { BracketView, GroupView, MatchView, RoundView, Standings, TournamentView } from '../../shared/engine';
import { isTerminal } from '../../shared/engine';
import { cls, Icon } from './ui';

export type OpenMatch = (m: MatchView) => void;

export function playerName(v: TournamentView, id: string | null | undefined): string {
  return (id && v.nameOf[id]) || '?';
}

export function sideText(v: TournamentView, m: MatchView, which: 'A' | 'B', seeds = false): string {
  const side = which === 'A' ? m.sideA : m.sideB;
  const src = which === 'A' ? m.a : m.b;
  if (side.kind === 'bye') return 'Bye';
  if (side.kind === 'tbd') return side.text;
  const name = playerName(v, side.id);
  if (src.t === 'group') return `${name} (${src.g}${src.pos})`;
  if (seeds && src.t === 'player') return `${name} (${v.seedOf[side.id]})`;
  return name;
}

const fmt = (n: number | null) => (n == null ? '' : n.toLocaleString('en-US'));

export function scoreLine(m: MatchView): string {
  return m.scoreA != null && m.scoreB != null ? `${fmt(m.scoreA)}–${fmt(m.scoreB)}` : '';
}

const canOpen = (m: MatchView, onOpen?: OpenMatch) => !!onOpen && (m.state === 'ready' || m.state === 'done');

function ariaLabel(v: TournamentView, m: MatchView): string {
  const a = sideText(v, m, 'A');
  const b = sideText(v, m, 'B');
  const result = m.state === 'done' ? `, won by ${playerName(v, m.winnerId)}` : '';
  const action = m.state === 'done' ? 'Edit result' : 'Enter result';
  return `${m.roundTitle} ${m.label}: ${a} vs ${b}${result}. ${action}`;
}

export function MatchCard({ v, m, onOpen, me, seeds }: { v: TournamentView; m: MatchView; onOpen?: OpenMatch; me?: string | null; seeds?: boolean }) {
  const rows = (['A', 'B'] as const).map((w) => {
    const side = w === 'A' ? m.sideA : m.sideB;
    const id = side.kind === 'player' ? side.id : null;
    const won = !!id && id === m.winnerId && (m.state === 'done' || m.state === 'walkover');
    const lost = !!id && id === m.loserId;
    const score = w === 'A' ? m.scoreA : m.scoreB;
    return (
      <div key={w} className={cls('match__row', won && 'match__row--winner', lost && 'match__row--loser', !!me && id === me && 'match__row--me')}>
        <span className="match__name">{m.state === 'skipped' && w === 'B' ? 'Not needed' : sideText(v, m, w, seeds)}</span>
        {m.state === 'done' && score != null ? (
          <span className="match__score">{fmt(score)}</span>
        ) : won ? (
          <Icon name="check" size={14} />
        ) : null}
      </div>
    );
  });
  const className = cls('match', `match--${m.state}`);
  if (canOpen(m, onOpen)) {
    return (
      <button type="button" className={className} onClick={() => onOpen!(m)} aria-label={ariaLabel(v, m)}>
        {rows}
      </button>
    );
  }
  return <div className={className}>{rows}</div>;
}

export function LineMatch({ v, m, onOpen, me }: { v: TournamentView; m: MatchView; onOpen?: OpenMatch; me?: string | null }) {
  const idA = m.sideA.kind === 'player' ? m.sideA.id : null;
  const idB = m.sideB.kind === 'player' ? m.sideB.id : null;
  const mark = (id: string | null) => (m.state === 'done' ? (id === m.winnerId ? 'w' : 'l') : undefined);
  const body =
    m.state === 'walkover' ? (
      <span>
        <span className="w">{sideText(v, m, idA ? 'A' : 'B')}</span> <span className="vs">has a bye</span>
      </span>
    ) : (
      <span>
        <span className={mark(idA)}>{sideText(v, m, 'A')}</span> <span className="vs">vs</span>{' '}
        <span className={mark(idB)}>{sideText(v, m, 'B')}</span>
      </span>
    );
  const res = m.state === 'done' ? scoreLine(m) || '✓' : m.challengeUrl ? '🔗' : '';
  const content = (
    <>
      {body}
      {res && <span className="line-match__res">{res}</span>}
    </>
  );
  const mine = !!me && (idA === me || idB === me);
  if (canOpen(m, onOpen)) {
    return (
      <button type="button" className={cls('line-match', mine && 'line-match--me')} onClick={() => onOpen!(m)} aria-label={ariaLabel(v, m)}>
        {content}
      </button>
    );
  }
  return <div className={cls('line-match', mine && 'line-match--me')}>{content}</div>;
}

export function StandingsTable({ v, st, me, advance, caption }: { v: TournamentView; st: Standings; me?: string | null; advance?: number; caption: string }) {
  return (
    <table className="table">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th scope="col">#</th>
          <th scope="col">Player</th>
          <th scope="col" className="num">
            W
          </th>
          <th scope="col" className="num">
            L
          </th>
          <th scope="col" className="pts">
            Points
          </th>
        </tr>
      </thead>
      <tbody>
        {st.rows.map((r) => (
          <tr key={r.playerId} className={cls(me === r.playerId && 'is-me', !!advance && r.pos <= advance && me !== r.playerId && 'is-adv')}>
            <td title={r.tied ? 'Tied: waiting for a coin flip' : undefined}>
              {r.pos}
              {r.tied ? '=' : ''}
            </td>
            <td>
              {playerName(v, r.playerId)}
              {me === r.playerId ? ' (you)' : ''}
            </td>
            <td className="num">{r.wins}</td>
            <td className="num">{r.losses}</td>
            <td className="pts">{fmt(r.points)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function GroupCard({ v, g, onOpen, me }: { v: TournamentView; g: GroupView; onOpen?: OpenMatch; me?: string | null }) {
  const started = g.standings.rows.some((r) => r.played > 0);
  return (
    <div className="group-card">
      <span className="group-card__title">Group {g.letter}</span>
      {started ? (
        <StandingsTable v={v} st={g.standings} me={me} advance={g.advance} caption={`Group ${g.letter} standings`} />
      ) : (
        <div className="group-list">
          {g.playerIds.map((id, i) => (
            <div key={id} className={cls('group-list__row', me === id ? 'group-list__row--me' : i < g.advance && 'group-list__row--adv')}>
              <span>
                {playerName(v, id)}
                {me === id ? ' (you)' : ''}
              </span>
              <span className="hint">Seed {v.seedOf[id]}</span>
            </div>
          ))}
        </div>
      )}
      <div className="group-rounds">
        {g.rounds.map((r) => (
          <div className="group-round" key={r.n}>
            <span className="eyebrow-sm">Round {r.n}</span>
            {r.matchIds.map((id) => (
              <LineMatch key={id} v={v} m={v.byId[id]} onOpen={onOpen} me={me} />
            ))}
            {r.resting.length > 0 && <span className="rest">Rests: {r.resting.map((id) => playerName(v, id)).join(', ')}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

export function BracketBoard({ v, b, onOpen, me }: { v: TournamentView; b: BracketView; onOpen?: OpenMatch; me?: string | null }) {
  const seeds = v.style === 'single' || v.style === 'double';
  const tallest = Math.max(...b.columns.map((c) => c.matchIds.length), 1);
  const showLabels = b.key !== 'third';
  return (
    <section className="plan-section" aria-label={b.title}>
      <div className="section-head">
        <h2>{b.title}</h2>
        <span className="note">{b.note}</span>
      </div>
      <div className="bracket-box" tabIndex={0} role="region" aria-label={`${b.title}, scrolls sideways`}>
        <div className="bracket" style={{ minHeight: tallest * 104 }}>
          {b.columns.map((c) => (
            <div className="bracket__col" key={c.title}>
              <span className="eyebrow-sm">{c.title}</span>
              <div className="bracket__slots">
                {c.matchIds.map((id) => {
                  const m = v.byId[id];
                  return (
                    <div className="bracket__slot" key={id}>
                      {showLabels && m.label !== c.title && <span className="bracket__label">{m.label}</span>}
                      <MatchCard v={v} m={m} onOpen={onOpen} me={me} seeds={seeds} />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
          {b.champion && (
            <div className="bracket__col">
              <span className="eyebrow-sm">Champion</span>
              <div className="bracket__slots">
                <div className="bracket__slot">
                  {v.championId ? (
                    <div className="match match--done">
                      <div className="match__row match__row--winner">
                        <span className="champion">
                          <Icon name="trophy" size={18} color="#C2410C" />
                          {playerName(v, v.championId)}
                        </span>
                      </div>
                    </div>
                  ) : (
                    <div className="match">
                      <div className="match__row">Winner of the final</div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

export function RoundsGrid({ v, rounds, onOpen, me }: { v: TournamentView; rounds: RoundView[]; onOpen?: OpenMatch; me?: string | null }) {
  return (
    <div className="round-grid">
      {rounds.map((r) => {
        const ms = r.matchIds.map((id) => v.byId[id]);
        const live = r.time === v.currentTime;
        const done = ms.every(isTerminal);
        return (
          <div key={r.n} className={cls('round-card', live && 'round-card--live')}>
            <span className="eyebrow-sm">
              {r.title}
              {live ? ' · now' : done ? ' · done' : ''}
            </span>
            {ms.map((m) => (
              <LineMatch key={m.id} v={v} m={m} onOpen={onOpen} me={me} />
            ))}
            {r.resting.length > 0 && <span className="rest">Rests: {r.resting.map((id) => playerName(v, id)).join(', ')}</span>}
          </div>
        );
      })}
      {v.pendingRounds.map((n) => (
        <div key={`pending-${n}`} className="round-card round-card--pending">
          <span className="eyebrow-sm">Round {n}</span>
          <p>Paired when round {n - 1} finishes: players with the same record meet, no rematches.</p>
        </div>
      ))}
    </div>
  );
}
