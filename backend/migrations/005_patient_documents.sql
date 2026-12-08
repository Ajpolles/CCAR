BEGIN;
CREATE TABLE IF NOT EXISTS patient_documents (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    student_id INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    appointment_id INTEGER REFERENCES appointments(id) ON DELETE RESTRICT,
    file_name VARCHAR(180) NOT NULL,
    mime_type VARCHAR(32) NOT NULL CHECK (mime_type IN ('application/pdf','image/png','image/jpeg','image/webp')),
    file_data BYTEA NOT NULL,
    uploaded_by INTEGER NOT NULL REFERENCES users(user_id) ON DELETE RESTRICT,
    uploaded_at TIMESTAMP WITHOUT TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_patient_documents_student ON patient_documents (student_id, uploaded_at DESC, id DESC);
COMMIT;
