import { lazy, Suspense } from 'react';
import { useLocation } from './lib/router';
import { Home } from './screens/Home';
import { Coach } from './screens/Coach';

const Console = lazy(() => import('./screens/Console'));
const Report = lazy(() => import('./screens/Report'));
const SelfTest = lazy(() => import('./screens/SelfTest'));
const Demo = lazy(() => import('./screens/Demo'));
const Leash = lazy(() => import('./screens/Leash'));
const Scoreboard = lazy(() => import('./screens/Scoreboard'));
const Coach2 = lazy(() => import('./screens/coach2/Coach2'));

export function App() {
  const url = useLocation();
  const path = url.pathname;
  if (path === '/coach') return <Coach key={url.search} params={url.searchParams} />;
  if (path === '/coach2')
    return (
      <Suspense fallback={null}>
        <Coach2 />
      </Suspense>
    );
  if (path === '/scoreboard')
    return (
      <Suspense fallback={null}>
        <Scoreboard />
      </Suspense>
    );
  if (path === '/console')
    return (
      <Suspense fallback={null}>
        <Console />
      </Suspense>
    );
  if (path === '/demo')
    return (
      <Suspense fallback={null}>
        <Demo />
      </Suspense>
    );
  if (path === '/selftest')
    return (
      <Suspense fallback={null}>
        <SelfTest />
      </Suspense>
    );
  const l = path.match(/^\/leash\/([\w-]{20,64})$/);
  if (l)
    return (
      <Suspense fallback={null}>
        <Leash token={l[1]!} />
      </Suspense>
    );
  const r = path.match(/^\/r\/([\w-]{20,64})$/);
  if (r)
    return (
      <Suspense fallback={null}>
        <Report token={r[1]!} />
      </Suspense>
    );
  return <Home />;
}
