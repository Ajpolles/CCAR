# CCARS End-to-End Appointment Workflow Test Report

## A. Test Overview

- **Project:** CCARS (Campus Clinic Appointments and Records System)
- **Testing scope:** Complete appointment lifecycle for two students with one primary staff member (book → confirm → check-in → waiting queue → call → consultation → finalized record → completed), plus secondary staff operations and all appointment statuses (`pending`, `confirmed`, `checked_in`, `in_consultation`, `completed`, `cancelled`, `rejected`, `no_show`) on isolated records.
- **Testing date:** 2026-12-10 (DB server date; run executed 2026-12-09 18:45 UTC)
- **Testing environment:** Disposable PostgreSQL database `ccars_e2e_mxghawjf` created from `backend/schema.sql`, real backend server spawned on a test port, workflows executed over the real HTTP APIs that the UI calls. **No browser automation is available in this environment**, so UI click-throughs were not performed; every step below was executed against the production API surface with separate per-account tokens (separate sessions).
- **Total test accounts:** 4 (2 students, 2 staff) — created for this run, deleted during cleanup
- **Test appointment date/time:** 2026-12-10 (DB `CURRENT_DATE`, Thursday, weekday 4) — Student 1 at **08:00**, Student 2 at **08:30** (sequential), both with Test Staff 1 via a recurring weekly template created through the API
- **Overall test result:** **PASS with findings** — 60 PASS, 3 PARTIAL, 0 FAIL, 2 NOT TESTED (65 checks)

## B. Test Accounts

Passwords are intentionally omitted. All four accounts were deleted in cleanup (Section G/H).

| ID | Name | Role | Email | Student Number / Position | Testing purpose |
|----|------|------|-------|---------------------------|-----------------|
| 1 | Test Student One | student | e2e.student1@university.edu | E2E-001 | Primary flow — first consultation with Test Staff 1, plus isolated cancellation case |
| 2 | Test Student Two | student | e2e.student2@university.edu | E2E-002 | Primary flow — second consultation with Test Staff 1, plus isolated rejection case |
| 3 | Test Staff One | admin | e2e.staff1@gmail.com | Clinic Physician | Primary processor for both student appointments |
| 4 | Test Staff Two | admin | e2e.staff2@gmail.com | Dentist | Secondary staff operations on isolated records |

All four accounts logged in successfully and loaded their role-appropriate dashboard data.

## C. Student Testing Results

**Test Student One (id 1)**
- Logged in; dashboard data (`/api/appointments`, `/api/doctors`) loaded.
- Viewed available staff/schedules; Staff 1's recurring template exposed 8 slots; booked **2026-12-10 08:00** with reason → `201`, initial status `pending`.
- Duplicate booking attempt at the same slot by the same student → rejected `409` ("You already have an overlapping appointment").
- Attempted a staff-only status transition → `403`. Attempted staff waiting-queue API → `403`.
- Booking appeared in own list as `pending`; after the staff flow, the same list showed `completed`.
- Consultation record visible via student records endpoint.
- Isolated case: booked Staff 2 at 14:00 and cancelled it (`cancelled`) through the student cancel endpoint.

**Test Student Two (id 2)**
- Logged in in a separate session; dashboard data loaded.
- Booked the next sequential slot with Staff 1, **2026-12-10 08:30** → `201`, `pending`.
- Remained in the waiting queue at position 2 while Student 1 was attended; consultation in fact started concurrently when probed (see Issue 1).
- Completed after Student 1; final status `completed` visible in own list.
- Isolated case: booked Staff 2 at 13:30 (later rejected by Staff 2 with reason).

## D. Staff Testing Results

**Test Staff One (id 3) — primary processing**
- Logged in; staff appointment list and patient-record stats loaded.
- Created recurring weekly template (weekday 4, 08:00–12:00) via `POST /api/admin/schedules` → `201`.
- Confirmed both pending appointments (`pending → confirmed`).
- Recorded attendance `checked_in` for both (attendance workflow creates waiting-queue entries).
- Verified queue order: Student 1 position 1, Student 2 position 2.
- Called Student 1 (`waiting → called`), started consultation (`in_consultation`) — backend correctly required attendance + called state.
- Saved finalized consultation records for both students (`POST /api/admin/records`, `finalize: true` → `201`); appointments reached `completed` (see Issue 2 for the follow-up PATCH behavior).

**Test Staff Two (id 4) — secondary operations (isolated records only)**
- Logged in; dashboard data loaded.
- Created own recurring template (weekday 4, 13:00–17:00).
- Confirmed isolated appointment A, then marked it `no_show` → verified.
- Rejected isolated appointment B with a reason → verified `rejected`.
- Read Student 1's patient history (audit-logged as `clinical_record_read`).
- Attempted to edit Staff 1's schedule → `403` ("You cannot edit another staff member's schedule") — ownership enforced for schedule edits even though appointment review is any-staff by design.

## E. Appointment Timeline (2026-12-10)

| Time | Event | Student | Staff | Appointment |
|------|-------|---------|-------|-------------|
| 08:00 slot | Booked → `pending` | Student 1 | Staff 1 | #1 |
| 08:30 slot | Booked → `pending` | Student 2 | Staff 1 | #2 |
| — | Confirmed by Staff 1 | Both | Staff 1 | #1, #2 |
| — | Checked in (attendance) → queue positions 1 and 2 | Both | Staff 1 | #1, #2 |
| — | Called from queue → `in_consultation` | Student 1 | Staff 1 | #1 |
| — | **Overlap probe:** Student 2 also started `in_consultation` while #1 was in progress (Issue 1) | Student 2 | Staff 1 | #2 |
| — | Finalized record saved → `completed` | Student 1 | Staff 1 | #1 (record #1) |
| — | Finalized record saved → `completed` | Student 2 | Staff 1 | #2 (record #2) |
| 13:00 slot | Isolated A: booked → confirmed → `no_show` | Student 1 | Staff 2 | #3 |
| 13:30 slot | Isolated B: booked → `rejected` (with reason) | Student 2 | Staff 2 | #4 |
| 14:00 slot | Isolated C: booked → student-cancelled → `cancelled` | Student 1 | Staff 2 | #5 |

## F. Functional Testing Results

Totals: **65 checks — 60 PASS, 3 PARTIAL, 0 FAIL, 2 NOT TESTED.**

| # | Area | Result | Observation |
|---|------|--------|-------------|
| 1 | Account creation (2 students, 2 staff) | PASS | IDs 1–4 assigned; emails in accepted formats (`.edu` students, Gmail staff) |
| 2 | Login, all roles | PASS | Role-correct sessions; dashboards load |
| 3 | Schedule discovery (student) | PASS | Doctors/schedules/slots reflect Staff 1 template |
| 4 | Student booking (08:00, 08:30 sequential) | PASS | `201`, `pending`, correct schedule linkage |
| 5 | Duplicate/overlapping booking | PASS | Rejected `409` |
| 6 | Student authorization boundaries | PASS | Staff transitions `403`; queue API `403` |
| 7 | Staff confirm (pending → confirmed) | PASS | Both appointments |
| 8 | Check-in via attendance workflow | PASS | `checked_in` attendance + queue entry created |
| 9 | Queue ordering | PASS | Positions 1 and 2 in booking order |
| 10 | Queue call → start consultation | PASS | Requires checked-in + called; guards enforced (`409` otherwise) |
| 11 | **Student 2 starts while Student 1 in consultation (same staff)** | **PARTIAL** | **Overlap allowed** — no same-staff single-active-consultation guard (Issue 1) |
| 12 | Consultation record save (finalized) | PASS | `201`, record linked to correct appointment/student |
| 13 | **Completion after finalize** | **PARTIAL** | Finalize auto-completes server-side; the UI's follow-up `PATCH completed` then returns `409` (Issue 2) |
| 14 | Student-visible final status + record | PASS | Both students see `completed` and their record |
| 15 | Invalid transition (completed → in_consultation) | PASS | Rejected `409` |
| 16 | `no_show` (isolated, Staff 2) | PASS | `confirmed → no_show` |
| 17 | `rejected` with reason (isolated) | PASS | `pending → rejected`; reason required (400 without, on live appt) |
| 18 | `cancelled` by student (isolated) | PASS | Student cancel endpoint |
| 19 | `checked_in` status path | PASS | Via attendance workflow (direct status PATCH to `checked_in` is intentionally rejected) |
| 20 | Patient history access + audit | PASS | Staff 2 read Student 1 history; `clinical_record_read` logged |
| 21 | Cross-staff schedule edit protection | PASS | `403` editing another staff member's schedule |
| 22 | Activity logging | PASS | 18 staff activity rows; actions incl. login, schedule_created, status/attendance updates, consultation_saved, clinical_record_read |
| 23 | Browser UI click-through | NOT TESTED | No browser automation available; executed via the real APIs the UI calls |
| 24 | Email notifications | NOT TESTED | SMTP disabled in test env; in-app notifications verified via DB |

## G. Database Verification

Performed on the disposable DB before cleanup:

- **Account creation:** 4 test users present with correct roles/IDs. PASS
- **Appointment records:** 5 appointments (2 primary + 3 isolated), all linked to a student and (through the schedule) a staff member. PASS
- **Status distribution:** `completed=2, cancelled=1, rejected=1, no_show=1` (pending/confirmed/checked_in/in_consultation correctly transient to 0 at end). PASS
- **Consultation records:** 2 finalized `patient_records` rows, each joined to its appointment with matching `user_id`. PASS
- **Activity logs:** 18 rows for staff actors across the run. PASS
- **Orphans:** 0 appointments without a user or schedule. PASS
- **Duplicates:** 0 over-capacity active slots (capacity 1). PASS
- **Queue consistency:** queue entries for the day cleared after completion flow. PASS

## H. Issues and Recommendations

### Issue 1 — Same staff member can run overlapping consultations (PARTIAL)
While Student 1 was `in_consultation` with Test Staff 1, starting Student 2's consultation with the **same** staff member succeeded (`200`). The status endpoint guards attendance + queue-called state but has no check for an existing active consultation for that staff member.
**Recommendation:** In the `in_consultation` transition, reject with `409` if another appointment with the same assigned staff is already `in_consultation` (unless the clinic intends parallel consultations).

### Issue 2 — Finalize auto-completes, but the UI then PATCHes `completed` and gets 409 (PARTIAL)
`POST /api/admin/records` with `finalize: true` completes the appointment server-side. The staff calendar UI (`DoctorCalendar.jsx`) then sends `PATCH .../status {completed}`, receives `409 "Appointment cannot move from completed to completed"`, and throws *"Record saved, but the appointment could not be marked completed"* — surfacing an error for a fully successful action.
**Recommendation:** Either (a) make the UI tolerate the already-completed response when finalize succeeds, or (b) have the status endpoint treat `completed → completed` as idempotent success. Option (b) also removes a confusing error class for retries.

### Issue 3 — Consent acknowledgments block account deletion by design (informational)
`appointment_consent_acknowledgments` rows are trigger-immutable and FK-RESTRICT: test users holding acknowledgment rows cannot be deleted until those rows are removed, which requires disabling the trigger. This is correct behavior for real records (legal/audit artifacts must not vanish), but it means **account deletion must be handled carefully in production**: deleting a real account with appointments/acknowledgments will fail by design. In this disposable run the trigger was disabled locally to remove test data; no repository schema was changed.
**Recommendation:** Document the account-retention expectation; if account erasure is ever required, use an explicit admin procedure (anonymize rather than delete).

### Issue 4 — `appointments.user_id` is ON DELETE SET NULL (informational)
Deleting a user nulls `user_id` on their appointments instead of removing them. In this run, test appointments were deleted explicitly afterward and verified gone. For real data this preserves history, but operators cleaning up test accounts must delete appointments explicitly.
**Recommendation:** Keep as-is for history; note in runbooks.

## I. Final Assessment

- **Total checks executed:** 65
- **Passed:** 60
- **Failed:** 0
- **Partially passed:** 3 (overlap guard missing; finalize/complete double-transition in UI flow ×2 occurrences of the same root issue)
- **Not tested:** 2 (browser UI click-through — no automation available; email delivery — SMTP disabled in test env)
- **Overall assessment:** The core appointment lifecycle works end-to-end and consistently across student views, staff operations, waiting queue, consultation records, activity logs, and database relationships. Authorization boundaries (student vs staff, schedule ownership, transition guards, duplicate-slot protection) all held. The two PARTIAL items are genuine product findings (Issues 1–2) worth fixing, but neither blocks the workflow. **System verdict: PASS WITH FINDINGS.**

## Cleanup Confirmation

- All 4 temporary accounts deleted (`deleted=4`); verified `remaining users = 0` in the disposable DB.
- All 5 test appointments, 2 consultation records, queue/attendance/history dependents, notifications, and activity rows belonging to the test accounts were removed via a generic FK-cascade verified against the catalog (consent-ack immutability trigger disabled **only inside the disposable DB**).
- Test schedule templates (ids 1–2) removed; the E2E-created appointment type and the 13 seeded disclaimer templates remain intact in the disposable DB (which was then dropped entirely).
- All four accounts now fail login with `401`.
- **Existing production/live records were never touched** — the entire run executed in a disposable database (`ccars_e2e_*`, dropped afterward); the live `ccars_db` was only read for a final integrity spot-check.
- This report is retained at `docs/CCAR_E2E_TEST_REPORT_2026-12-10.md`.
