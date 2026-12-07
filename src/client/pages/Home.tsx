// Start page: create a tournament (becoming its admin) or jump to a join code.

import { useState, type FormEvent } from 'react';
import { checkTournamentName } from '../../shared/validate';
import { request, store } from '../api';
import { Logo } from '../components/ui';
import { Link, navigate } from '../router';
import { useTitle } from '../useTournament';

export default function Home() {
  useTitle('Geo Cup · GeoGuessr tournaments');
  const [name, setName] = useState('GeoGuessr Cup');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const recent = store.recent();

  const create = async (e: FormEvent) => {
    e.preventDefault();
    const checked = checkTournamentName(name);
    if (!checked.ok) return setError(checked.error);
    setBusy(true);
    setError(null);
    try {
      const res = await request<{ code: string; adminToken: string }>('/tournaments', { method: 'POST', body: { name: checked.value } });
      store.setAdmin(res.code, res.adminToken);
      store.remember({ code: res.code, name: checked.value, role: 'admin' });
      navigate(`/admin/${res.code}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create the tournament.');
      setBusy(false);
    }
  };

  const join = (e: FormEvent) => {
    e.preventDefault();
    const c = code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (c.length >= 4) navigate(`/join/${c}`);
  };

  return (
    <main className="phone">
      <div className="topbar">
        <Logo />
      </div>
      <div className="stack">
        <h1 className="title-xl">Run a GeoGuessr cup</h1>
        <p className="lead">
          Players join from their phones with a QR code. You pick groups, brackets, round robin or Swiss, and Geo Cup builds the whole plan.
        </p>
      </div>

      <form className="home-card" onSubmit={create} noValidate>
        <div className="field">
          <label className="label" htmlFor="t-name">
            Tournament name
          </label>
          <input
            id="t-name"
            className="input"
            value={name}
            maxLength={70}
            aria-invalid={!!error}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
          {error && (
            <span className="error" role="alert">
              {error}
            </span>
          )}
        </div>
        <button type="submit" className="btn btn--primary btn--lg" disabled={busy}>
          {busy ? 'Creating…' : 'Create tournament'}
        </button>
        <span className="hint">You get a private admin page. Bookmark it, it is how you manage the tournament.</span>
      </form>

      <form className="home-card" onSubmit={join}>
        <div className="field">
          <label className="label" htmlFor="code">
            Joining a tournament?
          </label>
          <div className="link-form">
            <input
              id="code"
              className="input input--sm"
              placeholder="Code, e.g. GEO7K"
              autoCapitalize="characters"
              autoComplete="off"
              value={code}
              onChange={(e) => setCode(e.target.value)}
            />
            <button type="submit" className="btn btn--dark">
              Join
            </button>
          </div>
        </div>
      </form>

      {recent.length > 0 && (
        <section className="stack" aria-labelledby="recent-title">
          <span className="eyebrow" id="recent-title">
            On this device
          </span>
          <div className="recent">
            {recent.map((r) => (
              <Link key={`${r.role}:${r.code}`} href={r.role === 'admin' ? `/admin/${r.code}` : `/join/${r.code}`}>
                <span>{r.name}</span>
                <span className="hint">
                  {r.code} · {r.role === 'admin' ? 'Admin' : 'Player'}
                </span>
              </Link>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
