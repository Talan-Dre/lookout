import { useState } from 'react';
import type { Monitor, PublicConfig, User } from '../../../shared/types';
import { api } from '../api';
import { MonitorForm, type MonitorValues } from '../components/MonitorForm';
import { State } from '../components/State';
import { Strip } from '../components/Strip';
import { ago, percent, plural } from '../format';
import { useDocumentTitle, useNow, usePoll } from '../hooks';
import { Link } from '../router';

interface Summary {
  tone: 'up' | 'down' | 'neutral';
  text: string;
}

function summarize(monitors: readonly Monitor[]): Summary {
  const active = monitors.filter((m) => !m.paused);
  if (monitors.length === 0) return { tone: 'neutral', text: 'Nothing is being monitored yet.' };
  if (active.length === 0) return { tone: 'neutral', text: 'All monitors are paused.' };
  const down = active.filter((m) => m.status === 'down').length;
  if (down > 0) {
    return { tone: 'down', text: `${down} of ${plural(active.length, 'monitor')} ${down === 1 ? 'is' : 'are'} down.` };
  }
  const waiting = active.filter((m) => m.status === 'pending').length;
  if (waiting === active.length) return { tone: 'neutral', text: 'Waiting for the first checks.' };
  return { tone: 'up', text: active.length === 1 ? 'Your monitor is up.' : `All ${active.length} monitors are up.` };
}

function Row({ monitor, now }: { monitor: Monitor; now: number }) {
  return (
    <li>
      <Link to={`/monitors/${monitor.id}`} className="row">
        <span className="row__id">
          <span className="row__name">{monitor.name}</span>
          <span className="row__target">{monitor.target}</span>
        </span>
        <span className="row__strip">
          <Strip outcomes={monitor.recent} />
        </span>
        <span className="row__figures">
          <State status={monitor.status} paused={monitor.paused} />
          <span className="row__meta">
            {monitor.uptime24h === null ? 'No checks yet' : `${percent(monitor.uptime24h)} in 24 h`}
          </span>
          {monitor.lastCheckedAt && !monitor.paused && (
            <span className="row__meta">Checked {ago(monitor.lastCheckedAt, now)}</span>
          )}
        </span>
      </Link>
    </li>
  );
}

function PublicPageLink({ slug }: { slug: string }) {
  const [copied, setCopied] = useState(false);
  const path = `/status/${slug}`;
  const address = `${window.location.origin}${path}`;

  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard access can be refused; the address is on screen to copy by hand.
    }
  }

  return (
    <section className="aside" aria-labelledby="public-heading">
      <h2 className="h2" id="public-heading">
        Public status page
      </h2>
      <p className="muted">Monitors you mark as public appear here. Anyone with the link can see it, no account needed.</p>
      <p className="aside__address">
        <Link to={path}>{address}</Link>
      </p>
      <button className="btn btn--quiet btn--small" type="button" onClick={copy}>
        {copied ? 'Copied' : 'Copy link'}
      </button>
    </section>
  );
}

interface Props {
  user: User;
  config: PublicConfig;
}

export function Dashboard({ user, config }: Props) {
  const { data: monitors, error, loading, reload } = usePoll(api.monitors, 10_000, 'monitors');
  const now = useNow(10_000);
  const [adding, setAdding] = useState(false);
  const [formKey, setFormKey] = useState(0);

  const summary = monitors ? summarize(monitors) : undefined;
  const down = monitors?.filter((m) => !m.paused && m.status === 'down').length ?? 0;
  useDocumentTitle(down > 0 ? `(${down} down) Lookout` : 'Lookout');

  async function create(values: MonitorValues) {
    const created = await api.createMonitor(values);
    try {
      await api.checkNow(created.id); // first result straight away, rather than after the next poll
    } catch {
      // The scheduler will pick it up within seconds either way.
    }
    setAdding(false);
    setFormKey((k) => k + 1);
    reload();
  }

  const empty = monitors !== undefined && monitors.length === 0;
  const atLimit = monitors !== undefined && monitors.length >= config.maxMonitorsPerUser;
  const showForm = (adding || empty) && !atLimit;

  return (
    <>
      <div className="summary">
        {summary ? (
          <h1 className={`headline headline--${summary.tone}`}>{summary.text}</h1>
        ) : (
          <h1 className="headline headline--neutral">{loading ? 'Loading…' : 'Monitors'}</h1>
        )}
        {monitors && monitors.length > 0 && (
          <button
            className="btn btn--primary"
            type="button"
            aria-expanded={showForm}
            disabled={atLimit}
            onClick={() => setAdding((open) => !open)}
          >
            Add monitor
          </button>
        )}
      </div>

      {error && (
        <p className="notice notice--error" role="status">
          {monitors ? `${error.message} The list below may be out of date.` : error.message}
        </p>
      )}
      {atLimit && (
        <p className="notice" role="status">
          You’re using all {config.maxMonitorsPerUser} monitors. Delete one to add another.
        </p>
      )}

      {showForm && (
        <section className="panel" aria-labelledby="add-heading">
          <h2 className="h2" id="add-heading">
            {empty ? 'Add your first monitor' : 'Add a monitor'}
          </h2>
          {empty && (
            <p className="muted">Enter a website or a server’s host and port. The first check runs straight away.</p>
          )}
          <MonitorForm
            key={formKey}
            mode="create"
            config={config}
            onSubmit={create}
            onCancel={empty ? undefined : () => setAdding(false)}
          />
        </section>
      )}

      {monitors && monitors.length > 0 && (
        <ul className="rows">
          {monitors.map((monitor) => (
            <Row key={monitor.id} monitor={monitor} now={now} />
          ))}
        </ul>
      )}

      <PublicPageLink slug={user.statusSlug} />
    </>
  );
}
