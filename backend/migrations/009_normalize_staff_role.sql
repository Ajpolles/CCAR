-- Normalize the legacy 'staff' role value to the canonical internal role
-- 'admin' (displayed as "Staff" in the UI). Older installations created
-- before the role rename have users.role='staff' and a users_role_check
-- constraint that rejects 'admin', which locks those accounts out of the
-- current application and breaks staff-account creation.
-- This migration only relabels existing values; it deletes nothing and
-- preserves every account, schedule, permission, and audit row.
-- Safe to run on a database already created from current schema.sql
-- (no 'staff' rows exist there and the constraints are replaced with the
-- same canonical definitions).
BEGIN;

-- Replace the users role constraint first: the legacy constraint rejects
-- 'admin', so relabeling users must happen after the canonical constraint
-- is in place. NOT VALID lets pre-existing 'staff' rows pass until they
-- are relabeled below; VALIDATE then enforces it for all rows.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check
    CHECK (role IN ('student', 'admin', 'super_admin')) NOT VALID;

UPDATE users SET role = 'admin' WHERE role = 'staff';
ALTER TABLE users VALIDATE CONSTRAINT users_role_check;

UPDATE activity_logs SET actor_role = 'admin' WHERE actor_role = 'staff';
UPDATE appointment_status_history SET actor_role = 'admin' WHERE actor_role = 'staff';
UPDATE appointment_attendance_history SET actor_role = 'admin' WHERE actor_role = 'staff';
UPDATE clinic_waiting_queue_history SET actor_role = 'admin' WHERE actor_role = 'staff';

ALTER TABLE activity_logs DROP CONSTRAINT IF EXISTS activity_logs_actor_role_check;
ALTER TABLE activity_logs ADD CONSTRAINT activity_logs_actor_role_check CHECK (
    actor_role IN ('user', 'student', 'admin', 'super_admin', 'system')
);

ALTER TABLE appointment_status_history DROP CONSTRAINT IF EXISTS appointment_status_history_actor_role_check;
ALTER TABLE appointment_status_history ADD CONSTRAINT appointment_status_history_actor_role_check CHECK (
    actor_role IN ('student', 'admin', 'super_admin', 'system')
);

ALTER TABLE appointment_attendance_history DROP CONSTRAINT IF EXISTS appointment_attendance_history_actor_role_check;
ALTER TABLE appointment_attendance_history ADD CONSTRAINT appointment_attendance_history_actor_role_check CHECK (
    actor_role IN ('student', 'admin', 'super_admin', 'system')
);

ALTER TABLE clinic_waiting_queue_history DROP CONSTRAINT IF EXISTS clinic_waiting_queue_history_actor_role_check;
ALTER TABLE clinic_waiting_queue_history ADD CONSTRAINT clinic_waiting_queue_history_actor_role_check CHECK (
    actor_role IN ('student', 'admin', 'super_admin', 'system')
);

COMMIT;
