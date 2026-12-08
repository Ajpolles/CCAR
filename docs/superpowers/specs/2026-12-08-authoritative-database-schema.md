# CCAR Authoritative Database Schema

## Goal

Make `backend/schema.sql` the complete PostgreSQL bootstrap schema for CCAR while retaining numbered, additive upgrade migrations for installations that already contain data.

## Approved design

- Keep one active bootstrap schema at `backend/schema.sql`.
- Preserve the current CCAR 26-table application model and its constraints, indexes, and relationships.
- Fold the final effects of the OTP, consent, notification outbox, and patient document upgrade migrations into the bootstrap schema.
- Keep numbered migrations separate and safe for existing installations; never run them against the configured database during this task.
- Keep the legacy global consent settings and acknowledgment columns for compatibility while adding scoped, versioned policies, structured document requirements, immutable snapshots, and policy-change audit records.
- Verify the configured PostgreSQL database using catalog-only, read-only queries. Verify fresh install and upgrades in temporary schemas isolated from application data.
- Preserve archived backup dumps and historical SQL under `backups/`; they are not active schema sources and may contain user data.

## Scope

No backend route behavior is added in this task. The schema must support existing routes and planned OTP, consent, notification email outbox, and patient document flows. README setup instructions must distinguish fresh installs from existing database upgrades and disclose which features still need backend integration.
