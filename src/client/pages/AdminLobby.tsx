// Admin lobby: invite (QR + link), players, style, settings, summary, Start.
// (Mockup: Lobby.dc.html.) Works on a phone too: the two columns wrap.

import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { computeView } from '../../shared/engine';
import {
  autoSwissRounds,
  effectiveSettings,
  groupLayout,
  maxAdvance,
  maxKnockout,
  nextPow2,
  RULES_LABEL,
  STYLE_INFO,
  summarize,
} from '../../shared/settings';
import { STYLES, type MoveRules, type Snapshot, type Style, type StyleSettings } from '../../shared/types';
import { checkName, checkTournamentName, nameKey } from '../../shared/validate';
import { adminApi, adminUrl, joinUrl, store, type AdminApi, type WithSnapshot } from '../api';
import { QrCode } from '../components/QrCode';
import {
  AdminLinkNeeded,
  ConnectionNote,
  copyText,
  Dialog,
  hasResults,
  Icon,
  Loading,
  Logo,
  NotFoundPage,
  Pill,
  Segmented,
  statusPill,
  Stepper,
  Toggle,
  useFlash,
} from '../components/ui';
import { Link, navigate } from '../router';
import { useAdminToken, useTitle, useTournament } from '../useTournament';

export default function AdminLobby({ code }: { code: string }) {
  const { snapshot, notFound, connected, accept } = useTournament(code);
  const { token, state } = useAdminToken(code);
  const api = useMemo(() => (token ? adminApi(code, token) : null), [code, token]);
  useTitle(snapshot ? `Admin · ${snapshot.name}` : 'Admin · Geo Cup');

  useEffect(() => {
    if (snapshot && state === 'ok') store.remember({ code, name: snapshot.name, role: 'admin' });
  }, [code, snapshot?.name, state]); // eslint-disable-line react-hooks/exhaustive-deps

  if (notFound) return <NotFoundPage />;
  if (state === 'missing' || state === 'invalid') return <AdminLinkNeeded code={code} invalid={state === 'invalid'} />;
  if (!snapshot || !api || !token) return <Loading />;
  return <Lobby s={snapshot} api={api} token={token} accept={accept} connected={connected} />;
}

type Draft = { style: Style; settings: StyleSettings };

function Lobby({ s, api, token, accept, connected }: { s: Snapshot; api: AdminApi; token: string; accept: (s: Snapshot) => void; connected: boolean }) {
  const n = s.players.length;
  const started = s.status !== 'lobby';
  const locked = started && hasResults(s);
  const view = useMemo(() => (started ? computeView(s) : null), [s, started]);
  const pill = statusPill(s, view);

  // Settings change optimistically; the server's snapshot takes over once all requests are back.
  const [draft, setDraft] = useState<Draft | null>(null);
  const inFlight = useRef(0);
  const style = draft?.style ?? s.style;
  const settings = draft?.settings ?? s.settings;
  const eff = effectiveSettings(settings, n);
  const summary = summarize(style, settings, n);

  const [error, setError] = useState<string | null>(null);
  const [message, flash] = useFlash();
  const [busy, setBusy] = useState(false);
  const [qrFull, setQrFull] = useState(false);
  const [editing, setEditing] = useState(false);

  const change = (next: Draft) => {
    setDraft(next);
    setError(null);
    inFlight.current++;
    api
      .config({ style: next.style, settings: next.settings })
      .then((r) => accept(r.snapshot))
      .catch((e: Error) => setError(e.message))
      .finally(() => {
        if (--inFlight.current === 0) setDraft(null);
      });
  };
  const patch = <K extends keyof StyleSettings>(key: K, value: Partial<StyleSettings[K]>) =>
    change({ style, settings: { ...settings, [key]: { ...settings[key], ...value } } });

  const act = async (work: () => Promise<WithSnapshot>, done?: string): Promise<boolean> => {
    setBusy(true);
    setError(null);
    try {
      accept((await work()).snapshot);
      if (done) flash(done);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Something went wrong.');
      return false;
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (await act(() => api.start())) navigate(`/admin/${s.code}/plan`);
  };

  const url = joinUrl(s.code);
  const shownUrl = url.replace(/^https?:\/\//, '');

  // ---- settings for the selected style ----
  const yesNo = [
    ['no', 'No'],
    ['yes', 'Yes'],
  ] as const;
  const seedingOptions = [
    ['random', 'Random'],
    ['order', 'Join order'],
  ] as const;
  let controls: ReactElement;
  if (style === 'groups') {
    const { count } = groupLayout(Math.max(n, 2), eff.groups.groupSize);
    const q = count * eff.groups.advance;
    controls = (
      <>
        <Stepper
          label="Players per group"
          hint={`${count} group${count === 1 ? '' : 's'}`}
          value={eff.groups.groupSize}
          min={3}
          max={8}
          disabled={locked}
          onChange={(groupSize) => patch('groups', { groupSize })}
        />
        <Stepper
          label="Advance per group"
          hint={q >= 2 ? `${q} reach the knockout` : 'The group winner is champion'}
          value={eff.groups.advance}
          min={1}
          max={maxAdvance(eff.groups.groupSize, n)}
          disabled={locked}
          onChange={(advance) => patch('groups', { advance })}
        />
        <Toggle
          label="Third-place match"
          hint={q >= 4 ? 'Losing semi-finalists play off' : 'Needs at least 4 in the knockout'}
          options={yesNo}
          value={eff.groups.thirdPlace ? 'yes' : 'no'}
          disabled={locked}
          onChange={(x) => patch('groups', { thirdPlace: x === 'yes' })}
        />
      </>
    );
  } else if (style === 'single') {
    controls = (
      <>
        <Toggle label="Seeding" hint="How the bracket is filled" options={seedingOptions} value={eff.single.seeding} disabled={locked} onChange={(seeding) => patch('single', { seeding })} />
        <Toggle
          label="Third-place match"
          hint={n >= 4 ? 'Losing semi-finalists play off' : 'Needs at least 4 players'}
          options={yesNo}
          value={eff.single.thirdPlace ? 'yes' : 'no'}
          disabled={locked}
          onChange={(x) => patch('single', { thirdPlace: x === 'yes' })}
        />
      </>
    );
  } else if (style === 'double') {
    controls = (
      <>
        <Toggle label="Seeding" hint="How the bracket is filled" options={seedingOptions} value={eff.double.seeding} disabled={locked} onChange={(seeding) => patch('double', { seeding })} />
        <Toggle
          label="Grand final reset"
          hint="Losers-bracket winner must win twice"
          options={[
            ['yes', 'Yes'],
            ['no', 'No'],
          ]}
          value={eff.double.reset ? 'yes' : 'no'}
          disabled={locked}
          onChange={(x) => patch('double', { reset: x === 'yes' })}
        />
      </>
    );
  } else if (style === 'rr') {
    controls = (
      <Stepper
        label="Times each pair meets"
        hint={eff.rr.legs === 1 ? 'Single round robin' : 'Double round robin'}
        value={eff.rr.legs}
        min={1}
        max={2}
        disabled={locked}
        onChange={(legs) => patch('rr', { legs })}
      />
    );
  } else if (style === 'rrko') {
    const q = eff.rrko.advance;
    const byes = nextPow2(q) - q;
    controls = (
      <>
        <Stepper
          label="Times each pair meets"
          hint={eff.rrko.legs === 1 ? 'Single round robin' : 'Double round robin'}
          value={eff.rrko.legs}
          min={1}
          max={2}
          disabled={locked}
          onChange={(legs) => patch('rrko', { legs })}
        />
        <Stepper
          label="Players in the knockout"
          hint={`Top ${q} of the table${byes ? ` · ${byes} bye${byes === 1 ? '' : 's'} for the top places` : ''}`}
          value={q}
          min={2}
          max={maxKnockout(n)}
          disabled={locked}
          onChange={(advance) => patch('rrko', { advance })}
        />
        <Toggle
          label="Third-place match"
          hint={q >= 4 ? 'Losing semi-finalists play off' : 'Needs at least 4 in the knockout'}
          options={yesNo}
          value={eff.rrko.thirdPlace ? 'yes' : 'no'}
          disabled={locked}
          onChange={(x) => patch('rrko', { thirdPlace: x === 'yes' })}
        />
      </>
    );
  } else {
    controls = (
      <>
        <Stepper
          label="Rounds"
          hint={`Recommended for ${n} players: ${autoSwissRounds(n)}`}
          value={eff.swiss.rounds!}
          min={2}
          max={9}
          disabled={locked}
          onChange={(rounds) => patch('swiss', { rounds })}
        />
        <Toggle
          label="Top cut"
          hint={n >= 4 ? 'Finish with a playoff' : 'Needs at least 4 players'}
          options={[
            ['no', 'No cut'],
            ['yes', 'Top 4 playoff'],
          ]}
          value={eff.swiss.topCut ? 'yes' : 'no'}
          disabled={locked}
          onChange={(x) => patch('swiss', { topCut: x === 'yes' })}
        />
      </>
    );
  }

  return (
    <div>
      <header className="app-header on-navy">
        <div className="app-header__inner">
          <Logo header admin href="/" />
          <div className="app-header__meta">
            <Pill tone={pill.tone}>{pill.text}</Pill>
            <span className="app-header__name">Tournament: {s.name}</span>
          </div>
        </div>
      </header>

      <main className="admin-main">
        <div className="col-left">
          <ConnectionNote connected={connected} />
          <section className="card card--lg" aria-labelledby="invite-title">
            <h2 className="card__title" id="invite-title">
              Invite players
            </h2>
            <div className="invite">
              <QrCode text={url} label={`QR code for ${shownUrl}`} className={started ? 'qr--dim' : ''} />
              <div className="invite__text">
                <span className="note">{started ? 'The lobby is locked. Players who already joined can reopen:' : 'Players scan the code or open:'}</span>
                <span className="invite__url">{shownUrl}</span>
                <div className="chips">
                  <button type="button" className="btn btn--outline" onClick={async () => flash((await copyText(url)) ? 'Join link copied' : 'Copy failed')}>
                    <Icon name="copy" /> Copy link
                  </button>
                  <button type="button" className="btn btn--outline" onClick={() => setQrFull(true)}>
                    <Icon name="qr" /> Show QR full screen
                  </button>
                </div>
                {message && (
                  <span className="flash" role="status">
                    {message}
                  </span>
                )}
              </div>
            </div>
          </section>

          <PlayersCard s={s} api={api} accept={accept} locked={locked} />

          <section className="card card--lg" aria-labelledby="admin-link-title">
            <h2 className="card__title" id="admin-link-title" style={{ fontSize: 18 }}>
              Your admin link
            </h2>
            <p className="hint">This private link is the only way to manage the tournament. Save it to open this page on another device.</p>
            <div>
              <button type="button" className="btn btn--outline" onClick={async () => flash((await copyText(adminUrl(s.code, token))) ? 'Admin link copied' : 'Copy failed')}>
                <Icon name="copy" /> Copy admin link
              </button>
            </div>
          </section>
        </div>

        <div className="col-right">
          <section className="card card--lg" aria-labelledby="style-title">
            <h2 className="card__title" id="style-title">
              Tournament style
            </h2>
            <div className="style-grid">
              {STYLES.map((id) => (
                <button key={id} type="button" className="style-card" aria-pressed={id === style} disabled={locked} onClick={() => change({ style: id, settings })}>
                  <span className="style-card__title">{STYLE_INFO[id].title}</span>
                  <span className="style-card__desc">{STYLE_INFO[id].desc}</span>
                </button>
              ))}
            </div>
          </section>

          <section className="card card--lg" aria-labelledby="settings-title" style={{ gap: 18 }}>
            <h2 className="card__title" id="settings-title">
              Settings · {STYLE_INFO[style].title}
            </h2>
            {controls}
            <div className="setting setting--split">
              <div className="setting__text">
                <span className="setting__label">Match settings</span>
                <span className="hint">
                  Map: {s.matchSettings.map} · {s.matchSettings.rounds} rounds · {RULES_LABEL[s.matchSettings.rules]}
                </span>
              </div>
              <button type="button" className="btn btn--outline" onClick={() => setEditing(true)}>
                Edit
              </button>
            </div>
            {locked && <p className="hint">Style and settings are locked because results have been entered.</p>}
          </section>

          <section className="summary" aria-labelledby="summary-title">
            <span className="eyebrow" id="summary-title">
              {started ? 'The plan players see' : 'The plan Start will generate'}
            </span>
            <p className="summary__text">{summary.text}</p>
            <div className="stats">
              <div className="stat">
                <span className="stat__label">Players</span>
                <span className="stat__value">{n}</span>
              </div>
              <div className="stat">
                <span className="stat__label">Matches</span>
                <span className="stat__value">{summary.matches}</span>
              </div>
              <div className="stat">
                <span className="stat__label">Rounds</span>
                <span className="stat__value">{summary.rounds}</span>
              </div>
            </div>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            {started ? (
              <div className="summary__actions">
                <Link className="btn btn--primary btn--lg" href={`/admin/${s.code}/plan`}>
                  {s.status === 'finished' ? 'View results' : 'View plan and enter results'}
                </Link>
                {!locked && (
                  <button type="button" className="btn btn--navy-outline btn--md" disabled={busy} onClick={() => act(() => api.reopen(), 'Lobby reopened')}>
                    Reopen lobby
                  </button>
                )}
                <span className="summary__note">
                  {locked
                    ? 'Results are in, so players, style and seeds are locked.'
                    : 'Until the first result, changes here regenerate the plan for everyone. You can still add late players by hand.'}
                </span>
              </div>
            ) : (
              <div className="summary__actions">
                <button type="button" className="btn btn--primary btn--lg" disabled={busy || n < 2} onClick={start}>
                  {busy ? 'Starting…' : 'Start tournament'}
                </button>
                <span className="summary__note">
                  {n < 2 ? 'At least 2 players are needed. ' : ''}Starting locks the lobby. Late joiners can still be added by hand before round 1.
                </span>
              </div>
            )}
          </section>
        </div>
      </main>

      {qrFull && <FullScreenQr url={url} shownUrl={shownUrl} name={s.name} onClose={() => setQrFull(false)} />}
      {editing && <MatchSettingsDialog s={s} api={api} accept={accept} onClose={() => setEditing(false)} />}
    </div>
  );
}

function PlayersCard({ s, api, accept, locked }: { s: Snapshot; api: AdminApi; accept: (s: Snapshot) => void; locked: boolean }) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkName(draft);
    if (!checked.ok) return setError(checked.error);
    if (s.players.some((p) => nameKey(p.name) === nameKey(checked.value))) return setError('That name is already taken in this tournament.');
    setBusy(true);
    setError(null);
    try {
      accept((await api.addPlayer(checked.value)).snapshot);
      setDraft('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add the player.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setError(null);
    try {
      accept((await api.removePlayer(id)).snapshot);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not remove the player.');
    }
  };

  return (
    <section className="card card--lg" aria-labelledby="players-title">
      <div className="card__head">
        <h2 className="card__title" id="players-title">
          Players
        </h2>
        <span style={{ fontSize: 15, fontWeight: 600 }} aria-live="polite">
          {s.players.length} joined
        </span>
      </div>
      {s.players.length === 0 ? (
        <p className="hint">No one has joined yet. Share the QR code or the link.</p>
      ) : (
        <ul className="chips" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {s.players.map((p) => (
            <li key={p.id} className={`player-chip${locked ? ' player-chip--static' : ''}`}>
              {p.name}
              {s.status !== 'lobby' && p.seed != null && <span className="hint">#{p.seed}</span>}
              {!locked && (
                <button type="button" className="player-chip__x" aria-label={`Remove ${p.name}`} onClick={() => remove(p.id)}>
                  <Icon name="x" size={14} width={2.4} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!locked && (
        <form className="add-row" onSubmit={add} noValidate>
          <div className="field">
            <label htmlFor="add-player" className="label">
              Add a player manually
            </label>
            <input
              id="add-player"
              className="input input--sm"
              placeholder="Name"
              value={draft}
              aria-invalid={!!error}
              onChange={(e) => {
                setDraft(e.target.value);
                setError(null);
              }}
            />
          </div>
          <button type="submit" className="btn btn--dark" disabled={busy}>
            Add
          </button>
        </form>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

function FullScreenQr({ url, shownUrl, name, onClose }: { url: string; shownUrl: string; name: string; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="qr-full" role="dialog" aria-modal="true" aria-label={`Join ${name}`}>
      <h2 style={{ fontSize: 'clamp(24px, 4vw, 44px)' }}>Join {name}</h2>
      <QrCode text={url} label={`QR code for ${shownUrl}`} />
      <span className="qr-full__url">{shownUrl}</span>
      <button ref={close} type="button" className="btn btn--outline btn--md" onClick={onClose}>
        Close
      </button>
    </div>
  );
}

function MatchSettingsDialog({ s, api, accept, onClose }: { s: Snapshot; api: AdminApi; accept: (s: Snapshot) => void; onClose: () => void }) {
  const [name, setName] = useState(s.name);
  const [map, setMap] = useState(s.matchSettings.map);
  const [rounds, setRounds] = useState(s.matchSettings.rounds);
  const [rules, setRules] = useState<MoveRules>(s.matchSettings.rules);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkTournamentName(name);
    if (!checked.ok) return setError(checked.error);
    if (!map.trim()) return setError('Enter the map players should use.');
    setBusy(true);
    try {
      accept((await api.config({ name: checked.value, matchSettings: { map: map.trim(), rounds, rules } })).snapshot);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save.');
      setBusy(false);
    }
  };

  return (
    <Dialog open title="Tournament and match settings" onClose={onClose}>
      <form className="stack" style={{ gap: 18 }} onSubmit={save} noValidate>
        <div className="field">
          <label className="label" htmlFor="ms-name">
            Tournament name
          </label>
          <input id="ms-name" className="input input--sm" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <label className="label" htmlFor="ms-map">
            Map
          </label>
          <input id="ms-map" className="input input--sm" value={map} placeholder="e.g. A Diverse World" onChange={(e) => setMap(e.target.value)} />
        </div>
        <Stepper label="Rounds per match" hint="GeoGuessr challenges usually have 5" value={rounds} min={1} max={10} onChange={setRounds} />
        <div className="setting">
          <div className="setting__text">
            <span className="setting__label">Movement</span>
            <span className="hint">Shown to players with their match</span>
          </div>
          <Segmented
            label="Movement rules"
            options={[
              ['move', 'Move'],
              ['nomove', 'No move'],
              ['nmpz', 'NMPZ'],
            ]}
            value={rules}
            onChange={setRules}
          />
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog__actions">
          <button type="button" className="btn btn--outline" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            Save
          </button>
        </div>
      </form>
    </Dialog>
  );
}
