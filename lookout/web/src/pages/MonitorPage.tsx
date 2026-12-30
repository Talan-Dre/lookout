import { useState } from 'react';
import type { CheckRecord, Incident, MonitorDetail, PublicConfig } from '../../../shared/types';
import { ApiError, api, type MonitorPatch } from '../api';
import { LatencyChart } from '../components/LatencyChart';
import { MonitorForm, type MonitorValues } from '../components/MonitorForm';
import { State } from '../components/State';
import { Strip } from '../components/Strip';
import { ago, clock, dateTime, duration, intervalLabel, milliseconds, percent, timeOfDay } from '../format';
import { useDocumentTitle, useNow, usePoll } from '../hooks';
import { Link, navigate } from '../router';
import { NotFound } from './NotFound';

const LOG_PAGE = 20;

function IncidentItem({ incident, now }: { incident: Incident; now: number }) {
  const ongoing = incident.resolvedAt === null;
  const length = duration((ongoing ? now : new Date(incident.resolvedAt!).getTime()) - new Date(incident.startedAt).getTime());
  return (
    <li className="incident">
      <p className={`incident__title${ongoing ? ' text-down' : ''}`}>
        {ongoing ? `Down for ${length} and counting` : `Was down for ${length}`}
      </p>
      <p className="muted">
        Started {dateTime(incident.startedAt)}
        {incident.resolvedAt ? `, back up at ${timeOfDay(incident.resolvedAt)}` : ''}
      </p>
      {incident.reason && <p className="incident__reason">{incident.reason}</p>}
    </li>
  );
}

function Log({ checks }: { checks: readonly CheckRecord[] }) {
  const [shown, setShown] = useState(LOG_PAGE);
  return (
    <>
      <table className="log">
        <thead>
          <tr>
            <th scope="col">Time</th>
            <th scope="col">Result</th>
            <th scope="col" className="log__num">
              Response
            </th>
          </tr>
        </thead>
        <tbody>
          {checks.slice(0, shown).map((check) => (
            <tr key={check.checkedAt}>
              <td>{clock(check.checkedAt)}</td>
              <td>
                <span className={check.ok ? 'text-up' : 'text-down'}>{check.ok ? 'Passed' : 'Failed'}</span>
                {check.statusCode !== null && <span className="muted"> HTTP {check.statusCode}</span>}
                {check.error && <span className="log__error">{check.error}</span>}
              </td>
              <td className="log__num">{milliseconds(check.latencyMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown < checks.length && (
        <button className="btn btn--quiet btn--small" type="button" onClick={() => setShown((n) => n + LOG_PAGE)}>
          Show older checks
        </button>
      )}
    </>
  );
}

interface Props {
  id: string;
  config: PublicConfig;
}

export function MonitorPage({ id, config }: Props) {
  const { data: monitor, error, loading, reload } = usePoll(() => api.monitor(id), 10_000, id);
  const now = useNow(5_000);
  const [editing, setEditing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [busy, setBusy] = useState<'check' | 'pause' | 'delete' | undefined>();
  const [message, setMessage] = useState<{ tone: 'up' | 'down' | 'neutral'; text: string } | undefined>();

  useDocumentTitle(monitor ? `${monitor.name} · Lookout` : 'Lookout');

  if (error?.status === 404) return <NotFound />;
  if (!monitor) {
    return (
      <>
        <Link to="/" className="back">
          All monitors
        </Link>
        <h1 className="headline headline--neutral">{loading ? 'Loading…' : 'Monitor'}</h1>
        {error && (
          <p className="notice notice--error" role="alert">
            {error.message}
          </p>
        )}
      </>
    );
  }

  async function checkNow() {
    setBusy('check');
    setMessage(undefined);
    try {
      const { check } = await api.checkNow(id);
      setMessage(
        check.ok
          ? { tone: 'up', text: `Passed in ${milliseconds(check.latencyMs)}.` }
          : { tone: 'down', text: `Failed: ${check.error ?? 'no response'}.` },
      );
      reload();
    } catch (caught) {
      setMessage({ tone: 'neutral', text: caught instanceof ApiError ? caught.message : 'The check could not run.' });
    } finally {
      setBusy(undefined);
    }
  }

  async function togglePause(current: MonitorDetail) {
    setBusy('pause');
    setMessage(undefined);
    try {
      await api.updateMonitor(id, { paused: !current.paused });
      reload();
    } catch (caught) {
      setMessage({ tone: 'neutral', text: caught instanceof ApiError ? caught.message : 'Could not update the monitor.' });
    } finally {
      setBusy(undefined);
    }
  }

  async function remove() {
    setBusy('delete');
    try {
      await api.deleteMonitor(id);
      navigate('/');
    } catch (caught) {
      setBusy(undefined);
      setConfirmingDelete(false);
      setMessage({ tone: 'neutral', text: caught instanceof ApiError ? caught.message : 'Could not delete the monitor.' });
    }
  }

  async function save(values: MonitorValues, current: MonitorDetail) {
    // Send only what changed: a changed target restarts the monitor's history of state, and an unchanged one must not.
    const patch: MonitorPatch = {};
    if (values.name !== current.name) patch.name = values.name;
    if (values.target !== current.target) patch.target = values.target;
    if (values.intervalSeconds !== current.intervalSeconds) patch.intervalSeconds = values.intervalSeconds;
    if (values.public !== current.public) patch.public = values.public;
    if (values.expectedStatus !== current.expectedStatus) patch.expectedStatus = values.expectedStatus;
    if (Object.keys(patch).length > 0) {
      await api.updateMonitor(id, patch);
      reload();
    }
    setEditing(false);
  }

  const detail = monitor;
  const initial: MonitorValues = {
    kind: detail.kind,
    name: detail.name,
    target: detail.target,
    intervalSeconds: detail.intervalSeconds,
    public: detail.public,
    expectedStatus: detail.expectedStatus,
  };
  const outcomes = [...detail.checks].reverse().map((c) => c.ok);

  return (
    <>
      <Link to="/" className="back">
        All monitors
      </Link>

      <header className="detail__head">
        <h1 className="headline headline--ink">{detail.name}</h1>
        <p className="detail__target">{detail.target}</p>
        <State status={detail.status} paused={detail.paused} />
      </header>

      {error && (
        <p className="notice notice--error" role="status">
          {error.message} What you see may be out of date.
        </p>
      )}

      <div className="actions">
        <button className="btn btn--primary btn--small" type="button" onClick={checkNow} disabled={busy !== undefined}>
          {busy === 'check' ? 'Checking…' : 'Check now'}
        </button>
        <button className="btn btn--quiet btn--small" type="button" onClick={() => togglePause(detail)} disabled={busy !== undefined}>
          {detail.paused ? 'Resume' : 'Pause'}
        </button>
        <button
          className="btn btn--quiet btn--small"
          type="button"
          aria-expanded={editing}
          onClick={() => setEditing((open) => !open)}
        >
          Edit
        </button>
        {confirmingDelete ? (
          <span className="actions__confirm" role="group" aria-label="Confirm delete">
            <button className="btn btn--danger btn--small" type="button" onClick={remove} disabled={busy === 'delete'}>
              {busy === 'delete' ? 'Deleting…' : 'Delete and its history'}
            </button>
            <button className="btn btn--quiet btn--small" type="button" onClick={() => setConfirmingDelete(false)}>
              Keep it
            </button>
          </span>
        ) : (
          <button className="btn btn--quiet btn--small" type="button" onClick={() => setConfirmingDelete(true)}>
            Delete
          </button>
        )}
      </div>
      {message && (
        <p className={`notice notice--${message.tone}`} role="status">
          {message.text}
        </p>
      )}

      {editing && (
        <section className="panel" aria-labelledby="edit-heading">
          <h2 className="h2" id="edit-heading">
            Edit monitor
          </h2>
          <MonitorForm
            mode="edit"
            config={config}
            initial={initial}
            onSubmit={(values) => save(values, detail)}
            onCancel={() => setEditing(false)}
          />
        </section>
      )}

      <dl className="figures">
        <div>
          <dt>Uptime, 24 hours</dt>
          <dd>{percent(detail.uptime24h)}</dd>
        </div>
        <div>
          <dt>7 days</dt>
          <dd>{percent(detail.uptime7d)}</dd>
        </div>
        <div>
          <dt>30 days</dt>
          <dd>{percent(detail.uptime30d)}</dd>
        </div>
        <div>
          <dt>Average response</dt>
          <dd>{milliseconds(detail.avgLatencyMs24h)}</dd>
        </div>
      </dl>
      <p className="muted figures__note">
        Checks every {intervalLabel(detail.intervalSeconds)}.
        {detail.lastCheckedAt ? ` Last check ${ago(detail.lastCheckedAt, now)}.` : ' No checks have run yet.'}
        {detail.public ? ' Shown on your public status page.' : ''}
      </p>

      <section className="section" aria-labelledby="recent-heading">
        <h2 className="h2" id="recent-heading">
          Recent checks
        </h2>
        <Strip outcomes={outcomes} count={100} fit />
      </section>

      <section className="section" aria-labelledby="latency-heading">
        <h2 className="h2" id="latency-heading">
          Response time
        </h2>
        <LatencyChart checks={detail.checks} />
      </section>

      <section className="section" aria-labelledby="incidents-heading">
        <h2 className="h2" id="incidents-heading">
          Incidents
        </h2>
        {detail.incidents.length === 0 ? (
          <p className="muted">No outages recorded. An incident opens when a monitor fails twice in a row.</p>
        ) : (
          <ol className="incidents">
            {detail.incidents.map((incident) => (
              <IncidentItem key={incident.id} incident={incident} now={now} />
            ))}
          </ol>
        )}
      </section>

      {detail.checks.length > 0 && (
        <section className="section" aria-labelledby="log-heading">
          <h2 className="h2" id="log-heading">
            Check log
          </h2>
          <Log checks={detail.checks} />
        </section>
      )}
    </>
  );
}
