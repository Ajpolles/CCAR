# Clinical Permission Bulk Selection Implementation Plan

**Goal:** Let Super Admins select multiple clinic staff accounts, select all, and update their clinical permissions together.

**Architecture:** Add an atomic bulk permission service used by a protected API route, then add selection and bulk editing controls to the existing page. Retain the current per-account controls and audit history.

**Tech Stack:** Express, PostgreSQL, React, existing CCAR CSS.

**Spec:** `docs/superpowers/specs/2026-12-08-clinical-permission-bulk-selection.md`

## Steps

- [x] Add failing tests for bulk request validation, successful updates, per-account audit history, and rollback when a selected account is unavailable.
- [x] Implement the transactional bulk permission service and super-admin-only API route.
- [x] Add multi-account selection, Select all/Clear selection, mixed-state notice, and bulk permission controls.
- [x] Run focused tests, full tests, lint, build, and `git diff --check`.
