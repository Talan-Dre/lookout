import type { MonitorStatus } from '../../../shared/types';

interface StateProps {
  status: MonitorStatus;
  paused?: boolean;
}

/** The state in words, with a dot. The word carries the meaning, so colour is never the only signal. */
export function State({ status, paused = false }: StateProps) {
  const kind = paused ? 'paused' : status;
  const word = paused ? 'Paused' : status === 'up' ? 'Up' : status === 'down' ? 'Down' : 'Waiting for first check';
  return (
    <span className={`state state--${kind}`}>
      <span className="state__dot" aria-hidden="true" />
      {word}
    </span>
  );
}
