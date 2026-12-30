# 0004. Opaque session tokens in a cookie, not JWTs

Status: accepted

## Context

The only client is the app's own web page, served from the same origin as the
API. Sign-out has to really sign out, and a stolen session has to be revocable.

## Decision

On sign-in the server generates 32 random bytes and sends them as a cookie. The
database stores only the SHA-256 of the token with an expiry date. A request
hashes the cookie value and looks it up, so a leaked database does not leak
usable sessions.

The cookie is `HttpOnly` (scripts cannot read it, so an XSS bug cannot copy it),
`SameSite=Lax` and `Secure` in production. `SameSite=Lax` means browsers do not
send it on cross-site POST, PATCH or DELETE requests, which is the defence
against CSRF. As a second layer the API
does not parse form encodings (they get a 415, so a plain HTML form cannot
submit to it), and nothing that changes state is reachable with GET.

Passwords are hashed with scrypt (N=32768, r=8, p=3, one of OWASP's equivalent
configurations; about 200 ms and 32 MiB per hash) and a random salt. The
parameters are stored in each hash, so they can be raised later without
locking anyone out. When
sign-in is attempted with an unknown email the server still verifies against a
dummy hash, so response time does not reveal which emails have accounts, and the
error message is the same for both cases. Registration, sign-in and check-now
are rate limited.

A Content-Security-Policy restricts scripts, styles, fonts and connections to the
page's own origin, and stops other sites from framing the page. That limits what
an injected script could do even if one got through.

## Consequences

- Sign-out deletes the row, so it takes effect immediately. A session can be
  revoked at any time, and expired ones are cleaned up hourly.
- Each authenticated request costs one indexed lookup. At this scale that is
  nothing, and it buys revocation.
- Hashing runs on Node's thread pool, which the checker's DNS lookups share. A
  flood of sign-in attempts could slow checks down; the rate limits bound that.
- It is tied to one origin. A separate mobile client or a third-party API
  consumer would need tokens issued another way, and that would be a new decision.

## Alternatives considered

- **JWTs.** They solve a problem (stateless verification across services) this
  app does not have, and they make revocation awkward: a signed token stays valid
  until it expires, so sign-out needs a deny-list, which is a session table with
  extra steps.
- **Storing the raw token.** A database read would then be enough to impersonate
  every signed-in user.
