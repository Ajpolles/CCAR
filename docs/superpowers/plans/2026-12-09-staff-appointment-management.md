# Staff Appointment Management Plan

## Existing behavior

Staff already have global access to the appointment list and history, request accept/reject (rejection requires a reason), direct date/time rescheduling, cancellation, check-in and queue actions, consultation notes/follow-up, and completion. These use existing status/history, activity-log, and notification systems. Super Admin is excluded from appointment actions.

## Gaps to address

1. Add Staff appointment creation for an existing student, using existing appointment type/schedule validation and consent acknowledgment records.
2. Extend Staff rescheduling so the API/UI can select a new appointment type and staff schedule while preserving existing validation and recording the change.
3. Require a cancellation reason in the Staff UI and API history event.
4. Add focused API authorization/validation regression tests and UI contract coverage for the full Staff action set; run the project suite, lint, build, and diff checks.

## Verification

- Staff may create/reschedule/cancel appointments across students; invalid schedules, missing consent, missing cancellation reasons, and invalid type/staff choices are rejected server-side.
- Student and Super Admin callers cannot use Staff management routes; student self-service remains ownership limited.
- Each action records the Staff actor in existing history/activity tables and preserves notification behavior.
- Appointment UI exposes the corresponding actions and reports server errors without weakening existing booking rules.

No database schema change is planned unless existing structures prove insufficient. Do not write to the configured application database; use disposable test databases only.
