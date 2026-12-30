import type { LookupFunction } from 'node:net';
import { Agent, fetch } from 'undici';
import { guardedLookup, hostProblem } from './guard.js';
import { describeError, failure, type CheckResult } from './result.js';

export interface HttpCheckOptions {
  timeoutMs: number;
  /** Null means any 2xx or 3xx counts as up. */
  expectedStatus: number | null;
  allowPrivate: boolean;
}

export async function httpCheck(url: URL, { timeoutMs, expectedStatus, allowPrivate }: HttpCheckOptions): Promise<CheckResult> {
  // IP literals never reach DNS, so they have to be checked here.
  const problem = hostProblem(url.hostname, allowPrivate);
  if (problem) return failure(problem);

  const agent = new Agent({
    connect: { lookup: guardedLookup(allowPrivate) as LookupFunction, timeout: timeoutMs },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    keepAliveTimeout: 1,
  });
  const started = performance.now();
  try {
    const response = await fetch(url, {
      dispatcher: agent,
      method: 'GET',
      // A redirect to an internal address is a classic way around an allow-list, so never follow one.
      redirect: 'manual',
      headers: { 'user-agent': 'Lookout/0.1 (uptime monitor)', accept: '*/*' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const latencyMs = Math.round(performance.now() - started);
    await response.body?.cancel();

    const ok = expectedStatus === null ? response.status >= 200 && response.status < 400 : response.status === expectedStatus;
    return {
      ok,
      latencyMs,
      statusCode: response.status,
      error: ok ? null : `Expected ${expectedStatus ?? '2xx or 3xx'}, got ${response.status}`,
    };
  } catch (error) {
    return failure(describeError(error, timeoutMs));
  } finally {
    await agent.close().catch(() => undefined);
  }
}
