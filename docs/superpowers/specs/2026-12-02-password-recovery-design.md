# SMTP password recovery — proposed design

Status: approved by the user on 2 December 2026; implementation follows the
companion implementation plan. Real SMTP activation requires provider settings.

## User outcome

The login page includes **Forgot password?**. A user enters their registered
email address and receives an SMTP-delivered reset link. The link opens a
dedicated **Reset password** page with New password and Confirm new password.
Successful submission updates the password and returns the user to normal
sign-in. Both pages reuse the existing login layout, shared controls, semantic
colours and responsive behavior.

## Approach

Recommended: extend the existing encrypted PostgreSQL email outbox and SMTP
sender. This retains durable retries, existing infrastructure and test seams.
Add a dedicated email-only worker entry point so enabling recovery email does
not enable banking, recurring-journal or other financial jobs.

Alternative: send SMTP directly from the request handler. This requires less
queue integration, but ties request latency and availability to SMTP and needs
its own durable retry handling. The existing outbox is the better fit here.

## Request and reset flow

1. `POST /api/v1/auth/forgot-password` validates the email and applies bounded
   per-address and source-IP throttling. It returns the same accepted response
   for eligible and unknown addresses, with consistent response handling.
2. Resolve eligible accounts through the existing login-directory boundary.
   Requests cannot choose a different recipient, tenant or company. Where an
   email has independent organisation memberships, send bounded, clearly
   labelled organisation-specific links only to the registered address.
3. Generate a cryptographically random 32-byte opaque token, valid for fifteen
   minutes. Persist only its digest in a tenant/user-scoped recovery record,
   bound to the current credential version. Queue its link in the existing
   encrypted email payload within the same transaction. Repeated requests and
   retries have explicit delivery identities; existing queued account-created
   and administrator-reset emails remain compatible.
4. Opening the reset page does not consume the token. Keep it out of access logs,
   referrers and browser storage by using a URL fragment, removing that fragment
   from browser history after capture, and retaining the value only in memory.
   Reloading the cleaned page requires reopening the emailed link.
5. `POST /api/v1/auth/reset-password` validates the token and the organisation's
   existing password policy. It atomically checks and consumes the unexpired,
   unused token, updates the credential with the existing password encoder,
   increments credential/session versions, invalidates outstanding recovery
   links and appends a security audit event. Concurrent uses allow one success.
   Existing explicitly shared organisation credentials retain their established
   sharing and session-version rules; independent credentials stay independent.
6. Queue a password-changed notification containing no password. The user signs
   in normally after success. Invalid, expired or used links show a clear action
   to request another link. Requesting a link alone changes no current password,
   account status, permissions or session.

All APIs remain under the independent API service, with contract schemas,
OpenAPI and the generated client updated together. No browser database access
or duplicate Next.js API is introduced. Server-side origin checks, input bounds,
rate limits and token secrecy apply to unauthenticated recovery endpoints.
Never log passwords, tokens, reset URLs, encrypted payloads or SMTP credentials.

## Scope preserved

Existing signed-in Change password, initial-password challenge, multi-organisation
sign-in, company selection, account access rules and governed administrator reset
remain supported. This proposal adds email-link self-service recovery rather
than silently changing the administrator reset approval workflow.

## Configuration needed for real delivery

The protected local runtime currently has none of the required SMTP/email
settings. It needs the selected SMTP host, port and TLS mode, authenticated sender
address, provider credentials, canonical public HTTPS app origin and an encryption
key for queued sensitive email payloads. Secret values must be supplied through
protected runtime configuration. A local SMTP capture service can verify the
entire development flow, but does not prove delivery to a real mailbox.

SMTP account ownership, provider and sender address cannot be inferred from
the repository. Public reset links must use a configured trusted origin rather
than the incoming Host header. Production links require HTTPS. Mail delivery
must remain explicitly unavailable until its configuration is complete.

## Verification and activation

- Unit tests: token generation and digest storage, password policy, uniform
  public responses, throttling, email escaping and expired-link messaging.
- Database/security tests: tenant boundaries, inactive-account denial, token
  expiry/reuse/concurrent consumption, credential-version invalidation, linked
  credential behavior, session invalidation, atomic audit and email writes,
  migration reruns, and compatibility with existing queued messages.
- SMTP tests: TLS/authentication, retry outcomes and a full captured-email link
  round trip. Real mailbox delivery is checked only after provider configuration
  and an intended verification recipient are available.
- Browser tests: Forgot password navigation, accepted response, matching
  passwords, policy errors, success and invalid/expired/used links, keyboard and
  accessibility checks, mobile/desktop and light/dark themes.
- Run relevant authentication regressions, generated API check, typecheck,
  production build, scoped lint, theme audit and diff check.
- Before local activation, back up and rehearse additive schema migrations,
  pin a matched API/web/email-worker release, then verify health and the full
  SMTP reset round trip without starting unrelated worker jobs.

Security reference: [OWASP Forgot Password Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html).
