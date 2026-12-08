# CCAR
A web-based platform where students and staff can book clinic appointments online, while clinic staff manage schedules and maintain basic health records. The system provides a centralized way to organize consultations and reduce walk-in congestion at the campus clinic.

## Database setup

`backend/schema.sql` is the single authoritative schema for a new, empty PostgreSQL database. Configure the connection in `backend/.env`, create an empty database, then apply `backend/schema.sql` before starting the server. The server does not alter the schema at startup.

For an existing installation using the current normalized CCARS `users` table, take and verify a restorable backup, test the upgrade against a staging copy, then apply the numbered files in `backend/migrations/` one at a time in ascending order. Each migration owns a transaction and must be applied only once. If an installation has already applied migrations from a feature branch or backup, inspect its catalog and apply only the migrations that are still pending. The repository has no automatic migration runner or migration ledger; do not run these scripts against an older legacy schema or production database without a reviewed upgrade plan.

Students can log in immediately after completing registration. Email verification and OTP are not required for login or appointment access. Appointment email notifications remain optional and independent of account login; set `NOTIFICATION_EMAIL_ENABLED=true` with the TLS SMTP settings in `backend/.env` (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`) to enable them. The retrying outbox sends notification copies only to active accounts and does not include consultation reasons.

The schema includes versioned clinic and appointment-type consent policy structures, immutable acknowledgment snapshots, structured document requirements, patient document storage, in-app notifications, and an email outbox. The existing booking flow continues to use the legacy global consent policy for compatibility; the versioned policy-management and patient-document structures require their corresponding management/upload endpoints before those workflows are available. PostgreSQL is the application's database connector; SMS and external file-storage connectors are not configured here.

## Tests

Run `npm test` for authentication, appointment, notification, privacy, and schema/upgrade checks. Migration `008_remove_email_verification_otp.sql` removes only the legacy OTP table and verification flag from existing databases; it preserves user accounts and other data. After migrations 001–007 are applied, apply migration 008 once before deploying this code to an existing installation, for example with `psql -h <host> -U <user> -d <database> -v ON_ERROR_STOP=1 -f backend/migrations/008_remove_email_verification_otp.sql`. The repository has no migration runner or ledger, so check the database catalog first and do not reapply this file. Integration tests create and drop disposable test databases; the schema test creates and drops temporary schemas. Point the database test connection in `backend/.env` at a non-production PostgreSQL instance with permission to create and drop databases and schemas. Tests do not modify application records.

## Appointment lifecycle

Pending appointments reserve their selected staff member, date, and time, matching the booking transaction's lock policy. Student reschedule requests leave the current appointment in place; the requested alternative is not reserved until an administrator approves it, and availability is checked again at approval. Only one reschedule request per appointment can be pending.

Appointment types, cancellation/rescheduling deadlines, clinic closures, notifications/reminders, and clinical authorization remain clinic-policy or infrastructure decisions. Clinical permissions are granted explicitly per staff member; an administrator role alone does not grant clinical access.
