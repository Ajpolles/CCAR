# Three-Role Access Control Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:executing-plans` to implement this plan task by task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Restrict account roles to `student`, `staff`, and `super_admin`, migrate existing clinic admins/doctors to Staff without changing IDs or linked records, and enforce the approved access boundaries.

**Architecture:** Keep the existing authentication implementation and `/admin` URL/API path names as compatibility paths, but recognize only `staff` as the clinic role. A numbered migration converts existing Admin/Doctor accounts and updates constraints; runtime authorization and role queries use `staff`. All Staff can access and audit clinical records across appointments; Super Admin manages accounts, roles, clinic configuration, and administrative activity but cannot access clinical records.

**Tech Stack:** PostgreSQL SQL migrations, Express/Node.js, React, `node:test`, existing `pg` schema-test fixtures, ESLint, Vite.

**Spec:** User-provided attachment `# CCAR – Simplify Account Roles and Implement Three-Role Access Control Restructuring` and the approved design in this conversation.

## Global Constraints

- Account roles are exactly `student`, `staff`, and `super_admin`.
- Preserve user IDs, account fields, appointments, patient records, foreign keys, and historical audit rows.
- Never run migrations against the configured/live database during implementation or tests.
- Students can access only their own records; Super Admin cannot access clinical records.
- All Staff can access clinical records across appointments, independent of appointment assignment; keep clinical-read auditing.
- Keep existing `/admin` frontend and `/api/admin` paths as compatibility paths; they authenticate Staff only.
- Keep authentication and OTP behavior unchanged.

## Review Focus

- Legacy `admin` and any `doctor` account becomes `staff` with the same ID and relationships; test in migration task.
- Historical `activity_logs.actor_role='admin'` remains valid while new Staff actions record `staff`; test in migration task.
- Direct API requests cannot use an old `admin` role or Super Admin role to reach Staff clinical routes; test in authorization task.
- Student records remain owner-scoped and clinical reads remain audited; test in privacy task.
- Role changes cannot demote the last active Super Admin or assign an unsupported role; test in account-management task.

---

### Task 1: Add the safe three-role database migration

**Files:**
- Modify: `backend/schema.sql`
- Create: `backend/migrations/008_three_role_access.sql`
- Modify: `tests/database_schema.test.js`

**Interfaces:**
- Fresh schema accepts only `student`, `staff`, and `super_admin` for `users.role`.
- Activity history accepts `staff` and retains legacy `admin` actor values.
- Migration maps existing `admin` and `doctor` account roles to `staff` without rewriting IDs or dependent rows.

- [x] Add a migration test with legacy `admin`/`doctor` users and dependent appointment, patient-record, clinical-permission, and activity-log rows; assert IDs and relationships remain unchanged and historical actor values remain readable.
- [x] Run the focused migration test and confirm it fails before migration implementation.
- [x] Update the fresh schema role constraint and activity actor-role constraint without dropping clinical permission/history tables.
- [x] Add migration 008 to safely convert legacy account roles and replace the account role constraint; preserve the historical activity actor role `admin`.
- [x] Re-run the focused migration and schema tests; assert inserting an account with role `admin` is rejected after migration.

### Task 2: Move server authorization and data queries to Staff

**Files:**
- Modify: `backend/server.js`
- Modify: `backend/clinicalPrivacy.js`
- Modify: `tests/auth_middleware.test.js`
- Modify: `tests/privacy.test.js`

**Interfaces:**
- Staff-only endpoints use `authorizeRole(['staff'])`; student and Super Admin routes remain separated.
- Existing `/api/admin/*` paths remain, except specific clinic-configuration routes may also allow Super Admin.
- Appointment, schedule, follow-up, and account queries identify clinic personnel with role `staff`.
- Staff clinical reads remain audited; Super Admin clinical routes return unauthorized.

- [x] Add tests proving a `staff` account passes a Staff route guard and both `admin` and `super_admin` fail it.
- [x] Add/adjust privacy tests proving Staff can read student details without assignment or per-user permission grants and that access creates an audit record without copying clinical content into the audit entry.
- [x] Run focused auth and privacy tests and confirm they fail for missing Staff support.
- [x] Update Staff route guards and every account-role SQL filter, notification recipient query, schedule filter, and role-based dashboard count in `backend/server.js`.
- [x] Keep student ownership predicates and make clinical endpoints Staff-only; do not grant Super Admin clinical access.
- [x] Add Super Admin authorization only to existing system-configuration endpoints (clinic policy, appointment types, consent, and availability exceptions); ensure their responses do not expose affected students’ appointment details.
- [x] Run focused auth, privacy, and server tests; verify student ownership checks and clinical audit logging remain.

### Task 3: Add safe Super Admin role and account management

**Files:**
- Modify: `backend/server.js`
- Modify: `src/pages/superadmin/SuperAdminDashboard.jsx`
- Create or modify: focused account-role tests under `tests/`

**Interfaces:**
- Account lists and profile operations support `student`, `staff`, and `super_admin`.
- Canonical staff account paths use `/api/super-admin/staff`; existing `/api/super-admin/admins` paths remain compatible but create/manage role `staff` only.
- `PATCH /api/super-admin/users/:id/role` accepts only `student`, `staff`, or `super_admin`, validates student requirements, prevents removal of the last active Super Admin, and logs role changes.

- [x] Add tests for supported/unsupported role changes, last-active-Super-Admin protection, and preservation of account IDs.
- [x] Add and run focused role validation and route tests; all pass.
- [x] Add the validated transactional role-change endpoint and audit event; keep credential and email-verification behavior intact.
- [x] Update account list/create/edit/status flows to show Students, Staff, and Super Admins and expose the role-change action.
- [x] Verify direct account management requests remain Super Admin-only and cannot create an `admin` role.

### Task 4: Update login routing and expose system settings to Super Admin

**Files:**
- Modify: `src/context/AuthContext.jsx`
- Modify: `src/App.jsx`
- Modify: `src/layouts/AdminLayout.jsx`
- Modify: `src/pages/admin/adminDashboard.jsx`
- Modify: `src/pages/superadmin/SuperAdminDashboard.jsx`
- Reuse: `src/pages/admin/ManageClinicAvailability.jsx` and appointment-type management page

**Interfaces:**
- Login accepts `student`, `staff`, and `super_admin`; Staff lands on the existing clinic dashboard.
- Existing `/admin/*` routes remain available to Staff; Students and Super Admin are denied them.
- Super Admin receives a system-settings route that reuses existing clinic settings and appointment-type components; it does not expose appointments or clinical records.

- [x] Add frontend role tests or route-level checks for login acceptance and direct URL denial by role.
- [x] Run focused frontend tests and confirm old `admin` client roles are rejected.
- [x] Update AuthContext and role-protected routes to recognize `staff` only for clinic workflows while preserving current route URLs.
- [x] Replace visible Admin account labels with Staff where they refer to account roles; keep historical route/component names where needed for compatibility.
- [x] Add Super Admin navigation to the reused system-settings screens and keep clinical/appointment pages inaccessible.
- [x] Run frontend tests, lint, and build.

### Task 5: Document deployment and verify the complete role matrix

**Files:**
- Modify: `README.md`
- Verify: `backend/migrations/008_three_role_access.sql`, all role-related tests, and full application diff

- [x] Document migration 008, backup/staging guidance, and the three account roles; do not describe database auto-migration.
- [x] Run `npm.cmd test`, `npm.cmd run lint`, `npm.cmd run build`, and `git diff --check`.
- [x] Review all `role='admin'`, `role === 'admin'`, and role-constraint references; distinguish preserved historical actor values and compatibility route names from active account authorization.
- [x] Confirm no migration was applied to the configured database and no unrelated or generated files are staged.
