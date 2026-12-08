import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { TournamentView } from '../../shared/engine';
import type { Snapshot } from '../../shared/types';

const ICONS = {
  pin: (
    <>
      <path d="M12 22s7-6.2 7-12a7 7 0 1 0-14 0c0 5.8 7 12 7 12z" />
      <circle cx="12" cy="10" r="2.5" />
    </>
  ),
  users: (
    <>
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.9" />
      <path d="M16 3.1a4 4 0 0 1 0 7.8" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  copy: (
    <>
      <rect x="9" y="9" width="13" height="13" rx="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </>
  ),
  x: <path d="M18 6 6 18M6 6l12 12" />,
  qr: (
    <>
      <rect x="3" y="3" width="7" height="7" rx="1" />
      <rect x="14" y="3" width="7" height="7" rx="1" />
      <rect x="3" y="14" width="7" height="7" rx="1" />
      <path d="M14 14h3v3h-3zM20 14v.01M14 20h.01M17 20h4v-3" />
    </>
  ),
  shuffle: <path d="M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5" />,
  trophy: (
    <>
      <path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4z" />
      <path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3" />
    </>
  ),
  link: (
    <>
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </>
  ),
  coin: (
    <>
      <circle cx="12" cy="12" r="9" />
      <circle cx="12" cy="12" r="5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </>
  ),
} as const;

export type IconName = keyof typeof ICONS;

export function Icon({ name, size = 16, color = 'currentColor', width = 2 }: { name: IconName; size?: number; color?: string; width?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={width}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name]}
    </svg>
  );
}

export function Logo({ header = false, admin = false, href }: { header?: boolean; admin?: boolean; href?: string }) {
  const content = (
    <>
      <Icon name="pin" size={header ? 24 : 22} color={header ? '#F59E6B' : '#C2410C'} />
      <span>Geo Cup</span>
      {admin && <span className="logo__role">Admin</span>}
    </>
  );
  const cls = `logo${header ? ' logo--header' : ''}`;
  return href ? (
    <a className={cls} href={href}>
      {content}
    </a>
  ) : (
    <div className={cls}>{content}</div>
  );
}

export type PillTone = 'open' | 'live' | 'done';

export function Pill({ tone, children }: { tone: PillTone; children: ReactNode }) {
  return <span className={`pill pill--${tone}`}>{children}</span>;
}

export function statusPill(s: Snapshot, v: TournamentView | null, round?: number | null): { tone: PillTone; text: string } {
  if (s.status === 'lobby') return { tone: 'open', text: 'Lobby open' };
  if (s.status === 'finished') return { tone: 'done', text: 'Finished' };
  const r = round ?? v?.currentTime;
  return { tone: 'live', text: r ? `Live · Round ${r}` : 'Live' };
}

export function Stepper({
  label,
  hint,
  value,
  min,
  max,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  value: number;
  min: number;
  max: number;
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="setting">
      <div className="setting__text">
        <span className="setting__label" id={id}>
          {label}
        </span>
        <span className="hint">{hint}</span>
      </div>
      <div className="stepper" role="group" aria-labelledby={id}>
        <button type="button" aria-label={`Decrease ${label}`} disabled={disabled || value <= min} onClick={() => onChange(value - 1)}>
          −
        </button>
        <output aria-live="polite">{value}</output>
        <button type="button" aria-label={`Increase ${label}`} disabled={disabled || value >= max} onClick={() => onChange(value + 1)}>
          +
        </button>
      </div>
    </div>
  );
}

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled,
  tabs,
}: {
  label: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
  tabs?: boolean;
}) {
  return (
    <div className={`segmented${tabs ? ' segmented--tabs' : ''}`} role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={v === value} disabled={disabled} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function Toggle<T extends string>(props: {
  label: string;
  hint: string;
  options: readonly (readonly [T, string])[];
  value: T;
  onChange: (v: T) => void;
  disabled?: boolean;
}) {
  return (
    <div className="setting">
      <div className="setting__text">
        <span className="setting__label">{props.label}</span>
        <span className="hint">{props.hint}</span>
      </div>
      <Segmented {...props} />
    </div>
  );
}

/** Native <dialog>: focus trap, Esc to close and the backdrop come for free. */
export function Dialog({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      className="dialog"
      aria-labelledby={titleId}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      {open && (
        <div className="dialog__body">
          <h2 className="dialog__title" id={titleId}>
            {title}
          </h2>
          {children}
        </div>
      )}
    </dialog>
  );
}

/** A short confirmation message that clears itself. */
export function useFlash(ms = 2500): [string | null, (msg: string) => void] {
  const [msg, setMsg] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const flash = useCallback(
    (m: string) => {
      setMsg(m);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(null), ms);
    },
    [ms],
  );
  useEffect(() => () => clearTimeout(timer.current), []);
  return [msg, flash];
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}

/** Footer credit on every page. Opens in a new tab so nobody leaves a running tournament. */
export function Credit() {
  return (
    <footer className="credit">
      <span>
        Made by{' '}
        <a href="https://7obsi.at" target="_blank" rel="noopener noreferrer">
          7obsi
        </a>
      </span>
    </footer>
  );
}

export function Loading() {
  return (
    <main className="phone" aria-busy="true">
      <div className="topbar">
        <Logo />
      </div>
      <p className="lead" role="status">
        Loading…
      </p>
    </main>
  );
}

export function PhoneMessage({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <main className="phone">
      <div className="topbar">
        <Logo href="/" />
      </div>
      <div className="stack">
        <h1 className="title-l">{title}</h1>
        {children}
      </div>
    </main>
  );
}

export function NotFoundPage() {
  return (
    <PhoneMessage title="Tournament not found">
      <p className="lead">Check the code or link. Tournaments are removed 30 days after their last change.</p>
      <a className="btn btn--outline btn--md" href="/">
        Go to the start page
      </a>
    </PhoneMessage>
  );
}

export function AdminLinkNeeded({ code, invalid }: { code: string; invalid: boolean }) {
  return (
    <PhoneMessage title={invalid ? 'This admin link isn’t valid' : 'Open your admin link'}>
      <p className="lead">
        Managing a tournament needs the private admin link you got when you created it (it ends in <code>#key=…</code>). Open it on this
        device once and it’s remembered.
      </p>
      <a className="btn btn--outline btn--md" href={`/join/${code}`}>
        I’m a player: go to the join page
      </a>
    </PhoneMessage>
  );
}

export function ConnectionNote({ connected }: { connected: boolean }) {
  if (connected) return null;
  return (
    <p className="banner" role="status">
      Reconnecting… changes from other devices appear once the connection is back.
    </p>
  );
}

export const cls = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

export function hasResults(s: Snapshot): boolean {
  return Object.values(s.results).some((r) => !!r.winnerId);
}
