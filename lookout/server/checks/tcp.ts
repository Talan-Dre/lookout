import net from 'node:net';
import { guardedLookup, hostProblem } from './guard.js';
import { describeError, failure, type CheckResult } from './result.js';

export interface TcpCheckOptions {
  timeoutMs: number;
  allowPrivate: boolean;
}

/** Up means the TCP handshake completed. Nothing is sent. */
export function tcpCheck(host: string, port: number, { timeoutMs, allowPrivate }: TcpCheckOptions): Promise<CheckResult> {
  const problem = hostProblem(host, allowPrivate);
  if (problem) return Promise.resolve(failure(problem));

  return new Promise((resolve) => {
    const started = performance.now();
    const socket = net.connect({ host, port, lookup: guardedLookup(allowPrivate) });
    let settled = false;
    const finish = (result: CheckResult) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.once('connect', () =>
      finish({ ok: true, latencyMs: Math.round(performance.now() - started), statusCode: null, error: null }),
    );
    socket.once('timeout', () => finish(failure(`Timed out after ${timeoutMs} ms`)));
    socket.once('error', (error) => finish(failure(describeError(error, timeoutMs))));
  });
}
