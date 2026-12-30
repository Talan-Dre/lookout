# 0003. Block private targets at connect time, not only at input time

Status: accepted

## Context

A monitoring service is, by design, a service that makes requests to addresses
other people give it. That is server-side request forgery on purpose. Without
limits, anyone could point a monitor at `http://169.254.169.254/` (cloud
metadata), at `localhost`, or at an internal admin panel, and read the outcome
from the monitor's status or error text.

Checking the URL when the monitor is saved is not enough on its own. A hostname
can resolve to a public address today and a private one when the check runs (DNS
rebinding), a public site can redirect to an internal address, and the same
address can be written many ways (`2130706433`, `0x7f.1`, `[::ffff:7f00:1]`,
`localhost.`).

## Decision

Three layers, where the last is the one that is relied on.

1. **At save time** the target is parsed and refused early if its host is a
   private address or `localhost`. This is for a clear error message, not for
   security.
2. **At connect time** every connection goes through `guardedLookup`, a wrapper
   around `dns.lookup`. It checks the addresses the connection is actually about
   to use and refuses if any is private. Because the check is on the resolved
   address that gets dialled, rebinding does not help the attacker. IP literals
   skip DNS entirely, so they are checked separately by `hostProblem`.
3. **Redirects are never followed** (`redirect: 'manual'`). A 301 or 302 counts
   as a response and is reported as one, so a redirect cannot lead the checker
   somewhere internal.

"Private" is a `net.BlockList` of loopback, private, link-local (including
169.254.169.254), carrier-grade NAT, documentation, multicast and reserved
ranges for IPv4 and IPv6. IPv4-mapped IPv6 addresses are unwrapped through the
URL parser and checked as IPv4. A trailing dot is stripped from host names.

Error text shown to users says what was refused and why, and never includes
response bodies, so a blocked or failed probe does not become a way to read an
internal service.

Operators who monitor their own private network can opt in with
`ALLOW_PRIVATE_TARGETS=true`. The server logs a warning at startup when it is on.

## Consequences

- The rebinding case is a test: a stubbed `dns.lookup` makes a harmless-looking
  name resolve to loopback, and the test asserts nothing is contacted.
- Some legitimate setups are blocked by default, such as monitoring a service on
  the same machine. That is the intended trade; the switch exists for them.
- The guard covers the checker. Anything else added later that fetches a
  user-supplied URL has to go through the same lookup.

## Alternatives considered

- **Validate the hostname once and then connect to the IP.** Closes rebinding,
  but breaks TLS server-name checks and virtual hosts unless handled carefully.
  A guarded `lookup` keeps the normal connection path.
- **A deny-list of hostnames.** Misses numeric and mapped forms. Addresses are
  the thing to check.
- **Network-level egress rules only.** The right defence in depth for a real
  deployment, and worth adding, but not something the application should assume
  exists.
