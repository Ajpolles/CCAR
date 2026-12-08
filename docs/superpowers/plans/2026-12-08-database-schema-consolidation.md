# CCAR Database Schema Consolidation Plan

> **For agentic workers:** Use the plan task-by-task. Steps use checkbox syntax.

**Goal:** Consolidate CCAR's current and planned persistence structures into one fresh-install schema, with safe numbered upgrade migrations for existing installations.

**Architecture:** Keep the existing PostgreSQL model and compatibility tables. Add the final OTP, consent, outbox, and patient document structures to the canonical schema; migrations apply the same additive changes to existing installations. Database tests use unique temporary schemas and never drop or modify application records.

**Tech Stack:** PostgreSQL, SQL migrations, Node.js `pg`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-authoritative-database-schema.md`

## Global Constraints

- Do not drop or overwrite production data.
- `backend/schema.sql` is for fresh installations; existing installs use numbered migrations.
- Keep legacy columns and records compatible with current backend code.
- Do not claim OTP, consent, or document workflows are implemented by schema alone.
- Never read or expose row-level clinical data during schema comparison.

## Review Focus

- Fresh schema and migration final states must have matching table/column shapes.
- Existing global consent policies and acknowledgment snapshots must survive migration.
- Legacy document JSON must remain recoverable after normalization.
- Existing accounts must retain access when OTP verification columns are introduced.
- Tests and scripts must create/drop only their own temporary schema.

---

### Task 1: Inventory SQL and callers

**Files:** read all repository `.sql` files and backend consumers; no source edits.

- [x] Classify canonical schema, active migrations, obsolete branch snapshots, and database dumps.
- [x] Record active backend SQL dependencies and feature-branch migration requirements.
- [x] Compare configured database catalogs read-only.

### Task 2: Tests for fresh schema and additive upgrades

**Files:** create `tests/database_schema.test.js`; modify `package.json` test script.

- [x] Add tests proving the fresh schema contains required tables, columns, constraints, and indexes.
- [x] Add an existing-install fixture in a unique temporary schema; seed existing user, consent, acknowledgment, and document-list data.
- [x] Run tests to confirm expected failures before implementing new schema and migration files.

### Task 3: Numbered upgrades and authoritative schema

**Files:** modify `backend/schema.sql`; create `backend/migrations/001` through `007` from reviewed migration history.

- [x] Retain OTP, legacy global consent, notification-size/outbox, and patient-document migrations.
- [x] Add scoped clinic/appointment-type consent versions, structured document requirements, acknowledgment snapshots, and policy audit structures.
- [x] Migrate legacy consent and document JSON into versioned rows without deleting source snapshots.
- [x] Add the full final schema shape to `backend/schema.sql`, including the unchanged existing CCAR tables and indexes.
- [x] Run fresh-install and upgrade tests; compare final shapes.

### Task 4: Documentation and final verification

**Files:** update `README.md`.

- [x] Document fresh-install schema application and ordered upgrade migration instructions.
- [x] Document database test isolation and backend integrations that remain unimplemented.
- [x] Run `npm test`, lint, production build, and `git diff --check`.
- [x] Recheck the configured database read-only and review all changed files.
