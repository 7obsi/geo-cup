// Live tournament state: one GET for a fast first paint, then a WebSocket that
// receives `tournament:updated` with the full snapshot after every change.

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Snapshot } from '../shared/types';
import { ApiError, request, store } from './api';

export function useTournament(code: string) {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [connected, setConnected] = useState(true);
  const version = useRef(0);

  /** Accept a snapshot unless we already have a newer one. */
  const accept = useCallback((s: Snapshot) => {
    if (s.version >= version.current) {
      version.current = s.version;
      setSnapshot(s);
    }
  }, []);

  useEffect(() => {
    version.current = 0;
    setSnapshot(null);
    setNotFound(false);
    let ws: WebSocket | null = null;
    let stopped = false;
    let attempt = 0;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let pingTimer: ReturnType<typeof setInterval> | undefined;
    let lastMessage = Date.now();

    // Closing a socket that is still connecting logs a browser warning (and React's
    // dev double-mount does exactly that), so let such a socket finish opening first.
    const shut = (socket: WebSocket | null) => {
      if (!socket) return;
      socket.onmessage = null;
      if (socket.readyState === WebSocket.CONNECTING) socket.onopen = () => socket.close();
      else socket.close();
    };

    const refresh = () =>
      request<Snapshot>(`/t/${code}`)
        .then(accept)
        .catch((e) => {
          if (e instanceof ApiError && e.status === 404) {
            stopped = true;
            setNotFound(true);
            shut(ws);
          }
        });

    const connect = () => {
      if (stopped) return;
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const socket = new WebSocket(`${proto}://${location.host}/api/t/${code}/ws`);
      ws = socket;
      socket.onopen = () => {
        attempt = 0;
        lastMessage = Date.now();
        setConnected(true);
        clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          // A phone that slept can leave a dead socket behind: replace it.
          if (Date.now() - lastMessage > 60_000) socket.close();
          else if (socket.readyState === WebSocket.OPEN) socket.send('ping');
        }, 20_000);
      };
      socket.onmessage = (e) => {
        lastMessage = Date.now();
        if (e.data === 'pong') return;
        try {
          const msg = JSON.parse(e.data as string);
          if (msg?.type === 'tournament:updated') accept(msg.snapshot as Snapshot);
        } catch {
          // ignore malformed messages
        }
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        clearInterval(pingTimer);
        if (stopped) return;
        setConnected(false);
        retryTimer = setTimeout(connect, Math.min(10_000, 500 * 2 ** attempt++));
      };
      socket.onerror = () => socket.close();
    };

    const onVisible = () => {
      if (document.visibilityState !== 'visible' || stopped) return;
      refresh();
      if (!ws || ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        clearTimeout(retryTimer);
        attempt = 0;
        connect();
      } else if (ws.readyState === WebSocket.OPEN) ws.send('sync');
    };

    refresh();
    connect();
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('online', onVisible);
    return () => {
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(pingTimer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('online', onVisible);
      shut(ws);
    };
  }, [code, accept]);

  return { snapshot, notFound, connected, accept };
}

export type AdminTokenState = 'checking' | 'ok' | 'invalid' | 'missing';

/**
 * The admin token arrives once in the URL fragment (#key=…), which is never sent
 * to the server; it is then kept in localStorage and removed from the address bar.
 */
export function useAdminToken(code: string, enabled = true) {
  const [token] = useState<string | null>(() => {
    if (!enabled) return null;
    const m = /^#(?:key=)?([\w-]{16,})$/.exec(location.hash);
    if (m) {
      store.setAdmin(code, m[1]);
      history.replaceState(history.state, '', location.pathname + location.search);
      return m[1];
    }
    return store.admin(code);
  });
  const [state, setState] = useState<AdminTokenState>(token ? 'checking' : 'missing');

  useEffect(() => {
    if (!token) return;
    let alive = true;
    request(`/t/${code}/admin/check`, { method: 'POST', admin: token })
      .then(() => alive && setState('ok'))
      .catch((e) => alive && setState(e instanceof ApiError && e.status === 401 ? 'invalid' : 'ok'));
    return () => {
      alive = false;
    };
  }, [code, token]);

  return { token, state };
}

/** Sets the document title while a page is shown. */
export function useTitle(title: string) {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
