# Approved password recovery implementation plan

The user approved the design on 2 December 2026. Preserve the existing login,
administrator reset and prior ERP working-tree changes.

1. Add tenant-isolated recovery tokens and compatible recovery email templates
   through additive Security/Runtime source migrations.
2. Implement trusted-origin recovery APIs, bounded throttling, transactional
   password/token/audit/email updates and existing shared-credential semantics.
3. Extend contracts/OpenAPI/generated client and add Forgot password/Reset
   password pages using the incumbent login presentation.
4. Extend the SMTP outbox worker and add an email-only entry point. Document
   required protected provider configuration and fail closed when unavailable.
5. Verify database isolation, concurrent token use, expiry, credential/session
   invalidation, SMTP round trip, auth regressions and browser behavior. Run
   typecheck/build/API/theme/diff checks and document actual activation limits.

Real email activation requires the owner's SMTP provider settings, sender and
public HTTPS origin. No SMTP credentials have been supplied.
