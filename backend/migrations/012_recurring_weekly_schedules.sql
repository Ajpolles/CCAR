-- Recurring weekly availability templates on staff_schedules. A recurring
-- row has weekday set (0=Sunday..6=Saturday, matching EXTRACT(DOW ...)) and
-- available_date NULL; it applies to every matching weekday instead of one
-- calendar date. Legacy date-specific rows are unchanged (is_recurring
-- FALSE, available_date NOT NULL). Appointments keep concrete dates.
BEGIN;

ALTER TABLE staff_schedules ADD COLUMN IF NOT EXISTS weekday SMALLINT CHECK (weekday BETWEEN 0 AND 6);
ALTER TABLE staff_schedules ADD COLUMN IF NOT EXISTS is_recurring BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE staff_schedules ALTER COLUMN available_date DROP NOT NULL;
ALTER TABLE staff_schedules ADD CONSTRAINT staff_schedules_mode_check CHECK (
    (is_recurring = TRUE AND weekday IS NOT NULL AND available_date IS NULL)
    OR (is_recurring = FALSE AND available_date IS NOT NULL)
);

CREATE INDEX IF NOT EXISTS idx_staff_schedules_recurring_weekday
    ON staff_schedules (user_id, weekday) WHERE is_recurring = TRUE;

COMMIT;
