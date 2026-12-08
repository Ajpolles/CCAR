# CCAR
A web-based platform where students and staff can book clinic appointments online, while clinic staff manage schedules and maintain basic health records. The system provides a centralized way to organize consultations and reduce walk-in congestion at the campus clinic.

## Database setup

`backend/schema.sql` is the single authoritative schema for a new, empty PostgreSQL database. Configure the connection in `backend/.env`, create an empty database, then apply `backend/schema.sql` before starting the server. The server does not alter the schema at startup.

For an existing installation using the current normalized CCARS `users` table, take and verify a restorable backup, test the upgrade against a staging copy, then apply the numbered files in `backend/migrations/` one at a time in ascending order. Each migration owns a transaction and must be applied only once. If an installation has already applied migrations from a feature branch or backup, inspect its catalog and apply only the migrations that are still pending. The repository has no automatic migration runner or migration ledger; do not run these scripts against an older legacy schema or production database without a reviewed upgrade plan.

Email verification requires SMTP settings in `backend/.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`. SMTP must support TLS; registration and verification fail closed when email delivery is unavailable. Appointment notifications remain in-app by default. Set `NOTIFICATION_EMAIL_ENABLED=true` with those SMTP settings to queue email copies for users with verified email addresses. The retrying outbox sends them without including consultation reasons.

The schema includes versioned clinic and appointment-type consent policy structures, immutable acknowledgment snapshots, structured document requirements, patient document storage, in-app notifications, and an email outbox. The existing booking flow continues to use the legacy global consent policy for compatibility; the versioned policy-management and patient-document structures require their corresponding management/upload endpoints before those workflows are available. PostgreSQL is the application's database connector; SMS and external file-storage connectors are not configured here.

## Account roles

CCARS supports exactly three account roles: `student`, `staff`, and `super_admin`. Students use student-facing appointment and record features. Staff manage clinic appointments and schedules and can access clinical records; clinical reads are audit logged. Super Admin manages accounts and roles, system settings, and administrative activity. Super Admin does not have access to appointments or clinical records. Existing `/admin/*` page and `/api/admin/*` endpoint paths are retained for Staff compatibility.

When upgrading an existing installation, apply `backend/migrations/008_three_role_access.sql` after migrations 001–007, if those earlier migrations are not already recorded as applied. It converts existing `admin` and `doctor` accounts to `staff` in place, preserving account IDs and linked records. Review the schema and database migration status first, take a verified backup, and test on staging before applying it. This migration changes role data and constraints; do not apply it directly to production without the project's approved deployment process. The application does not run it automatically.

## Tests

Run `npm test` for authentication, OTP, appointment, notification, privacy, and schema/upgrade checks. Integration tests create and drop disposable test databases; the schema test creates and drops temporary schemas. Point the database test connection in `backend/.env` at a non-production PostgreSQL instance with permission to create and drop databases and schemas. Tests do not modify application records.

## Appointment lifecycle

Pending appointments reserve their selected staff member, date, and time, matching the booking transaction's lock policy. Student reschedule requests leave the current appointment in place; the requested alternative is not reserved until an administrator approves it, and availability is checked again at approval. Only one reschedule request per appointment can be pending.

Clinic-wide appointment policies and availability can be managed by Staff and Super Admin. All Staff can access clinical records across appointments; record permissions are not configured per staff member. Super Admin can change system settings without accessing appointment or patient details.
