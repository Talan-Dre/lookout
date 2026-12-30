import { useCallback, useEffect, useState } from 'react';
import type { PublicConfig, User } from '../../shared/types';
import { ApiError, api, setUnauthorizedHandler } from './api';
import { Shell } from './components/Shell';
import { AuthPage } from './pages/AuthPage';
import { Dashboard } from './pages/Dashboard';
import { MonitorPage } from './pages/MonitorPage';
import { NotFound } from './pages/NotFound';
import { StatusPage } from './pages/StatusPage';
import { navigate, usePath } from './router';

type Boot =
  | { state: 'loading' }
  | { state: 'failed'; message: string }
  | { state: 'ready'; user: User | null; config: PublicConfig };

const STATUS_PATH = /^\/status\/([A-Za-z0-9]+)\/?$/;
const MONITOR_PATH = /^\/monitors\/([^/]+)\/?$/;

export function App() {
  const path = usePath();
  const [boot, setBoot] = useState<Boot>({ state: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    setBoot({ state: 'loading' });
    (async () => {
      try {
        const [config, user] = await Promise.all([
          api.config(),
          api.me().catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 401) return null;
            throw error;
          }),
        ]);
        if (alive) setBoot({ state: 'ready', user, config });
      } catch (error) {
        if (alive) setBoot({ state: 'failed', message: error instanceof ApiError ? error.message : 'Something went wrong.' });
      }
    })();
    return () => {
      alive = false;
    };
  }, [attempt]);

  const setUser = useCallback((user: User | null) => {
    setBoot((current) => (current.state === 'ready' ? { ...current, user } : current));
  }, []);

  // A session that ends while the app is open (it expired, or was signed out elsewhere) returns to the sign-in page.
  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    return () => setUnauthorizedHandler(undefined);
  }, [setUser]);

  // After navigating, move keyboard and screen-reader focus to the new page's content.
  useEffect(() => {
    if (boot.state === 'ready') document.getElementById('main')?.focus({ preventScroll: true });
  }, [path, boot.state]);

  async function signOut() {
    try {
      await api.logout();
    } finally {
      setUser(null);
      navigate('/', { replace: true });
    }
  }

  const status = STATUS_PATH.exec(path);
  if (status?.[1]) return <StatusPage slug={status[1]} />;

  if (boot.state === 'loading') {
    return (
      <Shell>
        <p className="muted" role="status">
          Loading…
        </p>
      </Shell>
    );
  }
  if (boot.state === 'failed') {
    return (
      <Shell>
        <h1 className="headline headline--neutral">Can’t reach Lookout.</h1>
        <p className="muted">{boot.message}</p>
        <button className="btn btn--primary" type="button" onClick={() => setAttempt((n) => n + 1)}>
          Try again
        </button>
      </Shell>
    );
  }

  const { user, config } = boot;
  if (!user) return <AuthPage config={config} onAuthed={setUser} />;

  const monitor = MONITOR_PATH.exec(path);
  return (
    <Shell user={user} onSignOut={signOut}>
      {path === '/' ? (
        <Dashboard user={user} config={config} />
      ) : monitor?.[1] ? (
        <MonitorPage id={monitor[1]} config={config} />
      ) : (
        <NotFound />
      )}
    </Shell>
  );
}
