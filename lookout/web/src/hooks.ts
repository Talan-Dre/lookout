import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { ApiError } from './api';

export interface Polled<T> {
  data: T | undefined;
  /** The last failure. Stays set while old data is still shown, so the page can say the data may be stale. */
  error: ApiError | undefined;
  loading: boolean;
  reload: () => void;
  /** Replaces the data without waiting for the next poll, for instant feedback after a change. */
  setData: (next: T) => void;
}

/**
 * Loads on mount and then every `intervalMs` while the tab is visible, and
 * again when the tab becomes visible. Changing `key` starts over.
 */
export function usePoll<T>(load: () => Promise<T>, intervalMs: number, key: string): Polled<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [version, setVersion] = useState(0);
  const loadRef = useRef(load);
  useEffect(() => {
    loadRef.current = load;
  });

  useEffect(() => {
    let alive = true;
    let inFlight = false;
    setLoading(true);
    setData(undefined);
    setError(undefined);

    const run = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const next = await loadRef.current();
        if (!alive) return;
        setData(next);
        setError(undefined);
      } catch (caught) {
        if (alive) setError(caught instanceof ApiError ? caught : new ApiError(0, 'unknown', 'Something went wrong'));
      } finally {
        inFlight = false;
        if (alive) setLoading(false);
      }
    };

    void run();
    const timer = window.setInterval(() => {
      if (!document.hidden) void run();
    }, intervalMs);
    const onVisible = () => {
      if (!document.hidden) void run();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [intervalMs, key, version]);

  const reload = useCallback(() => setVersion((v) => v + 1), []);
  return { data, error, loading, reload, setData };
}

/** The current time, refreshed on an interval, so "12 seconds ago" keeps moving between polls. */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** The element's width in pixels, kept current with a ResizeObserver. Zero until measured. */
export function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(element.getBoundingClientRect().width);
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export function useDocumentTitle(title: string): void {
  useEffect(() => {
    document.title = title;
  }, [title]);
}
