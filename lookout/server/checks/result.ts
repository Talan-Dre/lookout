export interface CheckResult {
  ok: boolean;
  latencyMs: number | null;
  statusCode: number | null;
  error: string | null;
}

export const failure = (error: string): CheckResult => ({ ok: false, latencyMs: null, statusCode: null, error });

/** Turns the zoo of network errors into one short sentence a person can act on. */
export function describeError(error: unknown, timeoutMs: number): string {
  if (!(error instanceof Error)) return 'Unknown error';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return `Timed out after ${timeoutMs} ms`;

  const cause = (error as { cause?: unknown }).cause;
  const code = (cause as { code?: string } | undefined)?.code ?? (error as { code?: string }).code;
  const detail = (cause instanceof Error ? cause.message : error.message) || 'Request failed';

  switch (code) {
    case 'ECONNREFUSED':
      return 'Connection refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'DNS lookup failed';
    case 'ECONNRESET':
      return 'Connection reset by the server';
    case 'UND_ERR_CONNECT_TIMEOUT':
    case 'ETIMEDOUT':
      return `Timed out after ${timeoutMs} ms`;
    case 'EBLOCKED':
      return detail;
    default:
      if (code && (code.startsWith('ERR_TLS') || code.includes('CERT'))) return `TLS error: ${detail}`.slice(0, 300);
      return detail.slice(0, 300);
  }
}
