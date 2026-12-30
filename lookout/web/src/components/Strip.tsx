import { useRef, type CSSProperties } from 'react';
import { useWidth } from '../hooks';

const GAP = 2;
const MIN_TICK = 6;

interface StripProps {
  /** Check outcomes, oldest first. */
  outcomes: readonly boolean[];
  /** The most ticks to show. */
  count?: number;
  /** Show only as many ticks as fit at a readable width, newest on the right. */
  fit?: boolean;
  /** Purely decorative uses (the sign-in page) hide it from screen readers. */
  decorative?: boolean;
}

/**
 * The heartbeat strip: one bar per check, newest on the right. Hollow bars on
 * the left are checks that have not happened yet, so the strip is always the
 * same width and a new monitor reads as "just started" rather than "broken".
 */
export function Strip({ outcomes, count = 40, fit = false, decorative = false }: StripProps) {
  const ref = useRef<HTMLDivElement>(null);
  const width = useWidth(ref);
  const slots = fit && width > 0 ? Math.max(12, Math.min(count, Math.floor((width + GAP) / (MIN_TICK + GAP)))) : count;

  const shown = outcomes.slice(-slots);
  const padding = slots - shown.length;
  const failed = shown.filter((ok) => !ok).length;
  const label =
    shown.length === 0
      ? 'No checks yet'
      : `Last ${shown.length} ${shown.length === 1 ? 'check' : 'checks'}: ${failed === 0 ? 'all passed' : `${failed} failed`}`;

  return (
    <div
      ref={ref}
      className="strip"
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      {Array.from({ length: slots }, (_, index) => {
        const outcome = index < padding ? null : shown[index - padding];
        const kind = outcome === null || outcome === undefined ? 'empty' : outcome ? 'up' : 'down';
        const latest = index === slots - 1 && kind !== 'empty';
        return (
          <span
            key={index}
            className={`tick tick--${kind}${latest ? ' tick--latest' : ''}`}
            style={{ '--i': index } as CSSProperties}
          />
        );
      })}
    </div>
  );
}
