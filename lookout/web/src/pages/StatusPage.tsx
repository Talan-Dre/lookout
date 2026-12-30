import type { PublicMonitor } from '../../../shared/types';
import { api } from '../api';
import { Mark } from '../components/Logo';
import { State } from '../components/State';
import { Strip } from '../components/Strip';
import { dateTime, duration, percent, timeOfDay } from '../format';
import { useDocumentTitle, useNow, usePoll } from '../hooks';
import { Link } from '../router';

function overall(monitors: readonly PublicMonitor[]): { tone: 'up' | 'down' | 'neutral'; text: string } {
  if (monitors.length === 0) return { tone: 'neutral', text: 'Nothing is listed on this page yet.' };
  if (monitors.some((m) => m.status === 'down')) return { tone: 'down', text: 'Some services are down.' };
  if (monitors.every((m) => m.status === 'pending')) return { tone: 'neutral', text: 'Waiting for the first checks.' };
  return { tone: 'up', text: 'All services are working.' };
}

/** The page anyone can open. It has no sign-in and no account chrome, and the API never sends it a target. */
export function StatusPage({ slug }: { slug: string }) {
  const { data, error, loading } = usePoll(() => api.status(slug), 30_000, slug);
  const now = useNow(30_000);
  const summary = data ? overall(data.monitors) : undefined;
  useDocumentTitle(summary?.tone === 'down' ? '(Down) Service status' : 'Service status');

  if (error?.status === 404) {
    return (
      <main id="main" tabIndex={-1} className="wrap status">
        <h1 className="headline headline--neutral">There’s no status page here.</h1>
        <p className="muted">Check the link, or ask whoever shared it for the current one.</p>
      </main>
    );
  }

  return (
    <main id="main" tabIndex={-1} className="wrap status">
      <h1 className="headline headline--ink status__title">Service status</h1>
      {summary ? (
        <p className={`status__summary status__summary--${summary.tone}`}>{summary.text}</p>
      ) : (
        <p className="status__summary">{loading ? 'Loading…' : ''}</p>
      )}
      {error && !data && (
        <p className="notice notice--error" role="alert">
          {error.message}
        </p>
      )}

      {data && data.monitors.length > 0 && (
        <ul className="rows">
          {data.monitors.map((monitor) => (
            <li key={monitor.name} className="status__item">
              <div className="status__line">
                <span className="row__name">{monitor.name}</span>
                <State status={monitor.status} />
              </div>
              <Strip outcomes={monitor.recent} fit />
              <p className="row__meta">{percent(monitor.uptime30d)} uptime over 30 days</p>
            </li>
          ))}
        </ul>
      )}

      {data && (
        <section className="section" aria-labelledby="past-heading">
          <h2 className="h2" id="past-heading">
            Recent incidents
          </h2>
          {data.incidents.length === 0 ? (
            <p className="muted">No incidents recorded.</p>
          ) : (
            <ol className="incidents">
              {data.incidents.map((incident) => {
                const ongoing = incident.resolvedAt === null;
                const end = ongoing ? now : new Date(incident.resolvedAt!).getTime();
                return (
                  <li key={incident.id} className="incident">
                    <p className={`incident__title${ongoing ? ' text-down' : ''}`}>
                      {incident.monitorName}: {ongoing ? 'down now' : `was down for ${duration(end - new Date(incident.startedAt).getTime())}`}
                    </p>
                    <p className="muted">
                      Started {dateTime(incident.startedAt)}
                      {incident.resolvedAt ? `, resolved at ${timeOfDay(incident.resolvedAt)}` : ''}
                    </p>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      )}

      <footer className="status__footer">
        <Link to="/" className="wordmark wordmark--small">
          <Mark size={16} />
          Status by Lookout
        </Link>
      </footer>
    </main>
  );
}
