// Player on their phone: join → "You're in" while waiting → personal view after Start.
// (Mockups: Main.dc.html and MyGroup.dc.html.)

import { useMemo, useState, type FormEvent } from 'react';
import { computeView, type MatchView, type TournamentView } from '../../shared/engine';
import { opponentOf, playerSchedule, playerSituation, standingFor, type ScheduleItem } from '../../shared/playerView';
import { RULES_LABEL } from '../../shared/settings';
import type { PlayerRecord, Snapshot } from '../../shared/types';
import { MAX_NAME_LENGTH } from '../../shared/types';
import { checkLink, checkName, nameKey, safeHref } from '../../shared/validate';
import { request, store, type PlayerIdentity, type WithSnapshot } from '../api';
import { playerName, scoreLine, StandingsTable } from '../components/plan';
import { cls, Icon, Loading, Logo, NotFoundPage, Pill, statusPill } from '../components/ui';
import { Link } from '../router';
import { useTitle, useTournament } from '../useTournament';

export default function PlayerPage({ code }: { code: string }) {
  const { snapshot, notFound, accept } = useTournament(code);
  const [ident, setIdent] = useState<PlayerIdentity | null>(() => store.player(code));
  const [editing, setEditing] = useState(false);
  useTitle(snapshot ? `${snapshot.name} · Geo Cup` : 'Geo Cup');

  if (notFound) return <NotFoundPage />;
  if (!snapshot) return <Loading />;

  const me = ident ? (snapshot.players.find((p) => p.id === ident.id) ?? null) : null;
  const onJoined = (next: PlayerIdentity) => {
    store.setPlayer(code, next);
    store.remember({ code, name: snapshot.name, role: 'player' });
    setIdent(next);
    setEditing(false);
  };

  if (me && ident && snapshot.status !== 'lobby') return <MyView snapshot={snapshot} me={me} ident={ident} accept={accept} />;
  if (me && !editing) return <Waiting snapshot={snapshot} me={me} onChangeName={() => setEditing(true)} />;
  if (snapshot.status !== 'lobby') return <AlreadyStarted snapshot={snapshot} wasRemoved={!!ident} />;
  return (
    <JoinForm
      snapshot={snapshot}
      ident={ident}
      me={editing ? me : null}
      removed={!!ident && !me}
      onDone={onJoined}
      onCancel={editing ? () => setEditing(false) : undefined}
      accept={accept}
    />
  );
}

function TopBar({ snapshot, round }: { snapshot: Snapshot; round?: number | null }) {
  const pill = statusPill(snapshot, null, round);
  return (
    <div className="topbar">
      <Logo />
      <Pill tone={pill.tone}>{pill.text}</Pill>
    </div>
  );
}

function JoinForm({
  snapshot,
  ident,
  me,
  removed,
  onDone,
  onCancel,
  accept,
}: {
  snapshot: Snapshot;
  ident: PlayerIdentity | null;
  me: PlayerRecord | null;
  removed: boolean;
  onDone: (ident: PlayerIdentity) => void;
  onCancel?: () => void;
  accept: (s: Snapshot) => void;
}) {
  const [name, setName] = useState(me?.name ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const renaming = !!me;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkName(name);
    if (!checked.ok) return setError(checked.error);
    const key = nameKey(checked.value);
    if (snapshot.players.some((p) => nameKey(p.name) === key && p.id !== me?.id)) {
      return setError('That name is already taken in this tournament. Add an initial or your GeoGuessr tag.');
    }
    setBusy(true);
    setError(null);
    try {
      if (renaming && ident) {
        const res = await request<WithSnapshot>(`/t/${snapshot.code}/me/name`, { method: 'POST', body: { name: checked.value }, device: ident.token });
        accept(res.snapshot);
        onDone(ident);
      } else {
        const res = await request<WithSnapshot & { player: { id: string }; deviceToken: string }>(`/t/${snapshot.code}/join`, {
          method: 'POST',
          body: { name: checked.value },
        });
        accept(res.snapshot);
        onDone({ id: res.player.id, token: res.deviceToken });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join.');
    } finally {
      setBusy(false);
    }
  };

  const count = snapshot.players.length;
  return (
    <main className="phone">
      <TopBar snapshot={snapshot} />
      <form className="stack stack--lg grow" onSubmit={submit} noValidate>
        <div className="stack">
          <h1 className="title-xl">{renaming ? 'Change your name' : snapshot.name}</h1>
          <p className="lead">
            {renaming
              ? 'Everyone in the lobby sees the new name right away.'
              : 'Enter the name everyone will see in the bracket. The admin starts the tournament once everyone is in.'}
          </p>
          {removed && !renaming && (
            <p className="banner banner--accent" role="status">
              The admin removed you from the lobby. You can join again.
            </p>
          )}
        </div>
        <div className="field">
          <label htmlFor="player-name" className="label">
            Your name
          </label>
          <input
            id="player-name"
            className="input"
            type="text"
            placeholder="e.g. Lena"
            autoComplete="off"
            autoCapitalize="words"
            enterKeyHint="go"
            maxLength={MAX_NAME_LENGTH + 8}
            value={name}
            aria-invalid={!!error}
            aria-describedby="name-help"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
          {error ? (
            <span className="error" id="name-help" role="alert">
              {error}
            </span>
          ) : (
            <span className="hint" id="name-help">
              Use your GeoGuessr username so the admin can find you.
            </span>
          )}
        </div>
        <button type="submit" className="btn btn--primary btn--lg" data-empty={!name.trim()} disabled={busy}>
          {busy ? 'Saving…' : renaming ? 'Save name' : 'Join tournament'}
        </button>
        {onCancel && (
          <button type="button" className="btn btn--clear btn--md" onClick={onCancel}>
            Cancel
          </button>
        )}
        <div className="lobby-count push-down">
          <Icon name="users" size={18} color="#4A5568" />
          <span aria-live="polite">
            {count} player{count === 1 ? '' : 's'} in the lobby
          </span>
        </div>
      </form>
    </main>
  );
}

function Waiting({ snapshot, me, onChangeName }: { snapshot: Snapshot; me: PlayerRecord; onChangeName: () => void }) {
  const others = snapshot.players.filter((p) => p.id !== me.id);
  return (
    <main className="phone">
      <TopBar snapshot={snapshot} />
      <div className="stack grow" style={{ gap: 24 }}>
        <div className="done-badge">
          <Icon name="check" size={32} color="#FFFFFF" width={2.5} />
        </div>
        <div className="stack" style={{ gap: 10 }}>
          <h1 className="title-l">You’re in, {me.name}</h1>
          <p className="lead">Waiting for the admin to start. Your group and first match appear here automatically. Keep this page open.</p>
        </div>
        <section className="card" aria-labelledby="lobby-title">
          <span className="eyebrow" id="lobby-title">
            In the lobby · {snapshot.players.length}
          </span>
          <ul className="chips" style={{ listStyle: 'none', margin: 0, padding: 0 }} aria-live="polite">
            <li className="chip chip--me">{me.name} (you)</li>
            {others.map((p) => (
              <li className="chip" key={p.id}>
                {p.name}
              </li>
            ))}
          </ul>
        </section>
        <div className="push-down stack">
          <button type="button" className="btn btn--clear btn--md" onClick={onChangeName}>
            Change name
          </button>
        </div>
      </div>
    </main>
  );
}

function AlreadyStarted({ snapshot, wasRemoved }: { snapshot: Snapshot; wasRemoved: boolean }) {
  return (
    <main className="phone">
      <TopBar snapshot={snapshot} />
      <div className="stack">
        <h1 className="title-l">{snapshot.name} has started</h1>
        <p className="lead">
          {wasRemoved
            ? 'You are no longer in this tournament. Ask the admin if that’s a mistake.'
            : 'The lobby is locked. Ask the admin to add you by hand; they can do that until the first result is in.'}
        </p>
        <Link className="btn btn--outline btn--md" href={`/join/${snapshot.code}/plan`}>
          View the plan
        </Link>
      </div>
    </main>
  );
}

// ---- after Start -------------------------------------------------------------

function stageName(m: MatchView): string {
  return m.stage === 'group' ? `Group ${m.group}` : m.roundTitle;
}

function MyView({ snapshot, me, ident, accept }: { snapshot: Snapshot; me: PlayerRecord; ident: PlayerIdentity; accept: (s: Snapshot) => void }) {
  const v = useMemo(() => computeView(snapshot), [snapshot]);
  const situation = playerSituation(v, me.id);
  const schedule = playerSchedule(v, me.id);
  const standing = standingFor(v, me.id);
  const next = situation.kind === 'play' ? situation.match : null;
  const group = v.groups.find((g) => g.playerIds.includes(me.id));

  return (
    <main className="phone phone--dense">
      <TopBar snapshot={snapshot} round={next?.time ?? v.currentTime} />

      {situation.kind === 'play' ? (
        <NextMatch v={v} snapshot={snapshot} m={situation.match} me={me} ident={ident} accept={accept} />
      ) : (
        <section className="hero" aria-live="polite">
          {situation.kind === 'champion' ? (
            <>
              <Icon name="trophy" size={40} color="#F59E6B" />
              <span className="hero__big">You won {snapshot.name}!</span>
              <span className="hero__text">Champion of {v.n} players. Enjoy it.</span>
            </>
          ) : (
            <>
              <span className="eyebrow">{situation.kind === 'wait' ? 'Up next' : 'Your tournament'}</span>
              <span className="hero__big">{situation.text}</span>
              {situation.kind === 'wait' && situation.match && (
                <span className="hero__text">
                  {stageName(situation.match)} · vs {sideLabel(v, opponentOf(situation.match, me.id))}
                </span>
              )}
              {v.championId && situation.kind !== 'wait' && (
                <span className="hero__text">Champion: {playerName(v, v.championId)}</span>
              )}
            </>
          )}
        </section>
      )}

      {group && standing && (
        <section className="card" aria-labelledby="table-title">
          <div className="card__head">
            <h2 id="table-title" style={{ fontSize: 18 }}>
              Group {group.letter}
            </h2>
            <span className="hint">Top {group.advance} advance</span>
          </div>
          <StandingsTable v={v} st={group.standings} me={me.id} advance={group.advance} caption={`Group ${group.letter} standings`} />
        </section>
      )}
      {!group && v.table && (
        <section className="card" aria-labelledby="table-title">
          <div className="card__head">
            <h2 id="table-title" style={{ fontSize: 18 }}>
              {v.style === 'swiss' ? 'Swiss table' : 'Table'}
            </h2>
            {standing && (
              <span className="hint">
                You are {standing.row.pos}
                {standing.row.tied ? '=' : ''} of {v.n}
                {v.tableCut ? ` · top ${v.tableCut} play the ${v.style === 'swiss' ? 'playoff' : v.tableCut === 2 ? 'final' : 'knockout'}` : ''}
              </span>
            )}
          </div>
          <StandingsTable v={v} st={v.table} me={me.id} advance={v.tableCut ?? undefined} caption="Standings" />
        </section>
      )}

      {schedule.length > 0 && (
        <section className="schedule" aria-labelledby="schedule-title">
          <span className="eyebrow" id="schedule-title">
            Your schedule
          </span>
          {schedule.map((item) => (
            <ScheduleRow key={`${item.match.id}:${item.status}`} v={v} item={item} />
          ))}
        </section>
      )}

      <Link className="btn btn--clear btn--md" href={`/join/${snapshot.code}/plan`}>
        View the full plan
      </Link>
    </main>
  );
}

function sideLabel(v: TournamentView, side: MatchView['sideA']): string {
  if (side.kind === 'player') return playerName(v, side.id);
  if (side.kind === 'bye') return 'Bye';
  return side.text;
}

const STATUS_TEXT: Record<ScheduleItem['status'], string> = {
  now: 'Now',
  next: 'Next',
  later: 'Later',
  won: 'Won',
  lost: 'Lost',
  bye: 'Bye',
  waiting: 'Waiting',
  'if-win': 'If you win',
};

function ScheduleRow({ v, item }: { v: TournamentView; item: ScheduleItem }) {
  const { match: m, status } = item;
  const round = m.stage === 'group' || m.stage === 'rr' ? `Round ${m.round}` : m.roundTitle;
  const score = status === 'won' || status === 'lost' ? scoreLine(m) : '';
  return (
    <div className={cls('schedule__item', (status === 'if-win' || status === 'waiting') && 'schedule__item--muted')}>
      <span className="schedule__round">{round}</span>
      <span className="schedule__opp">{status === 'bye' ? 'Bye (counts as a win)' : `vs ${sideLabel(v, item.opponent)}`}</span>
      <span className={cls('schedule__status', status === 'now' && 'schedule__status--now', status === 'won' && 'schedule__status--won')}>
        {STATUS_TEXT[status]}
        {score && (
          <>
            <br />
            <span style={{ fontWeight: 400 }}>{score}</span>
          </>
        )}
      </span>
    </div>
  );
}

function NextMatch({
  v,
  snapshot,
  m,
  me,
  ident,
  accept,
}: {
  v: TournamentView;
  snapshot: Snapshot;
  m: MatchView;
  me: PlayerRecord;
  ident: PlayerIdentity;
  accept: (s: Snapshot) => void;
}) {
  const opp = opponentOf(m, me.id);
  const oppId = opp.kind === 'player' ? opp.id : null;
  const href = safeHref(m.challengeUrl);
  const [editing, setEditing] = useState(false);
  const ms = snapshot.matchSettings;

  return (
    <section className="hero" aria-labelledby="next-title">
      <span className="eyebrow" id="next-title">
        Your next match · {stageName(m)}
      </span>
      <div className="versus">
        <div className="versus__side">
          <span className="versus__name">{me.name}</span>
          <span className="versus__seed">Seed {v.seedOf[me.id]}</span>
        </div>
        <span className="versus__vs" aria-label="versus">
          VS
        </span>
        <div className="versus__side versus__side--right">
          <span className="versus__name">{oppId ? playerName(v, oppId) : sideLabel(v, opp)}</span>
          {oppId && <span className="versus__seed">Seed {v.seedOf[oppId]}</span>}
        </div>
      </div>
      <div className="tags">
        <span className="tag">Map: {ms.map}</span>
        <span className="tag">{ms.rounds} rounds</span>
        <span className="tag">{RULES_LABEL[ms.rules]}</span>
      </div>
      {href && !editing ? (
        <>
          <a className="btn btn--primary btn--md" href={href} target="_blank" rel="noopener noreferrer">
            Open challenge link
          </a>
          <button type="button" className="btn btn--link" onClick={() => setEditing(true)}>
            Replace the link
          </button>
        </>
      ) : (
        <LinkForm code={snapshot.code} m={m} ident={ident} accept={accept} onDone={() => setEditing(false)} />
      )}
    </section>
  );
}

/** Either player can paste the GeoGuessr challenge link for their match. */
function LinkForm({ code, m, ident, accept, onDone }: { code: string; m: MatchView; ident: PlayerIdentity; accept: (s: Snapshot) => void; onDone: () => void }) {
  const [url, setUrl] = useState(m.challengeUrl ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkLink(url);
    if (!checked.ok || !checked.value) return setError(checked.ok ? 'Paste the challenge link first.' : checked.error);
    setBusy(true);
    setError(null);
    try {
      const res = await request<WithSnapshot>(`/t/${code}/matches/${encodeURIComponent(m.id)}/link`, {
        method: 'POST',
        body: { url: checked.value },
        device: ident.token,
      });
      accept(res.snapshot);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the link.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="stack" style={{ gap: 8 }} onSubmit={submit} noValidate>
      <label className="hero__text" htmlFor="challenge">
        Created the GeoGuessr challenge? Paste the link so your opponent gets it too.
      </label>
      <div className="link-form">
        <input
          id="challenge"
          className="input"
          type="url"
          inputMode="url"
          placeholder="https://www.geoguessr.com/challenge/…"
          value={url}
          aria-invalid={!!error}
          onChange={(e) => {
            setUrl(e.target.value);
            setError(null);
          }}
        />
        <button type="submit" className="btn btn--primary btn--md" disabled={busy}>
          Share
        </button>
      </div>
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}
