// A tiny History-API router: the app has five routes, no need for a library.

import { lazy, Suspense, useEffect, useState, type AnchorHTMLAttributes, type MouseEvent, type ReactElement } from 'react';
import PlayerPage from './pages/PlayerPage';
import { Credit, Loading, NotFoundPage } from './components/ui';

// Only the player's join page is in the main bundle; everything else loads on demand.
const Home = lazy(() => import('./pages/Home'));
const AdminLobby = lazy(() => import('./pages/AdminLobby'));
const PlanPage = lazy(() => import('./pages/PlanPage'));

export function navigate(to: string, { replace = false } = {}) {
  if (replace) history.replaceState(null, '', to);
  else history.pushState(null, '', to);
  window.dispatchEvent(new PopStateEvent('popstate'));
  window.scrollTo(0, 0);
}

export function Link({ href, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const handle = (e: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(e);
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    navigate(href);
  };
  return <a href={href} onClick={handle} {...rest} />;
}

function usePath() {
  const [path, setPath] = useState(location.pathname);
  useEffect(() => {
    const onPop = () => setPath(location.pathname);
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);
  return path;
}

const CODE = '([A-Za-z0-9]{4,8})';
const routes: [RegExp, (code: string) => ReactElement][] = [
  [new RegExp(`^/join/${CODE}/?$`), (code) => <PlayerPage code={code} />],
  [new RegExp(`^/join/${CODE}/plan/?$`), (code) => <PlanPage code={code} mode="player" />],
  [new RegExp(`^/admin/${CODE}/?$`), (code) => <AdminLobby code={code} />],
  [new RegExp(`^/admin/${CODE}/plan/?$`), (code) => <PlanPage code={code} mode="admin" />],
];

export function App() {
  const path = usePath();
  let page: ReactElement = <NotFoundPage />;
  if (path === '/' || path === '') page = <Home />;
  else {
    for (const [re, render] of routes) {
      const m = re.exec(path);
      if (m) {
        const code = m[1].toUpperCase();
        page = <div key={`${re.source}:${code}`}>{render(code)}</div>;
        break;
      }
    }
  }
  return (
    <>
      <Suspense fallback={<Loading />}>{page}</Suspense>
      <Credit />
    </>
  );
}
