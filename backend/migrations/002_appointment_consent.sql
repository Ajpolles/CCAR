BEGIN;

CREATE TABLE IF NOT EXISTS clinic_appointment_consent_policy (
    id SMALLINT PRIMARY KEY CHECK (id=1),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
    disclaimer_text TEXT NOT NULL CHECK (length(trim(disclaimer_text)) > 0),
    required_documents JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(required_documents)='array'),
    require_signature BOOLEAN NOT NULL DEFAULT FALSE,
    updated_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    updated_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO clinic_appointment_consent_policy (id, disclaimer_text)
VALUES (1, 'Clinic appointments are not for medical emergencies. If you may be experiencing an emergency, contact local emergency services. Review the appointment details and any required documents before booking. The clinic may contact you about this appointment using your account contact information.')
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS appointment_consent_acknowledgments (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    appointment_id INTEGER NOT NULL UNIQUE REFERENCES appointments(id) ON DELETE RESTRICT,
    user_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    policy_version INTEGER NOT NULL CHECK (policy_version > 0),
    disclaimer_snapshot TEXT NOT NULL,
    required_documents_snapshot JSONB NOT NULL CHECK (jsonb_typeof(required_documents_snapshot)='array'),
    acknowledged_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    signature_name VARCHAR(160),
    CONSTRAINT appointment_consent_signature_not_blank CHECK (signature_name IS NULL OR length(trim(signature_name)) > 0)
);

COMMIT;
