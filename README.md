# CCAR
A web-based platform where students and staff can book clinic appointments online, while clinic staff manage schedules and maintain basic health records. The system provides a centralized way to organize consultations and reduce walk-in congestion at the campus clinic.
## Database setup

`backend/schema.sql` is the complete schema for a new, empty PostgreSQL database. Configure the backend connection in `backend/.env`, then apply the schema to that empty database before starting the server. The server does not change the database schema at startup. This repository has no automatic migration runner or upgrade scripts; do not point a current deployment at an older database schema without first planning and verifying its upgrade and backup.

For an existing database, apply the reviewed SQL files in `backend/migrations/` after taking a backup. The application does not apply migrations automatically. Email verification requires SMTP settings in `backend/.env`: `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASSWORD`, and `EMAIL_FROM`. SMTP must support TLS; registration and verification fail closed when email delivery is unavailable. Appointment notifications remain in-app by default. Set `NOTIFICATION_EMAIL_ENABLED=true` with those SMTP settings to queue email copies for users with verified email addresses. A retrying outbox sends them without including consultation reasons.

## Tests

Run `npm test` for authentication and OTP verification checks. The database tests create uniquely named disposable PostgreSQL databases and drop them afterward; they do not insert data into the configured application database. The configured database user must have permission to create and drop databases for these tests.

## Appointment lifecycle

Pending appointments reserve their selected staff member, date, and time, matching the booking transaction's lock policy. Student reschedule requests leave the current appointment in place; the requested alternative is not reserved until an administrator approves it, and availability is checked again at approval. Only one reschedule request per appointment can be pending.

Appointment types, cancellation/rescheduling deadlines, clinic closures, notifications/reminders, and clinical authorization remain clinic-policy or infrastructure decisions. Clinical permissions are granted explicitly per staff member; an administrator role alone does not grant clinical access.
