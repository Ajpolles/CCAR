# CCAR Connector & Database Compatibility Audit — 2026-12-09

Read-only audit completed before any code changes. No secrets are reproduced in this report
(env var *names* and lengths only). Baseline before repairs: `npm test` 23/23 pass,
`npm run lint` pass, `npm run build` pass.

## Connectors and integrations discovered

| Connector | Where | Status |
|---|---|---|
| Frontend → backend HTTP API | `src/services/api.js` (`VITE_API_URL`, default `http://localhost:5000`), 110 backend routes in `backend/server.js` + `backend/authRoutes.js` | Method/path matrix checked programmatically for every frontend `apiFetch` call (see F2) |
| PostgreSQL (`pg` Pool) | `backend/server.js` (`DB_USER/HOST/NAME/PASSWORD/PORT`), live server **PostgreSQL 18.6** on localhost | Schema matches `schema.sql` except F1/F7 below |
| Auth JWT (HS256, 8h) + bcrypt | `backend/auth.js`, `backend/authRoutes.js`; `JWT_SECRET` configured (length 128) | OK (secret never printed) |
| Email/SMTP (nodemailer, optional) | `backend/notificationMailer.js`, outbox worker in `server.js`; env `NOTIFICATION_EMAIL_ENABLED`, `SMTP_*`, `EMAIL_FROM` | Not configured in live `backend/.env` (only `DB_*` + `JWT_SECRET` present) → in-app notifications work, email copies intentionally off. No timeouts on transport (F5) |
| File upload/download | Raw-body `POST /api/admin/patient-records/:studentId/documents` (≤5 MB, magic-byte validated in `patientDocuments.js`), BYTEA storage in PostgreSQL; frontend sends raw file + `X-Document-Name` header | Compatible. Not affected by `express.json()` limit (non-JSON content type) |
| In-app notifications + email outbox | `backend/notifications.js`, dedupe keys, retry/backoff | Compatible |
| Vite dev server | `vite.config.js` (no proxy); backend CORS hardcoded to `http://localhost:5173` | Works only for the default local topology (F4) |
| SMS / external storage / third-party APIs | None found | — |

## Confirmed errors (must fix)

### F1 — CRITICAL: legacy `staff` role in the configured database locks out staff and breaks admin creation
- Live `users.users_role_check` allows `('student','staff','super_admin')` — **`admin` is rejected**.
- Live data: 2 users with `role='staff'` (both own staff schedules and clinical-permission rows);
  current code authorizes by internal role `admin` everywhere (`authorizeRole`, `role='admin'` SQL in
  booking/schedules/clinical-permissions/notifications, frontend role checks
  `['student','admin','super_admin']`). Those accounts cannot log in or reach any staff workflow.
- Super Admin "create staff (admin)" inserts `role='admin'` (`server.js` POST `/api/super-admin/admins`)
  → violates the live CHECK constraint → 500 on the configured DB.
- Audit tables contain historical `actor_role='staff'` rows (activity_logs 97, status_history 16,
  attendance_history 16, waiting_queue_history 16) under superset constraints that also allow `admin`.
- Canonical `backend/schema.sql` requires `role IN ('student','admin','super_admin')` (internal `admin`
  = UI "Staff"; exactly three roles preserved).
- **Fix:** migration `009_normalize_staff_role.sql` — relabel `staff`→`admin` in `users` and the four
  audit-history tables (data-preserving), replace role CHECK constraints with the canonical `schema.sql`
  definitions. Test on a disposable simulated-legacy DB, snapshot affected rows first, then apply to the
  configured DB.

### F2 — MAJOR: Appointment Reports page always fails for Staff
- `src/pages/admin/AppointmentReports.jsx` (admin/staff route) calls `GET /api/appointment-types`,
  which is `authorizeRole(['student'])` → 403 for every staff/super-admin token; the page shows an error.
- **Fix:** call `GET /api/admin/appointment-types` (admin+super_admin; same row shape, includes inactive
  which is correct for a filter list). Add a static compatibility regression test.

### F3 — MAJOR: no password change or recovery exists
- No `change-password`, `forgot-password`, or `reset-password` endpoint or UI anywhere (only an orphan
  `.forgot-link` CSS class). Profile and Super Admin account updates cannot set passwords, so a forgotten
  password permanently locks the account out short of direct DB edits.
- **Fix:** add authenticated `POST /api/auth/change-password`; `POST /api/auth/forgot-password` +
  `POST /api/auth/reset-password` with single-use, hashed, 30-minute tokens (migration
  `010_password_reset_tokens.sql`, table also added to `schema.sql` for fresh installs); generic
  anti-enumeration responses; delivery via the existing optional SMTP mailer (no-op, still generic, when
  email is disabled). UI: forgot/reset flow on the login page and a change-password form in profile.

### F4 — MAJOR (config): undocumented environment, no `.env.example`, hardcoded CORS/API origin
- No `backend/.env.example` or root `.env.example` exists; `.gitignore` pattern `.env.*` silently ignores
  them, which likely caused the drift above. `VITE_API_URL` and all SMTP variables are only discoverable
  by reading source. CORS origin is hardcoded to `http://localhost:5173`; missing DB env vars fail with
  obscure `pg` errors.
- **Fix:** add both `.env.example` files (placeholders only) + `.gitignore` exceptions; read
  `CORS_ORIGIN` (comma-separated, default `http://localhost:5173`); fail fast at startup listing missing
  required variable *names*.

### F5 — MODERATE: connection robustness
- `pg` Pool has no `error` handler (idle-client errors can crash the process), no
  `connectionTimeoutMillis`/`idleTimeoutMillis` bounds. Nodemailer transport has no
  connection/socket timeouts; one hung SMTP server can stall the outbox worker loop.
- `express.json()` uses the default 100 KB limit and there is no JSON error handler, so malformed JSON
  returns Express's HTML error page, which breaks frontend `response.json()` handling.
- **Fix:** pool error handler + timeouts; SMTP timeouts; `express.json({ limit: '1mb' })` plus a JSON
  error handler returning `{ error }` with 400.

## Confirmed OK (verified, no change)

- All other frontend→backend calls match an existing route with the correct method (programmatic
  path/method matrix over all `apiFetch` sites; dynamic Super Admin tabs `students|admins|super-admins|users`
  all exist). The three apparent mismatches were audit-script artifacts (method of the following call in
  `Promise.all`/sequential code).
- Registration/login contracts (both login UIs), `/api/auth/me` restore, booking payloads + consent
  acknowledgment shape, available-slots params, notification mark-read/read-all (distinct path segments,
  no Express route shadowing), raw document upload headers, Super Admin account creation payloads.
- Role model in code is exactly three roles: `student`, `admin` (Staff UI), `super_admin`. Staff
  appointment management and clinical-permission gating are consistent across frontend and backend;
  Super Admin is intentionally separate (own dashboard + clinic-availability route).
- No MySQL/MariaDB syntax anywhere (no backticks, `AUTO_INCREMENT`, `ON DUPLICATE KEY`); SQL is
  PostgreSQL throughout (`$n` params, `RETURNING`, `ON CONFLICT`, advisory locks, partial indexes).
- `backend/schema.sql` vs live DB: all tables and all columns present, all named indexes present,
  `notifications.message` is `varchar(6000)` (post-migration-004 state), consent/metadata structures,
  triggers and function present. Migrations 001–008 are internally consistent and transactional.
- Secrets hygiene: `backend/.env` is untracked and gitignored; no credentials in tracked files.

## Warnings / manual items (not auto-fixed)

- **W1 (manual, needs approval):** migration `008_remove_email_verification_otp.sql` has **not** been
  applied to the configured DB — `account_verification_otps` (0 rows) and `users.email_verified_at`
  still exist. Current code does not need them. Per database-safety rules this drop was **not** applied;
  apply manually after backup (see README). Fresh installs from `schema.sql` already exclude them.
- **W2:** `CCAR-main/` is a stale full duplicate of the app (59 tracked files; nothing imports or runs
  it — build/test/lint all target the repo root). Recommend deleting it in a separate, reviewed commit;
  left untouched here as possible user reference material.
- **W3:** legacy duplicate endpoint `GET /api/records` (student) is unused by the frontend
  (`/api/student/records` is used). Harmless and authenticated; left in place.
- **W4:** JWTs live in `localStorage` (existing design, XSS-exposure trade-off); password reset does not
  revoke already-issued JWTs (they expire within 8h). Noted, not redesigned.
- **W5:** `GET /api/health` is unauthenticated and returns the database name. Minor info leak; kept for
  ops compatibility.
- **W6:** SMTP is not configured in the live environment, so F3's email-delivered reset links will only
  actually deliver once `NOTIFICATION_EMAIL_ENABLED=true` + `SMTP_*` are set (see `backend/.env.example`).
  The authenticated change-password path works regardless.

## PostgreSQL compatibility verdict
Application SQL is fully PostgreSQL-compatible (target: PostgreSQL 14+ features used — identity columns,
partial unique indexes, `ON CONFLICT`, advisory xact locks, `jsonb`; live server is 18.6). The only
incompatibilities are *data/constraint drift in the configured database* (F1, W1), not syntax.

---

# Post-repair results (Phase 2/3, same date)

All confirmed errors F1–F5 were fixed and re-verified:

- **F1:** Created `backend/migrations/009_normalize_staff_role.sql` (canonical constraint added
  `NOT VALID`, `staff`→`admin` relabel in `users` + 4 audit tables, then `VALIDATE`; audit constraints
  replaced with canonical definitions). Tested on a disposable simulated-legacy DB (legacy constraint
  reproduced: admin insert rejected before, accepted after; `'staff'` rejected after; re-run safe).
  A pre-change snapshot of affected rows was saved to the gitignored
  `backups/role-normalize-snapshot-2026-12-09.json`, then 009 was applied to the configured database:
  roles are now exactly `student`×2, `admin`×2, `super_admin`×1 (all accounts preserved; the two former
  `staff` users are now `admin` and can sign in). Re-audit of the live DB shows every role CHECK matching
  `schema.sql`, no missing tables/columns/indexes.
- **F2:** `AppointmentReports.jsx` now calls `GET /api/admin/appointment-types`; covered by
  `tests/api_compatibility.test.js`.
- **F3:** Added `POST /api/auth/change-password` (authenticated), `POST /api/auth/forgot-password`
  (generic response, hashed single-use 30-min tokens, delivered via the optional SMTP mailer when
  enabled) and `POST /api/auth/reset-password`; table in `schema.sql` + migration
  `010_password_reset_tokens.sql` (applied to the configured DB, creates only the new table).
  UI: forgot-password form on the login page, new `/reset-password` page, change-password forms in the
  student profile and staff profile modal. Covered by `tests/password_reset.test.js` (disposable DB,
  fake mailer): wrong-current 401, unauthenticated 401, generic anti-enumeration responses, hash-only
  storage, single-use, superseded-token invalidation, login with new password.
- **F4:** Added `backend/.env.example` and root `.env.example` (placeholders only) with `.gitignore`
  exceptions verified via `git status`; `CORS_ORIGIN` and `APP_BASE_URL` env support; startup now fails
  fast listing missing required variable names and enforces a minimum JWT secret length.
- **F5:** Pool `error` handler, `connectionTimeoutMillis`/`idleTimeoutMillis`/`query_timeout`; SMTP
  connection/greeting/socket timeouts; `express.json({ limit: '1mb' })` + JSON parse/too-large error
  handler returning `{ error }` (verified live: malformed JSON → `400 {"error":"Request body is not valid JSON"}`).

Verification after repairs: `npm test` **29/29 pass** (23 existing + 3 password-reset +
3 compatibility; the schema test's table/column counts were updated 34→35 / 323→329 for the new
`password_reset_tokens` table), `npm run lint` pass, `npm run build` pass. Live-server smoke test on an
alternate port: `/api/health` OK against PostgreSQL 18.6, malformed-JSON 400, forgot-password generic
200, unauthenticated change-password 401, admin appointment-types 401 (route present).

Files changed: `backend/server.js`, `backend/authRoutes.js`, `backend/notificationMailer.js`,
`backend/schema.sql`, `backend/migrations/009_normalize_staff_role.sql` (new),
`backend/migrations/010_password_reset_tokens.sql` (new), `backend/.env.example` (new),
`.env.example` (new), `.gitignore`, `src/pages/admin/AppointmentReports.jsx`,
`src/pages/auth/login.jsx`, `src/pages/auth/resetPassword.jsx` (new), `src/App.jsx`,
`src/pages/student/Profile.jsx`, `src/layouts/AdminLayout.jsx`,
`tests/password_reset.test.js` (new), `tests/api_compatibility.test.js` (new),
`tests/database_schema.test.js` (count expectations), `README.md`, this report.

Migrations applied to the configured database: **009 and 010** (both data-preserving; 010 only creates
the new token table). **008 was not applied** (see W1 — manual step requiring backup/approval).
Remaining warnings W1–W6 stand as documented above; W6 still applies until SMTP is configured.
