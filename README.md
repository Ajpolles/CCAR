# CCAR
A web-based platform where students and staff can book clinic appointments online, while clinic staff manage schedules and maintain basic health records. The system provides a centralized way to organize consultations and reduce walk-in congestion at the campus clinic.
## Database setup

`backend/schema.sql` is the single authoritative schema for a new, empty PostgreSQL database. Configure the connection in `backend/.env`, create an empty database, then apply `backend/schema.sql` before starting the server. The server does not alter the schema at startup.

For an existing installation using the current normalized CCARS `users` table, take and verify a restorable backup, test the upgrade against a staging copy, then apply the numbered files in `backend/migrations/` one at a time in ascending order. Each migration owns a transaction and must be applied only once. If an installation has already applied migrations from a feature branch or backup, inspect its catalog and apply only the migrations that are still pending. The repository has no automatic migration runner or migration ledger; do not run these scripts against an older legacy schema or production database without a reviewed upgrade plan.

The bootstrap schema includes database support for OTP challenges, versioned clinic and appointment-type consent policies, acknowledgment snapshots, structured document requirements, patient document bytes, in-app notifications, and an email outbox. Schema objects alone do not enable those workflows: the matching API/service code and delivery configuration must also be deployed. The current main backend uses PostgreSQL as its only database connector. Its notifications are stored in the database; SMTP, SMS, and external file-storage connectors are not configured here.

## Tests

Run `npm test` for the database schema and upgrade checks. The PostgreSQL test creates uniquely named temporary schemas and drops only those schemas; it does not read or modify application records. The configured database user needs permission to create and drop schemas.

## Appointment lifecycle

Pending appointments reserve their selected staff member, date, and time, matching the booking transaction's lock policy. Student reschedule requests leave the current appointment in place; the requested alternative is not reserved until an administrator approves it, and availability is checked again at approval. Only one reschedule request per appointment can be pending.

Appointment types, cancellation/rescheduling deadlines, clinic closures, notifications/reminders, and clinical authorization remain clinic-policy or infrastructure decisions. Clinical permissions are granted explicitly per staff member; an administrator role alone does not grant clinical access.
