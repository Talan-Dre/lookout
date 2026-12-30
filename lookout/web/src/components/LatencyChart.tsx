import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { CheckRecord } from '../../../shared/types';
import { clock, milliseconds } from '../format';
import { useWidth } from '../hooks';

const HEIGHT = 176;
const PAD = { top: 10, right: 10, bottom: 24, left: 52 };

/** Rounds up to 1, 2, 2.5 or 5 times a power of ten, so the axis ends on a number people would pick. */
function niceCeiling(value: number): number {
  if (value <= 0) return 100;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const fraction = value / magnitude;
  const step = [1, 2, 2.5, 5, 10].find((s) => fraction <= s) ?? 10;
  return step * magnitude;
}

interface Props {
  /** Newest first, as the API returns them. */
  checks: readonly CheckRecord[];
}

export function LatencyChart({ checks }: Props) {
  const frame = useRef<HTMLDivElement>(null);
  const measured = useWidth(frame);
  const width = measured > 0 ? measured : 640;
  const [hover, setHover] = useState<number | null>(null);

  const ordered = useMemo(() => [...checks].reverse(), [checks]); // oldest first, left to right
  const top = useMemo(() => niceCeiling(Math.max(0, ...ordered.map((c) => c.latencyMs ?? 0))), [ordered]);

  if (ordered.length < 2) {
    return <p className="muted">The chart appears after the second check.</p>;
  }

  const plotW = width - PAD.left - PAD.right;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x = (i: number) => PAD.left + (i / (ordered.length - 1)) * plotW;
  const y = (ms: number) => PAD.top + (1 - ms / top) * plotH;

  // One line segment per unbroken run of successful checks, so a failure leaves a visible gap.
  const runs: string[] = [];
  let current: string[] = [];
  ordered.forEach((check, i) => {
    if (check.ok && check.latencyMs !== null) {
      current.push(`${current.length === 0 ? 'M' : 'L'}${x(i).toFixed(1)} ${y(check.latencyMs).toFixed(1)}`);
    } else if (current.length > 0) {
      runs.push(current.join(' '));
      current = [];
    }
  });
  if (current.length > 0) runs.push(current.join(' '));

  const failures = ordered.flatMap((check, i) => (check.ok ? [] : [i]));
  const latencies = ordered.flatMap((c) => (c.ok && c.latencyMs !== null ? [c.latencyMs] : []));
  const first = ordered[0]!;
  const last = ordered[ordered.length - 1]!;
  const selected = ordered[hover ?? ordered.length - 1]!;

  const summary =
    `Response time over the last ${ordered.length} checks` +
    (latencies.length > 0 ? `, from ${Math.min(...latencies)} to ${Math.max(...latencies)} ms` : '') +
    (failures.length > 0 ? `, with ${failures.length} failed` : '');

  const onMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    const position = ((event.clientX - box.left - PAD.left) / plotW) * (ordered.length - 1);
    setHover(Math.max(0, Math.min(ordered.length - 1, Math.round(position))));
  };

  return (
    <div className="chart" ref={frame}>
      <svg
        width={width}
        height={HEIGHT}
        viewBox={`0 0 ${width} ${HEIGHT}`}
        role="img"
        aria-label={summary}
        onPointerMove={onMove}
        onPointerDown={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {[0, top / 2, top].map((tick) => (
          <g key={tick}>
            <line className="chart__grid" x1={PAD.left} x2={width - PAD.right} y1={y(tick)} y2={y(tick)} />
            <text className="chart__axis" x={PAD.left - 8} y={y(tick)} textAnchor="end" dominantBaseline="middle">
              {tick === 0 ? '0' : milliseconds(tick)}
            </text>
          </g>
        ))}
        {failures.map((i) => (
          <line key={i} className="chart__failure" x1={x(i)} x2={x(i)} y1={PAD.top} y2={PAD.top + plotH} />
        ))}
        {runs.map((d) => (
          <path key={d} className="chart__line" d={d} />
        ))}
        {hover !== null && (
          <line className="chart__cursor" x1={x(hover)} x2={x(hover)} y1={PAD.top} y2={PAD.top + plotH} />
        )}
        {selected.ok && selected.latencyMs !== null && (
          <circle className="chart__dot" cx={x(hover ?? ordered.length - 1)} cy={y(selected.latencyMs)} r={4} />
        )}
        <text className="chart__axis" x={PAD.left} y={HEIGHT - 6} textAnchor="start">
          {clock(first.checkedAt)}
        </text>
        <text className="chart__axis" x={width - PAD.right} y={HEIGHT - 6} textAnchor="end">
          {clock(last.checkedAt)}
        </text>
      </svg>
      <p className="chart__readout">
        <span>{clock(selected.checkedAt)}</span>{' '}
        {selected.ok ? (
          <strong>{milliseconds(selected.latencyMs)}</strong>
        ) : (
          <strong className="text-down">Failed: {selected.error ?? 'no response'}</strong>
        )}
      </p>
    </div>
  );
}
