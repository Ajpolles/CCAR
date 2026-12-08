-- Email verification and OTP are no longer part of account access.
-- This migration removes only their dedicated storage; user accounts and all
-- other authentication, appointment, and notification data remain untouched.
BEGIN;

DROP TABLE IF EXISTS account_verification_otps;
ALTER TABLE users DROP COLUMN IF EXISTS email_verified_at;

COMMIT;
