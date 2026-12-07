import { MAX_NAME_LENGTH } from './types';

export type Checked<T> = { ok: true; value: T } | { ok: false; error: string };

/** Comparison key for case-insensitive uniqueness. */
export function nameKey(name: string): string {
  return name.normalize('NFKC').toLocaleLowerCase('en');
}

/** Player name: non-empty, trimmed, at most 24 characters, no control characters. */
export function checkName(raw: unknown): Checked<string> {
  if (typeof raw !== 'string') return { ok: false, error: 'Please enter a name.' };
  const name = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Please enter a name.' };
  if ([...name].length > MAX_NAME_LENGTH) {
    return { ok: false, error: `Names can be at most ${MAX_NAME_LENGTH} characters.` };
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/.test(name)) {
    return { ok: false, error: 'That name contains characters that can’t be shown.' };
  }
  return { ok: true, value: name };
}

export function checkTournamentName(raw: unknown): Checked<string> {
  if (typeof raw !== 'string') return { ok: false, error: 'Please enter a tournament name.' };
  const name = raw.normalize('NFC').trim().replace(/\s+/g, ' ');
  if (!name) return { ok: false, error: 'Please enter a tournament name.' };
  if ([...name].length > 60) return { ok: false, error: 'Tournament names can be at most 60 characters.' };
  return { ok: true, value: name };
}

/** Challenge link: empty clears it; otherwise an http(s) URL of reasonable length. */
export function checkLink(raw: unknown): Checked<string | null> {
  if (raw == null || (typeof raw === 'string' && raw.trim() === '')) return { ok: true, value: null };
  if (typeof raw !== 'string' || raw.length > 500) return { ok: false, error: 'That link doesn’t look right.' };
  try {
    const url = new URL(raw.trim());
    if (url.protocol !== 'https:' && url.protocol !== 'http:') {
      return { ok: false, error: 'Links must start with https://' };
    }
    return { ok: true, value: url.toString() };
  } catch {
    return { ok: false, error: 'That link doesn’t look right.' };
  }
}

/** Only ever render http(s) links as hrefs. */
export function safeHref(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
  } catch {
    return null;
  }
}
