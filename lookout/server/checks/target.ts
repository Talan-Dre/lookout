import type { MonitorKind } from '../../shared/types.js';

export type ParsedTarget =
  | { kind: 'http'; url: URL; host: string }
  | { kind: 'tcp'; host: string; port: number };

type Parsed = { ok: true; target: ParsedTarget } | { ok: false; message: string };

const fail = (message: string): Parsed => ({ ok: false, message });

export function parseTarget(kind: MonitorKind, raw: string): Parsed {
  if (kind === 'http') {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return fail('Enter a full URL, such as https://example.com/health');
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fail('Only http and https URLs can be monitored');
    if (url.username || url.password) return fail('URLs with a username or password are not supported');
    return { ok: true, target: { kind: 'http', url, host: url.hostname.replace(/^\[|\]$/g, '') } };
  }

  const match = /^(\[[0-9a-fA-F:.]+\]|[A-Za-z0-9._-]+):(\d{1,5})$/.exec(raw);
  if (!match) return fail('Enter host:port, for example db.example.com:5432');
  const host = match[1]!.replace(/^\[|\]$/g, '');
  const port = Number(match[2]);
  if (host.length > 253) return fail('That host name is too long');
  if (port < 1 || port > 65535) return fail('The port must be between 1 and 65535');
  return { ok: true, target: { kind: 'tcp', host, port } };
}
