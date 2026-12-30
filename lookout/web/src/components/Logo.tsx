/** The mark is the product in miniature: a strip of checks with one failure. */
export function Mark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" className="mark">
      <rect x="2" y="9" width="4.4" height="14" rx="1.6" fill="var(--up)" />
      <rect x="8.9" y="9" width="4.4" height="14" rx="1.6" fill="var(--up)" />
      <rect x="15.8" y="5" width="4.4" height="22" rx="1.6" fill="var(--down)" />
      <rect x="22.7" y="9" width="4.4" height="14" rx="1.6" fill="var(--up)" />
    </svg>
  );
}
