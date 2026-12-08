# Remove Email Verification and OTP

## Goal

Remove email verification and OTP from registration, login, authenticated access, profile updates, and admin account updates. Keep required registration fields, password hashing, login checks, account active status, and role authorization unchanged. Preserve notification email delivery and all unrelated account data.

## Findings

- OTP is implemented by `backend/authRoutes.js`, `backend/otp.js`, and `backend/otpMailer.js` and is used in login and email changes.
- `backend/auth.js` blocks authenticated requests when `email_verified_at` is null.
- `backend/schema.sql` and migration 001 contain only the verification flag and OTP challenge table.
- Notification email delivery has its own outbox and SMTP mailer. It currently incorrectly depends on the verification flag.
- The configured database (`ccars_db`) currently has both verification objects and the notification outbox. Inspection was read-only.
- Migrations 001–007 are historical upgrade steps and will remain unchanged. Migration 008 will remove only the verification column and OTP table.

## Implementation Plan

1. Replace OTP tests with immediate registration/login tests, disabled-account checks, and removed endpoint checks; update middleware tests to prove active accounts authenticate without verification state.
2. Remove OTP routes/helpers/mailers and all frontend verification screens/redirects.
3. Remove verification checks from middleware, profile and admin account updates, and notification eligibility while preserving account active checks and notification behavior.
4. Remove OTP objects from fresh schema and add migration 008 to drop only those objects without `CASCADE`.
5. Update migration/schema integration tests and README. Retain migration 001 as historical migration history.
6. Run tests, lint, production build, and `git diff --check`; inspect all remaining references and ensure the configured database remains unchanged.

## Data Safety

Migration 008 will not be applied by this task. It must preserve `users` rows and all non-verification tables. The OTP table is verification-only and will be dropped. Shared notification, activity, appointment, patient-record, and authentication data remain untouched.
