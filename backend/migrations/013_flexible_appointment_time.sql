-- Flexible-time appointment requests: a student may submit a request
-- without a preferred time (or any clinic schedule), in which case
-- appointment_time is NULL until clinic staff assign a slot when
-- confirming. Existing rows are unaffected; this only drops the
-- NOT NULL constraint. No data is modified.
BEGIN;
ALTER TABLE appointments ALTER COLUMN appointment_time DROP NOT NULL;
COMMIT;
