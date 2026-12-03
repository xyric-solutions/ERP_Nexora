# SMTP password recovery

The login page links to `/forgot-password`. Recovery email opens
`/reset-password#token=...`. Only the final password submission consumes the
15-minute, single-use link. Token digests are tenant/user/credential-version
bound; queued links are encrypted. Opening or requesting a link does not change
credentials. Password updates, token consumption, security audit and notification
enqueue commit together. Existing sessions and outstanding links become invalid.
Explicitly shared organisation credentials keep their existing sharing rules.
An independent organisation credential is unaffected.

The existing signed-in Change password and governed administrator temporary
password reset remain supported. Recovery sends a link rather than a password.
The user signs in normally after choosing a new password.

## Required configuration

Real mailbox delivery requires an owner-provided SMTP server/port, authorised
sender, provider credentials and trusted public HTTPS app origin. No real SMTP
provider credentials or public origin have been supplied for the local runtime.
`PASSWORD_RECOVERY_ENABLED` defaults to `false`; requests return a clear 503 while
recovery is unconfigured. An accepted request uses the same 202 response for
eligible and unknown emails and is throttled by email and source IP.

Configure these values through the deployment environment or the existing local
Windows-encrypted runtime store:

| Setting | Meaning |
| --- | --- |
| `PASSWORD_RECOVERY_ENABLED=true` | Enable recovery only with the full configuration below. |
| `CREDENTIAL_EMAIL_ENABLED=true` | Enable the encrypted durable email outbox. |
| `CREDENTIAL_EMAIL_PROVIDER=smtp` | Select the existing SMTP sender. |
| `CREDENTIAL_EMAIL_ORIGIN` | Trusted public HTTPS application origin; never taken from request headers. |
| `CREDENTIAL_EMAIL_ENCRYPTION_KEY` | Base64-encoded 32-byte encryption key; preserve it across worker/API restarts. |
| `SMTP_HOST`, `SMTP_PORT` | Provider hostname and port, normally STARTTLS 587 or implicit TLS 465. |
| `SMTP_FROM` | Provider-authorised sender email address. |
| `SMTP_USER`, `SMTP_PASSWORD` | Matching provider credentials when authentication is required. |

For the current Windows runtime, the interactive helper accepts non-secret
arguments and prompts for the password with concealed input:

```powershell
powershell -NoProfile -File scripts/configure-password-recovery-smtp.ps1 `
  -SmtpServer '<provider-host>' -SmtpPort 587 `
  -SenderAddress '<authorised-sender-email>' `
  -PublicAppOrigin 'https://<public-app-host>' -SmtpUsername '<smtp-username>'
```

Replace the placeholders with the owner's real settings. The helper preserves
the previous encrypted configuration, generates an encryption key only if missing,
and writes the SMTP password as a DPAPI SecureString. It does not start services
or send email. It adds the supplied HTTPS app origin to the existing exact Origin
allowlist without introducing a wildcard. The public app must already be served
at that origin with its normal API base URL/proxy configuration; the helper does
not provision a domain or HTTPS endpoint. Do not paste credentials into chat, commit runtime configuration,
rotate a configured outbox key casually, or put a password in a command argument.
The same Windows account must load the protected store.

## Migration and runtime

The local reviewed API/web build is already deployed at
`http://localhost:3000/forgot-password`, build `fJOc0D_A2hdUgAiSdCBMF`.
Security 34 and Runtime 3 are applied with original business data preserved.
Real delivery is still disabled pending the provider settings. For this local
candidate, after configuration and API restart use
`powershell -NoProfile -File tmp/password-recovery-release/start-email.ps1` to
load the protected store and start the matched email-only worker.

Security migration 34 creates tenant-isolated recovery records and a bounded
digest resolver. Runtime migration 3 extends the outbox templates and adds
separate delivery identities while retaining legacy email rows and deduplication.
Back up and rehearse these additive migrations before applying them to business
data. Use the existing source migration command with the intended migration role:

```powershell
npm.cmd run db:migrate:source
```

Deploy the API, web, shared packages and email worker from one matched build.
The email-only entry point uses the existing database/SMTP/outbox key settings:

```powershell
npm.cmd run start:email --workspace @nexora/worker
```

It deliberately starts no financial schedulers or job processors. Do not enable
the general worker solely to deliver recovery email. The SMTP sender requires
TLS for production connections to non-loopback servers, validates certificates,
and retries transient delivery failures with bounded exponential backoff.
Expired/superseded reset email is not sent; terminal outbox payloads are cleared.

## Verification

Integration tests create and remove an isolated database on the disposable test
PostgreSQL server. They exercise the actual SMTP protocol against a loopback
capture server, use the delivered reset link, and verify password/session/audit
behavior. This proves the delivery flow, not delivery through a real provider.
After configuring the provider, verify a reset to an intended test mailbox and
normal sign-in, then verify that the old password, old session and reused link
are rejected. Never print tokens, reset links, payloads or credentials in logs.

Primary checks:

```powershell
npm.cmd run test:unit -- tests/unit/password-recovery.test.ts tests/unit/worker-send-email.test.ts tests/unit/auth-change-password.test.ts
npm.cmd run test:integration -- tests/integration/password-recovery.test.ts tests/integration/first-password-change.test.ts
npm.cmd run test:contract -- tests/contract/openapi.test.ts
npm.cmd run typecheck
npm.cmd run build:web
npm.cmd run api:check
```

Use `tests/e2e/password-recovery.spec.ts` against a temporary production web
server for browser checks with isolated API fixtures. Test both themes and
mobile/tablet/desktop widths. No live password or business record needs to be
changed for those browser checks.
