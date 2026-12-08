BEGIN;

-- Account roles change in place so user IDs and all foreign-key relationships stay stable.
ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;
UPDATE users SET role='staff' WHERE role IN ('admin', 'doctor');
ALTER TABLE users
    ADD CONSTRAINT users_role_check CHECK (role IN ('student', 'staff', 'super_admin'));

-- Keep historical admin actor values valid while recording new clinic actions as staff.
ALTER TABLE activity_logs DROP CONSTRAINT IF EXISTS activity_logs_actor_role_check;
ALTER TABLE activity_logs
    ADD CONSTRAINT activity_logs_actor_role_check CHECK (actor_role IN (
        'user', 'student', 'admin', 'staff', 'super_admin', 'system'
    ));

ALTER TABLE appointment_status_history
    DROP CONSTRAINT IF EXISTS appointment_status_history_actor_role_check;
ALTER TABLE appointment_status_history
    ADD CONSTRAINT appointment_status_history_actor_role_check
    CHECK (actor_role IN ('student', 'admin', 'staff', 'super_admin', 'system'));

ALTER TABLE appointment_attendance_history
    DROP CONSTRAINT IF EXISTS appointment_attendance_history_actor_role_check;
ALTER TABLE appointment_attendance_history
    ADD CONSTRAINT appointment_attendance_history_actor_role_check
    CHECK (actor_role IN ('student', 'admin', 'staff', 'super_admin', 'system'));

ALTER TABLE clinic_waiting_queue_history
    DROP CONSTRAINT IF EXISTS clinic_waiting_queue_history_actor_role_check;
ALTER TABLE clinic_waiting_queue_history
    ADD CONSTRAINT clinic_waiting_queue_history_actor_role_check
    CHECK (actor_role IN ('student', 'admin', 'staff', 'super_admin', 'system'));

COMMIT;
