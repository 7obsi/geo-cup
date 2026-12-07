import { useState, type FormEvent } from 'react';
import type { MatchView, TournamentView } from '../../shared/engine';
import { checkLink, safeHref } from '../../shared/validate';
import type { AdminApi, WithSnapshot } from '../api';
import { playerName } from './plan';
import { Dialog, Icon } from './ui';

const parseScore = (s: string): number | null => {
  const digits = s.replace(/[^\d]/g, '');
  return digits ? Number(digits) : null;
};

/** Admin: record the winner (and optionally both GeoGuessr scores) and the challenge link. */
export function ResultDialog({
  v,
  m,
  api,
  onSaved,
  onClose,
}: {
  v: TournamentView;
  m: MatchView;
  api: AdminApi;
  onSaved: (r: WithSnapshot) => void;
  onClose: () => void;
}) {
  const a = m.sideA.kind === 'player' ? m.sideA.id : '';
  const b = m.sideB.kind === 'player' ? m.sideB.id : '';
  const [winner, setWinner] = useState<string | null>(m.winnerId);
  const [scoreA, setScoreA] = useState(m.scoreA?.toString() ?? '');
  const [scoreB, setScoreB] = useState(m.scoreB?.toString() ?? '');
  const [link, setLink] = useState(m.challengeUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const onScore = (which: 'A' | 'B', value: string) => {
    const nextA = which === 'A' ? value : scoreA;
    const nextB = which === 'B' ? value : scoreB;
    (which === 'A' ? setScoreA : setScoreB)(value);
    const x = parseScore(nextA);
    const y = parseScore(nextB);
    if (x != null && y != null && x !== y) setWinner(x > y ? a : b);
  };

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save.');
    } finally {
      setBusy(false);
    }
  };

  const save = (e: FormEvent) => {
    e.preventDefault();
    const checked = checkLink(link);
    if (!checked.ok) {
      setError(checked.error);
      return;
    }
    run(async () => {
      if ((checked.value ?? '') !== (m.challengeUrl ?? '')) onSaved(await api.setLink(m.id, checked.value ?? ''));
      if (!m.locked && winner) {
        const sa = parseScore(scoreA);
        const sb = parseScore(scoreB);
        const changed = winner !== m.winnerId || sa !== m.scoreA || sb !== m.scoreB;
        if (changed) {
          onSaved(await api.setResult(m.id, { winnerId: winner, ...(sa != null && { scoreA: sa }), ...(sb != null && { scoreB: sb }) }));
        }
      }
    });
  };

  const href = safeHref(m.challengeUrl);
  return (
    <Dialog open title={`${m.roundTitle} · ${m.label}`} onClose={onClose}>
      <form className="stack" onSubmit={save} style={{ gap: 18 }}>
        {m.locked && (
          <p className="banner">A later match already has a result, so this one can’t change. Clear the later result first.</p>
        )}
        <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <legend className="label" style={{ marginBottom: 8 }}>
            Winner
          </legend>
          <div className="winner-pick">
            {[a, b].map((id) => (
              <button
                key={id}
                type="button"
                className="winner-pick__btn"
                aria-pressed={winner === id}
                disabled={m.locked || busy}
                onClick={() => setWinner(id)}
              >
                <span className="winner-pick__name">{playerName(v, id)}</span>
                <span className="hint">{winner === id ? 'Winner' : 'Seed ' + v.seedOf[id]}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <div className="score-row">
          {(['A', 'B'] as const).map((w) => (
            <div className="field" key={w}>
              <label className="label" htmlFor={`score-${w}`}>
                {playerName(v, w === 'A' ? a : b)} · score
              </label>
              <input
                id={`score-${w}`}
                className="input input--sm"
                inputMode="numeric"
                autoComplete="off"
                placeholder="optional"
                value={w === 'A' ? scoreA : scoreB}
                disabled={m.locked || busy}
                onChange={(e) => onScore(w, e.target.value)}
              />
            </div>
          ))}
        </div>
        <div className="field">
          <label className="label" htmlFor="challenge-link">
            Challenge link
          </label>
          <input
            id="challenge-link"
            className="input input--sm"
            type="url"
            inputMode="url"
            placeholder="https://www.geoguessr.com/challenge/…"
            value={link}
            disabled={busy}
            onChange={(e) => setLink(e.target.value)}
          />
          {href && (
            <a className="hint" href={href} target="_blank" rel="noopener noreferrer">
              <Icon name="link" size={12} /> Open the current link
            </a>
          )}
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog__actions">
          {m.state === 'done' && !m.locked && (
            <button type="button" className="btn btn--link" disabled={busy} onClick={() => run(async () => onSaved(await api.clearResult(m.id)))}>
              Clear result
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn btn--outline" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn--primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save'}
          </button>
        </div>
      </form>
    </Dialog>
  );
}
