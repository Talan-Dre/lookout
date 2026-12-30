import { useId, useState, type FormEvent } from 'react';
import type { MonitorKind, PublicConfig } from '../../../shared/types';
import { ApiError } from '../api';
import { intervalLabel } from '../format';

export interface MonitorValues {
  kind: MonitorKind;
  name: string;
  target: string;
  intervalSeconds: number;
  public: boolean;
  expectedStatus: number | null;
}

type FieldKey = 'name' | 'target' | 'interval' | 'status';
type Errors = Partial<Record<FieldKey, string>> & { form?: string };

const INTERVALS = [30, 60, 300, 900, 1800, 3600];
const FIELD_BY_SERVER_NAME: Record<string, FieldKey> = {
  name: 'name',
  target: 'target',
  intervalSeconds: 'interval',
  expectedStatus: 'status',
};

/** The server prefixes validation messages with the field name ("name: Give the monitor a name"). */
function explain(error: ApiError): Errors {
  const prefixed = /^(\w+): ([\s\S]*)$/.exec(error.message);
  const field = prefixed?.[1] ? FIELD_BY_SERVER_NAME[prefixed[1]] : undefined;
  if (field && prefixed?.[2]) return { [field]: prefixed[2] };
  if (error.code === 'invalid_target') return { target: error.message };
  if (error.message.startsWith('The interval')) return { interval: error.message };
  return { form: error.message };
}

/** "example.com" is a fine thing to type into a web address box; the server wants the scheme. */
function withScheme(kind: MonitorKind, target: string): string {
  return kind === 'http' && target !== '' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? `https://${target}` : target;
}

function defaultName(kind: MonitorKind, target: string): string {
  try {
    return kind === 'http' ? new URL(target).hostname : (target.split(':')[0] ?? target);
  } catch {
    return target;
  }
}

interface Props {
  mode: 'create' | 'edit';
  config: PublicConfig;
  initial?: MonitorValues;
  onSubmit: (values: MonitorValues) => Promise<void>;
  onCancel?: () => void;
}

export function MonitorForm({ mode, config, initial, onSubmit, onCancel }: Props) {
  const ids = useId();
  const options = INTERVALS.filter((s) => s >= config.minIntervalSeconds);
  const fallbackInterval = options.find((s) => s >= 300) ?? options.at(-1) ?? config.minIntervalSeconds;
  const start: MonitorValues = initial ?? {
    kind: 'http',
    name: '',
    target: '',
    intervalSeconds: fallbackInterval,
    public: false,
    expectedStatus: null,
  };
  if (!options.includes(start.intervalSeconds)) options.push(start.intervalSeconds); // keep an existing custom interval selectable
  options.sort((a, b) => a - b);

  const [kind, setKind] = useState(start.kind);
  const [name, setName] = useState(start.name);
  const [target, setTarget] = useState(start.target);
  const [interval, setInterval] = useState(start.intervalSeconds);
  const [isPublic, setIsPublic] = useState(start.public);
  const [status, setStatus] = useState(start.expectedStatus === null ? '' : String(start.expectedStatus));
  const [errors, setErrors] = useState<Errors>({});
  const [busy, setBusy] = useState(false);

  const id = (field: string) => `${ids}-${field}`;
  const describedBy = (field: FieldKey) => (errors[field] ? `${id(field)}-error` : undefined);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const trimmed = target.trim();
    const expected = status.trim() === '' ? null : Number(status);
    if (trimmed === '') {
      setErrors({ target: kind === 'http' ? 'Enter the address to check' : 'Enter a host and port, like db.example.com:5432' });
      return;
    }
    if (expected !== null && !(Number.isInteger(expected) && expected >= 100 && expected <= 599)) {
      setErrors({ status: 'Enter a status code between 100 and 599' });
      return;
    }
    const finalTarget = withScheme(kind, trimmed);
    setBusy(true);
    setErrors({});
    try {
      await onSubmit({
        kind,
        name: name.trim() || defaultName(kind, finalTarget),
        target: finalTarget,
        intervalSeconds: interval,
        public: isPublic,
        expectedStatus: kind === 'http' ? expected : null,
      });
    } catch (caught) {
      setErrors(caught instanceof ApiError ? explain(caught) : { form: 'Something went wrong. Try again.' });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="form" onSubmit={submit} noValidate>
      {mode === 'create' && (
        <fieldset className="segmented">
          <legend className="field__label">What to check</legend>
          {(['http', 'tcp'] as const).map((value) => (
            <label key={value} className="segmented__option">
              <input
                type="radio"
                name={`${ids}-kind`}
                value={value}
                checked={kind === value}
                onChange={() => {
                  setKind(value);
                  setErrors({});
                }}
              />
              <span>{value === 'http' ? 'Website' : 'Server port'}</span>
            </label>
          ))}
        </fieldset>
      )}

      <div className="field">
        <label className="field__label" htmlFor={id('target')}>
          {kind === 'http' ? 'Web address' : 'Host and port'}
        </label>
        <input
          id={id('target')}
          className="input"
          value={target}
          onChange={(e) => setTarget(e.target.value)}
          placeholder={kind === 'http' ? 'https://example.com/health' : 'db.example.com:5432'}
          inputMode="url"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-invalid={errors.target ? true : undefined}
          aria-describedby={describedBy('target')}
          required
        />
        {errors.target && (
          <p className="field__error" id={`${id('target')}-error`} role="alert">
            {errors.target}
          </p>
        )}
        <p className="field__hint">
          {kind === 'http'
            ? 'Lookout sends a GET request and expects a 2xx or 3xx response.'
            : 'Lookout opens a TCP connection and closes it. It sends no data.'}
        </p>
      </div>

      <div className="field">
        <label className="field__label" htmlFor={id('name')}>
          Name
        </label>
        <input
          id={id('name')}
          className="input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Defaults to the host name"
          maxLength={80}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy('name')}
        />
        {errors.name && (
          <p className="field__error" id={`${id('name')}-error`} role="alert">
            {errors.name}
          </p>
        )}
      </div>

      <div className="field">
        <label className="field__label" htmlFor={id('interval')}>
          Check every
        </label>
        <select
          id={id('interval')}
          className="input"
          value={interval}
          onChange={(e) => setInterval(Number(e.target.value))}
          aria-invalid={errors.interval ? true : undefined}
          aria-describedby={describedBy('interval')}
        >
          {options.map((seconds) => (
            <option key={seconds} value={seconds}>
              {intervalLabel(seconds)}
            </option>
          ))}
        </select>
        {errors.interval && (
          <p className="field__error" id={`${id('interval')}-error`} role="alert">
            {errors.interval}
          </p>
        )}
      </div>

      <label className="check">
        <input type="checkbox" checked={isPublic} onChange={(e) => setIsPublic(e.target.checked)} />
        <span>
          Show on my public status page
          <span className="field__hint">Visitors see the name and uptime, never the address.</span>
        </span>
      </label>

      {kind === 'http' && (
        <details className="more" open={status !== '' || undefined}>
          <summary>More options</summary>
          <div className="field">
            <label className="field__label" htmlFor={id('status')}>
              Expected status code
            </label>
            <input
              id={id('status')}
              className="input input--short"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              placeholder="Any 2xx or 3xx"
              inputMode="numeric"
              aria-invalid={errors.status ? true : undefined}
              aria-describedby={describedBy('status')}
            />
            {errors.status && (
              <p className="field__error" id={`${id('status')}-error`} role="alert">
                {errors.status}
              </p>
            )}
            <p className="field__hint">Set this if a healthy response is something specific, like 204.</p>
          </div>
        </details>
      )}

      {errors.form && (
        <p className="notice notice--error" role="alert">
          {errors.form}
        </p>
      )}

      <div className="form__actions">
        <button className="btn btn--primary" type="submit" disabled={busy}>
          {busy ? 'Saving…' : mode === 'create' ? 'Add monitor' : 'Save changes'}
        </button>
        {onCancel && (
          <button className="btn btn--quiet" type="button" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
