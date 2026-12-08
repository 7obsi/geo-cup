// The generated plan, one view per tournament style. Admins enter results here
// and can preview the other styles; players get the same page read-only.
// (Mockup: Plan.dc.html.)

import { useMemo, useState } from 'react';
import { computeView, describePlan, type MatchView } from '../../shared/engine';
import { seedingFor, STYLE_INFO } from '../../shared/settings';
import { STYLES, type Snapshot, type Style } from '../../shared/types';
import { adminApi, store, type AdminApi, type WithSnapshot } from '../api';
import { BracketBoard, GroupCard, playerName, RoundsGrid, StandingsTable } from '../components/plan';
import { ResultDialog } from '../components/ResultDialog';
import {
  AdminLinkNeeded,
  ConnectionNote,
  hasResults,
  Icon,
  Loading,
  Logo,
  NotFoundPage,
  Pill,
  Segmented,
  statusPill,
} from '../components/ui';
import { Link } from '../router';
import { useAdminToken, useTitle, useTournament } from '../useTournament';

export default function PlanPage({ code, mode }: { code: string; mode: 'admin' | 'player' }) {
  const isAdmin = mode === 'admin';
  const { snapshot, notFound, connected, accept } = useTournament(code);
  const { token, state } = useAdminToken(code, isAdmin);
  const api = useMemo(() => (isAdmin && token ? adminApi(code, token) : null), [isAdmin, code, token]);
  useTitle(snapshot ? `Plan · ${snapshot.name}` : 'Geo Cup');

  if (notFound) return <NotFoundPage />;
  if (isAdmin && (state === 'missing' || state === 'invalid')) return <AdminLinkNeeded code={code} invalid={state === 'invalid'} />;
  if (!snapshot || (isAdmin && !api)) return <Loading />;
  return <Plan s={snapshot} api={api} accept={accept} connected={connected} me={isAdmin ? null : (store.player(code)?.id ?? null)} />;
}

function Plan({ s, api, accept, connected, me }: { s: Snapshot; api: AdminApi | null; accept: (s: Snapshot) => void; connected: boolean; me: string | null }) {
  const admin = !!api;
  const [preview, setPreview] = useState<Style | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const shown = (admin && preview) || s.style;
  const isPreview = shown !== s.style;
  const v = useMemo(() => computeView(isPreview ? { ...s, results: {}, coinFlips: {} } : s, shown), [s, shown, isPreview]);
  const locked = hasResults(s);
  const pill = statusPill(s, v);
  const live = !isPreview && s.status !== 'lobby';
  const onOpen = admin && live ? (m: MatchView) => setOpenId(m.id) : undefined;
  const openMatch = openId ? v.byId[openId] : undefined;
  const meInPlan = me && v.nameOf[me] ? me : null;

  const act = async (work: () => Promise<WithSnapshot>) => {
    setBusy(true);
    setError(null);
    try {
      accept((await work()).snapshot);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const joinOrder = seedingFor(s.style, s.settings) === 'order';
  const groupRounds = Math.max(0, ...v.groups.map((g) => g.rounds.length));
  const perRound = Math.floor(v.n / 2);
  // Round robin → knockout reads top to bottom: table, schedule, then the bracket.
  const knockoutLast = v.style === 'rrko';
  const brackets = v.brackets.map((b) => <BracketBoard key={b.key} v={v} b={b} onOpen={onOpen} me={meInPlan} />);

  return (
    <div>
      <header className="app-header on-navy">
        <div className="app-header__inner">
          <Logo header admin={admin} href="/" />
          <div className="app-header__actions">
            <Pill tone={pill.tone}>{pill.text}</Pill>
            {admin ? (
              <Link className="btn btn--navy-outline" href={`/admin/${s.code}`}>
                Back to lobby
              </Link>
            ) : (
              <Link className="btn btn--navy-outline" href={`/join/${s.code}`}>
                My matches
              </Link>
            )}
          </div>
        </div>
      </header>

      <main className="plan-main">
        <ConnectionNote connected={connected} />
        <div className="plan-head">
          <div className="plan-head__text">
            <span className="eyebrow">Tournament plan · {v.n} players</span>
            <h1 className="plan-title">{s.name}</h1>
            <p className="lead">{describePlan(v)}</p>
          </div>
          {admin && s.status !== 'lobby' && !isPreview && (
            <button
              type="button"
              className="btn btn--outline"
              disabled={busy || locked || joinOrder}
              title={locked ? 'Seeds are locked once a result is entered' : joinOrder ? 'This style seeds by join order' : undefined}
              onClick={() => act(() => api!.reshuffle())}
            >
              <Icon name="shuffle" /> Reshuffle seeds
            </button>
          )}
        </div>

        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {s.status === 'lobby' && (
          <p className="banner">
            {admin
              ? 'The lobby is still open, so this preview uses join order. Seeds are drawn when you start.'
              : 'The admin hasn’t started yet. This is a preview; your group and matches appear when they start.'}
          </p>
        )}

        {admin && <Segmented tabs label="Tournament style" options={STYLES.map((x) => [x, STYLE_INFO[x].title] as const)} value={shown} onChange={(x) => setPreview(x === s.style ? null : x)} />}
        {isPreview && (
          <div className="banner banner--accent">
            <span className="banner__text">
              Previewing {STYLE_INFO[shown].title}. Players still see {STYLE_INFO[s.style].title}.
              {locked && ' Results are in, so the style can no longer change.'}
            </span>
            <button
              type="button"
              className="btn btn--primary"
              disabled={busy || (locked && s.status !== 'lobby')}
              onClick={async () => {
                if (await act(() => api!.config({ style: shown }))) setPreview(null);
              }}
            >
              Use this style
            </button>
          </div>
        )}

        {!isPreview && v.championId && (
          <div className="banner banner--success" role="status">
            <span className="banner__text">
              <Icon name="trophy" size={22} color="#1F6B45" />
              <strong>Champion: {playerName(v, v.championId)}</strong>
            </span>
          </div>
        )}
        {admin &&
          live &&
          v.ties.map((t) => (
            <div className="banner banner--accent" key={`${t.ctx}:${t.playerIds.join()}`}>
              <span className="banner__text">
                <Icon name="coin" size={20} />
                <span>
                  Tie in {t.title}: <strong>{t.playerIds.map((id) => playerName(v, id)).join(', ')}</strong> are level on wins,
                  head-to-head and points.
                </span>
              </span>
              <button type="button" className="btn btn--dark" disabled={busy} onClick={() => act(() => api!.coinflip(t.ctx))}>
                Flip a coin
              </button>
            </div>
          ))}

        {v.n < 2 && <p className="lead">At least 2 players are needed for a plan.</p>}

        {v.groups.length > 0 && (
          <section className="plan-section" aria-labelledby="groups-title">
            <div className="section-head">
              <h2 id="groups-title">Group stage</h2>
              <span className="note">
                {groupRounds} round{groupRounds === 1 ? '' : 's'} · top {v.settings.groups.advance} of each group advance
              </span>
            </div>
            <div className="group-grid">
              {v.groups.map((g) => (
                <GroupCard key={g.letter} v={v} g={g} onOpen={onOpen} me={meInPlan} />
              ))}
            </div>
          </section>
        )}

        {!knockoutLast && brackets}

        {v.table && v.n >= 2 && (
          <>
            <section className="plan-section" aria-labelledby="table-title">
              <div className="section-head">
                <h2 id="table-title">Standings</h2>
                <span className="note">Wins → head-to-head → total GeoGuessr points → coin flip</span>
              </div>
              <div className="table-card">
                <StandingsTable v={v} st={v.table} me={meInPlan} advance={v.tableCut ?? undefined} caption="Standings" />
              </div>
            </section>
            <section className="plan-section" aria-labelledby="rounds-title">
              <div className="section-head">
                <h2 id="rounds-title">{v.style === 'swiss' ? 'Swiss rounds' : `Schedule · ${v.rounds.length} rounds`}</h2>
                <span className="note">
                  {v.style === 'swiss'
                    ? 'Round 1 by seed; later rounds pair players with the same record'
                    : `${perRound} matches per round · ${v.n % 2 ? 'one player rests each round' : 'everyone plays every round'}`}
                </span>
              </div>
              <RoundsGrid v={v} rounds={v.rounds} onOpen={onOpen} me={meInPlan} />
            </section>
          </>
        )}

        {knockoutLast && brackets}
      </main>

      {openMatch && api && (
        <ResultDialog key={openMatch.id} v={v} m={openMatch} api={api} onSaved={(r) => accept(r.snapshot)} onClose={() => setOpenId(null)} />
      )}
    </div>
  );
}
