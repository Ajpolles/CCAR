BEGIN;

CREATE TABLE IF NOT EXISTS appointment_consent_policies (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_key VARCHAR(100) NOT NULL CHECK (length(trim(policy_key)) > 0),
    scope VARCHAR(24) NOT NULL CHECK (scope IN ('clinic', 'appointment_type')),
    appointment_type_id INTEGER REFERENCES appointment_types(id) ON DELETE RESTRICT,
    title VARCHAR(160) NOT NULL CHECK (length(trim(title)) > 0),
    created_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT appointment_consent_policy_scope_target_check CHECK (
        (scope='clinic' AND appointment_type_id IS NULL)
        OR (scope='appointment_type' AND appointment_type_id IS NOT NULL)
    )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_consent_policy_clinic_key
    ON appointment_consent_policies (policy_key) WHERE scope='clinic';
CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_consent_policy_type_key
    ON appointment_consent_policies (appointment_type_id, policy_key) WHERE scope='appointment_type';

CREATE TABLE IF NOT EXISTS appointment_consent_policy_versions (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_id BIGINT NOT NULL REFERENCES appointment_consent_policies(id) ON DELETE RESTRICT,
    version_no INTEGER NOT NULL CHECK (version_no > 0),
    status VARCHAR(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'archived')),
    disclaimer_text TEXT NOT NULL CHECK (length(trim(disclaimer_text)) > 0),
    policy_content JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(policy_content)='object'),
    created_by INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    published_at TIMESTAMP WITH TIME ZONE,
    CONSTRAINT appointment_consent_policy_version_key UNIQUE (policy_id, version_no),
    CONSTRAINT appointment_consent_policy_version_published_check CHECK (status='draft' OR published_at IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_appointment_consent_policy_versions_one_active
    ON appointment_consent_policy_versions (policy_id) WHERE status='active';
CREATE INDEX IF NOT EXISTS idx_appointment_consent_policy_versions_history
    ON appointment_consent_policy_versions (policy_id, version_no DESC);

CREATE TABLE IF NOT EXISTS appointment_consent_document_requirements (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_version_id BIGINT NOT NULL REFERENCES appointment_consent_policy_versions(id) ON DELETE RESTRICT,
    document_key VARCHAR(100) NOT NULL CHECK (length(trim(document_key)) > 0),
    name VARCHAR(180) NOT NULL CHECK (length(trim(name)) > 0),
    description TEXT,
    preparation_instructions TEXT,
    is_mandatory BOOLEAN NOT NULL DEFAULT TRUE,
    requires_upload BOOLEAN NOT NULL DEFAULT FALSE,
    requires_signature BOOLEAN NOT NULL DEFAULT FALSE,
    must_bring_in_person BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order SMALLINT NOT NULL DEFAULT 0 CHECK (sort_order >= 0),
    legacy_definition JSONB,
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT appointment_consent_document_version_key UNIQUE (policy_version_id, document_key)
);

CREATE INDEX IF NOT EXISTS idx_appointment_consent_document_requirements_version
    ON appointment_consent_document_requirements (policy_version_id, is_active, sort_order, id);

CREATE TABLE IF NOT EXISTS appointment_consent_policy_audit (
    id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    policy_id BIGINT REFERENCES appointment_consent_policies(id) ON DELETE SET NULL,
    policy_version_id BIGINT REFERENCES appointment_consent_policy_versions(id) ON DELETE SET NULL,
    action VARCHAR(32) NOT NULL CHECK (action IN ('created', 'draft_updated', 'published', 'archived', 'document_changed', 'legacy_imported')),
    previous_snapshot JSONB,
    new_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(new_snapshot)='object'),
    actor_id INTEGER REFERENCES users(user_id) ON DELETE SET NULL,
    reason VARCHAR(1000),
    created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_appointment_consent_policy_audit_history
    ON appointment_consent_policy_audit (policy_id, created_at DESC, id DESC);

ALTER TABLE appointment_consent_acknowledgments
    ADD COLUMN IF NOT EXISTS policy_versions_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb
        CHECK (jsonb_typeof(policy_versions_snapshot)='array'),
    ADD COLUMN IF NOT EXISTS acknowledgment_status VARCHAR(16) NOT NULL DEFAULT 'acknowledged'
        CHECK (acknowledgment_status IN ('acknowledged', 'withdrawn')),
    ADD COLUMN IF NOT EXISTS signature_recorded_at TIMESTAMP WITH TIME ZONE;

-- Preserve the existing global settings as the first clinic-wide published version.
INSERT INTO appointment_consent_policies (policy_key, scope, title, created_by)
SELECT 'appointment_disclaimer', 'clinic', 'Appointment disclaimer', legacy.updated_by
FROM clinic_appointment_consent_policy AS legacy
WHERE legacy.id=1
  AND NOT EXISTS (
      SELECT 1 FROM appointment_consent_policies
      WHERE scope='clinic' AND policy_key='appointment_disclaimer'
  );

INSERT INTO appointment_consent_policy_versions
    (policy_id, version_no, status, disclaimer_text, policy_content, created_by, created_at, published_at)
SELECT policy.id, legacy.version, 'active', legacy.disclaimer_text,
       jsonb_build_object(
           'required_documents', legacy.required_documents,
           'require_signature', legacy.require_signature
       ), legacy.updated_by, legacy.updated_at, legacy.updated_at
FROM clinic_appointment_consent_policy AS legacy
JOIN appointment_consent_policies AS policy
  ON policy.scope='clinic' AND policy.policy_key='appointment_disclaimer'
WHERE legacy.id=1
ON CONFLICT (policy_id, version_no) DO NOTHING;

-- Keep every original JSON document definition alongside its normalized fields.
INSERT INTO appointment_consent_document_requirements
    (policy_version_id, document_key, name, description, preparation_instructions,
     is_mandatory, requires_upload, requires_signature, must_bring_in_person,
     is_active, sort_order, legacy_definition)
SELECT version.id,
       'legacy-' || item.ordinality::text,
       COALESCE(
           NULLIF(trim(CASE WHEN jsonb_typeof(item.value)='string' THEN item.value #>> '{}'
                            ELSE COALESCE(item.value->>'name', item.value->>'document_name', item.value->>'title')
                       END), ''),
           'Legacy document ' || item.ordinality::text
       ),
       COALESCE(item.value->>'description', item.value->>'details'),
       COALESCE(item.value->>'preparation_instructions', item.value->>'instructions'),
       COALESCE(
           CASE WHEN jsonb_typeof(item.value->'is_mandatory')='boolean' THEN (item.value->>'is_mandatory')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'mandatory')='boolean' THEN (item.value->>'mandatory')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'required')='boolean' THEN (item.value->>'required')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'optional')='boolean' THEN NOT (item.value->>'optional')::boolean END,
           TRUE
       ),
       COALESCE(
           CASE WHEN jsonb_typeof(item.value->'requires_upload')='boolean' THEN (item.value->>'requires_upload')::boolean END,
           (COALESCE(item.value->>'fulfillment_method', item.value->>'method')='upload'), FALSE
       ),
       COALESCE(
           CASE WHEN jsonb_typeof(item.value->'requires_signature')='boolean' THEN (item.value->>'requires_signature')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'must_sign')='boolean' THEN (item.value->>'must_sign')::boolean END,
           (COALESCE(item.value->>'fulfillment_method', item.value->>'method')='signature'), FALSE
       ),
       COALESCE(
           CASE WHEN jsonb_typeof(item.value->'must_bring_in_person')='boolean' THEN (item.value->>'must_bring_in_person')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'bring_physically')='boolean' THEN (item.value->>'bring_physically')::boolean END,
           (COALESCE(item.value->>'fulfillment_method', item.value->>'method')='physical'), FALSE
       ),
       COALESCE(
           CASE WHEN jsonb_typeof(item.value->'is_active')='boolean' THEN (item.value->>'is_active')::boolean END,
           CASE WHEN jsonb_typeof(item.value->'active')='boolean' THEN (item.value->>'active')::boolean END,
           TRUE
       ), (item.ordinality - 1)::smallint, item.value
FROM clinic_appointment_consent_policy AS legacy
JOIN appointment_consent_policies AS policy
  ON policy.scope='clinic' AND policy.policy_key='appointment_disclaimer'
JOIN appointment_consent_policy_versions AS version
  ON version.policy_id=policy.id AND version.version_no=legacy.version
CROSS JOIN LATERAL jsonb_array_elements(legacy.required_documents) WITH ORDINALITY AS item(value, ordinality)
WHERE legacy.id=1
ON CONFLICT (policy_version_id, document_key) DO NOTHING;

-- Existing acknowledgments retain their original text and document snapshots.
UPDATE appointment_consent_acknowledgments
SET policy_versions_snapshot = jsonb_build_array(jsonb_build_object(
        'scope', 'clinic',
        'policy_key', 'appointment_disclaimer',
        'version', policy_version,
        'disclaimer_text', disclaimer_snapshot,
        'required_documents', required_documents_snapshot
    ))
WHERE policy_versions_snapshot='[]'::jsonb;

INSERT INTO appointment_consent_policy_audit
    (policy_id, policy_version_id, action, new_snapshot, actor_id, reason)
SELECT policy.id, version.id, 'legacy_imported',
       jsonb_build_object(
           'scope', policy.scope,
           'policy_key', policy.policy_key,
           'version', version.version_no,
           'disclaimer_text', version.disclaimer_text,
           'policy_content', version.policy_content
       ), version.created_by, 'Imported from the legacy clinic appointment consent policy'
FROM appointment_consent_policies AS policy
JOIN appointment_consent_policy_versions AS version ON version.policy_id=policy.id
WHERE policy.scope='clinic' AND policy.policy_key='appointment_disclaimer'
  AND NOT EXISTS (
      SELECT 1 FROM appointment_consent_policy_audit AS audit
      WHERE audit.policy_version_id=version.id AND audit.action='legacy_imported'
  );

CREATE OR REPLACE FUNCTION prevent_consent_acknowledgment_mutation()
RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION 'appointment consent acknowledgments are immutable';
END;
$$;

DROP TRIGGER IF EXISTS appointment_consent_acknowledgments_immutable ON appointment_consent_acknowledgments;
CREATE TRIGGER appointment_consent_acknowledgments_immutable
BEFORE UPDATE OR DELETE ON appointment_consent_acknowledgments
FOR EACH ROW EXECUTE FUNCTION prevent_consent_acknowledgment_mutation();

COMMIT;
