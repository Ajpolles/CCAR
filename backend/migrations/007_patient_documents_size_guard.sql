BEGIN;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid='patient_documents'::regclass
          AND conname='patient_documents_file_data_size_check'
    ) THEN
        ALTER TABLE patient_documents
            ADD CONSTRAINT patient_documents_file_data_size_check
            CHECK (octet_length(file_data) BETWEEN 1 AND 5242880) NOT VALID;
    END IF;
END
$$;

ALTER TABLE patient_documents VALIDATE CONSTRAINT patient_documents_file_data_size_check;

COMMIT;
