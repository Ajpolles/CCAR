import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';
import dotenv from 'dotenv';
import pg from 'pg';

const root = fileURLToPath(new URL('../', import.meta.url));
dotenv.config({ path: path.join(root, 'backend/.env'), quiet: true });

const { Pool } = pg;
const databaseConfig = {
    user: process.env.DB_USER,
    host: process.env.DB_HOST,
    database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD,
    port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 4000
};
const adminPool = new Pool(databaseConfig);
const schemas = [];
const schemaPool = (schemaName) => new Pool({
    ...databaseConfig,
    options: `-c search_path=${schemaName},public`
});
const createIsolatedSchema = async () => {
    const schemaName = `ccars_schema_test_${randomUUID().replaceAll('-', '')}`;
    await adminPool.query(`CREATE SCHEMA ${schemaName}`);
    schemas.push(schemaName);
    return schemaPool(schemaName);
};
const readSql = (relativePath) => readFile(path.join(root, relativePath), 'utf8');

let freshPool;
let upgradePool;

before(async () => {
    await adminPool.query('SELECT 1');
    freshPool = await createIsolatedSchema();
    upgradePool = await createIsolatedSchema();
});

after(async () => {
    await freshPool?.end();
    await upgradePool?.end();
    for (const schemaName of schemas) {
        await adminPool.query(`DROP SCHEMA IF EXISTS ${schemaName} CASCADE`);
    }
    await adminPool.end();
});

test('fresh schema contains current CCAR and planned OTP, consent, and document structures', async () => {
    await freshPool.query(await readSql('backend/schema.sql'));
    await freshPool.query(`
        INSERT INTO users (first_name, last_name, email, password_hash, role)
        VALUES ('Staff', 'User', 'staff-role@example.test', 'unused', 'staff')
    `);
    await assert.rejects(
        freshPool.query(`INSERT INTO users (first_name, last_name, email, password_hash, role)
            VALUES ('Legacy', 'Admin', 'legacy-role@example.test', 'unused', 'admin')`),
        error => error.code === '23514'
    );
    const { rows } = await freshPool.query(
        `SELECT table_name FROM information_schema.tables
         WHERE table_schema=current_schema() AND table_type='BASE TABLE'`
    );
    const tables = new Set(rows.map(row => row.table_name));
    const requiredTables = [
        'users', 'appointments', 'appointment_types', 'notifications', 'activity_logs',
        'account_verification_otps', 'clinic_appointment_consent_policy',
        'appointment_consent_acknowledgments', 'appointment_consent_policies',
        'appointment_consent_policy_versions', 'appointment_consent_document_requirements',
        'appointment_consent_policy_audit', 'notification_email_outbox', 'patient_documents'
    ];
    for (const table of requiredTables) assert.ok(tables.has(table), `missing table ${table}`);
    assert.equal(tables.size, 35, 'fresh schema should have 35 authoritative application tables');

    const columns = await freshPool.query(
        `SELECT table_name, column_name FROM information_schema.columns
         WHERE table_schema=current_schema()`
    );
    assert.equal(columns.rowCount, 333, 'fresh schema should contain all 333 authoritative columns');
    const columnNames = new Set(columns.rows.map(row => `${row.table_name}.${row.column_name}`));
    for (const column of [
        'users.email_verified_at',
        'account_verification_otps.code_hash',
        'appointment_consent_policies.appointment_type_id',
        'appointment_consent_policy_versions.status',
        'appointment_consent_document_requirements.requires_upload',
        'appointment_consent_document_requirements.requires_signature',
        'appointment_consent_document_requirements.must_bring_in_person',
        'appointment_consent_acknowledgments.policy_versions_snapshot',
        'appointment_consent_acknowledgments.required_documents_snapshot',
        'notification_email_outbox.notification_id',
        'patient_documents.file_data'
    ]) assert.ok(columnNames.has(column), `missing column ${column}`);

    const indexes = await freshPool.query(
        `SELECT indexname FROM pg_indexes WHERE schemaname=current_schema()`
    );
    const indexNames = new Set(indexes.rows.map(row => row.indexname));
    for (const index of [
        'idx_appointment_consent_policy_versions_one_active',
        'idx_appointment_consent_document_requirements_version',
        'idx_patient_documents_student'
    ]) assert.ok(indexNames.has(index), `missing index ${index}`);

    const constraints = await freshPool.query(
        `SELECT table_name, constraint_name, constraint_type FROM information_schema.table_constraints
         WHERE constraint_schema=current_schema()`
    );
    const constraintNames = new Set(constraints.rows.map(row => `${row.table_name}.${row.constraint_name}`));
    for (const constraint of [
        'users.users_pkey',
        'account_verification_otps.account_verification_otps_user_id_fkey',
        'appointment_consent_policies.appointment_consent_policy_scope_target_check',
        'appointment_consent_policy_versions.appointment_consent_policy_version_key',
        'appointment_consent_acknowledgments.appointment_consent_acknowledgments_appointment_id_key',
        'patient_documents.patient_documents_student_id_fkey',
        'patient_documents.patient_documents_file_data_size_check'
    ]) assert.ok(constraintNames.has(constraint), `missing constraint ${constraint}`);

    const policies = await freshPool.query(
        `SELECT scope, policy_key, version.status FROM appointment_consent_policies AS policy
         JOIN appointment_consent_policy_versions AS version ON version.policy_id=policy.id
         WHERE scope='clinic' AND policy_key='appointment_disclaimer'`
    );
    assert.equal(policies.rowCount, 1, 'fresh schema should seed the legacy clinic disclaimer policy');
    assert.equal(policies.rows[0].status, 'active');

    const appointmentType = await freshPool.query(
        "INSERT INTO appointment_types (name, duration_minutes) VALUES ('Dental review', 30) RETURNING id"
    );
    const typePolicy = await freshPool.query(
        `INSERT INTO appointment_consent_policies (policy_key, scope, appointment_type_id, title)
         VALUES ('dental-privacy', 'appointment_type', $1, 'Dental privacy') RETURNING id`,
        [appointmentType.rows[0].id]
    );
    const draftVersion = await freshPool.query(
        `INSERT INTO appointment_consent_policy_versions (policy_id, version_no, disclaimer_text)
         VALUES ($1, 1, 'Dental policy draft') RETURNING id, status`, [typePolicy.rows[0].id]
    );
    assert.equal(draftVersion.rows[0].status, 'draft');
    await freshPool.query(
        `INSERT INTO appointment_consent_document_requirements
            (policy_version_id, document_key, name, is_mandatory, requires_upload, requires_signature, must_bring_in_person)
         VALUES ($1, 'signed-referral', 'Signed referral', TRUE, TRUE, TRUE, TRUE)`, [draftVersion.rows[0].id]
    );
    await freshPool.query(
        `UPDATE appointment_consent_policy_versions SET status='active', published_at=CURRENT_TIMESTAMP WHERE id=$1`,
        [draftVersion.rows[0].id]
    );
    await assert.rejects(
        freshPool.query(
            `INSERT INTO appointment_consent_policy_versions (policy_id, version_no, status, disclaimer_text, published_at)
             VALUES ($1, 2, 'active', 'Second active version', CURRENT_TIMESTAMP)`, [typePolicy.rows[0].id]
        ),
        error => error.code === '23505'
    );
});

test('numbered migrations preserve existing accounts, appointments, and consent snapshots', async () => {
    await upgradePool.query(`
        CREATE TABLE users (
            user_id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            first_name VARCHAR NOT NULL,
            last_name VARCHAR NOT NULL,
            email VARCHAR NOT NULL UNIQUE,
            password_hash VARCHAR NOT NULL,
            role VARCHAR(20) NOT NULL,
            student_number VARCHAR,
            CONSTRAINT users_role_check CHECK (role IN ('student', 'admin', 'doctor', 'super_admin'))
        );
        CREATE TABLE appointment_types (id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY, name VARCHAR(120) NOT NULL);
        CREATE TABLE appointments (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            user_id INTEGER REFERENCES users(user_id),
            appointment_type_id INTEGER REFERENCES appointment_types(id),
            appointment_date DATE NOT NULL,
            appointment_time TIME NOT NULL,
            reason TEXT NOT NULL
        );
        CREATE TABLE patient_records (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(user_id),
            appointment_id INTEGER REFERENCES appointments(id),
            provider_id INTEGER REFERENCES users(user_id)
        );
        CREATE TABLE staff_clinical_permissions (
            user_id INTEGER PRIMARY KEY REFERENCES users(user_id),
            can_view_records BOOLEAN NOT NULL DEFAULT FALSE,
            can_document BOOLEAN NOT NULL DEFAULT FALSE,
            can_finalize BOOLEAN NOT NULL DEFAULT FALSE
        );
        CREATE TABLE staff_clinical_permission_history (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(user_id),
            previous_permissions JSONB NOT NULL DEFAULT '{}'::jsonb,
            new_permissions JSONB NOT NULL
        );
        CREATE TABLE activity_logs (
            id INTEGER GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            actor_id INTEGER REFERENCES users(user_id),
            actor_role VARCHAR(20) NOT NULL,
            action VARCHAR(255) NOT NULL,
            details JSONB,
            CONSTRAINT activity_logs_actor_role_check CHECK (actor_role IN ('student', 'admin', 'super_admin', 'system'))
        );
        CREATE TABLE notifications (
            id BIGINT GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
            message VARCHAR(500) NOT NULL
        );
        INSERT INTO users (first_name, last_name, email, password_hash, role, student_number)
        VALUES ('Student', 'One', 'student-one@example.test', 'unused', 'student', 'STUDENT-001');
        INSERT INTO users (first_name, last_name, email, password_hash, role)
        VALUES ('Admin', 'One', 'admin-one@example.test', 'unused', 'admin'),
               ('Doctor', 'One', 'doctor-one@example.test', 'unused', 'doctor');
        INSERT INTO appointments (user_id, appointment_date, appointment_time, reason)
        VALUES (1, CURRENT_DATE, '09:00', 'existing reason');
        INSERT INTO patient_records (user_id, appointment_id, provider_id) VALUES (1, 1, 2);
        INSERT INTO staff_clinical_permissions (user_id, can_view_records, can_document)
        VALUES (2, TRUE, TRUE);
        INSERT INTO staff_clinical_permission_history (user_id, new_permissions)
        VALUES (2, '{"can_view_records":true,"can_document":true}');
        INSERT INTO activity_logs (actor_id, actor_role, action)
        VALUES (2, 'admin', 'consultation_saved');
    `);
    for (const migration of [
        '001_email_verification_otp.sql',
        '002_appointment_consent.sql',
        '003_notification_message_length.sql',
        '004_notification_email_outbox.sql',
        '005_patient_documents.sql'
    ]) await upgradePool.query(await readSql(`backend/migrations/${migration}`));

    await upgradePool.query(`
        UPDATE clinic_appointment_consent_policy SET
            version=3,
            disclaimer_text='Existing version three disclaimer',
            required_documents='[{"name":"Student ID","mandatory":true,"method":"physical"},{"name":"Referral letter","optional":true,"active":false},{"name":"   "}]'::jsonb,
            require_signature=TRUE;
        INSERT INTO appointment_consent_acknowledgments
            (appointment_id, user_id, policy_version, disclaimer_snapshot, required_documents_snapshot, signature_name)
        VALUES (1, 1, 3, 'Existing version three disclaimer',
            '[{"name":"Student ID","mandatory":true,"method":"physical"},{"name":"Referral letter","optional":true,"active":false},{"name":"   "}]'::jsonb,
            'Existing Student');
    `);
    await upgradePool.query(await readSql('backend/migrations/006_scoped_consent_policies.sql'));
    await upgradePool.query(await readSql('backend/migrations/007_patient_documents_size_guard.sql'));
    await upgradePool.query(await readSql('backend/migrations/008_three_role_access.sql'));
    const legacyRoles = await upgradePool.query('SELECT user_id, role FROM users ORDER BY user_id');
    assert.deepEqual(legacyRoles.rows, [
        { user_id: 1, role: 'student' },
        { user_id: 2, role: 'staff' },
        { user_id: 3, role: 'staff' }
    ]);
    await assert.rejects(
        upgradePool.query(`INSERT INTO users (first_name, last_name, email, password_hash, role)
            VALUES ('Legacy', 'Admin', 'legacy-admin@example.test', 'unused', 'admin')`),
        error => error.code === '23514'
    );
    await upgradePool.query("INSERT INTO activity_logs (actor_id, actor_role, action) VALUES (2, 'staff', 'role_migration_test')");
    await upgradePool.query(`
        INSERT INTO appointment_status_history (appointment_id, event_type, new_status, actor_id, actor_role)
        VALUES (1, 'status_change', 'confirmed', 2, 'staff');
        INSERT INTO appointment_attendance_history (appointment_id, new_status, actor_id, actor_role)
        VALUES (1, 'checked_in', 2, 'staff');
        INSERT INTO clinic_waiting_queue_history (queue_entry_id, new_status, actor_id, actor_role)
        SELECT id, 'waiting', 2, 'staff' FROM clinic_waiting_queue WHERE appointment_id=1;
    `);
    const linkedClinicalData = await upgradePool.query(
        `SELECT r.user_id AS student_id, r.appointment_id, r.provider_id,
                permission.can_view_records, history.user_id AS historical_permission_user_id,
                log.actor_role AS historical_actor_role
         FROM patient_records r
         JOIN staff_clinical_permissions permission ON permission.user_id=r.provider_id
         JOIN staff_clinical_permission_history history ON history.user_id=r.provider_id
         JOIN activity_logs log ON log.actor_id=r.provider_id AND log.action='consultation_saved'`
    );
    assert.deepEqual(linkedClinicalData.rows, [{
        student_id: 1, appointment_id: 1, provider_id: 2,
        can_view_records: true, historical_permission_user_id: 2, historical_actor_role: 'admin'
    }]);
    await assert.rejects(
        upgradePool.query("UPDATE appointment_consent_acknowledgments SET disclaimer_snapshot='tampered' WHERE appointment_id=1"),
        /appointment consent acknowledgments are immutable/
    );
    await assert.rejects(
        upgradePool.query('DELETE FROM appointment_consent_acknowledgments WHERE appointment_id=1'),
        /appointment consent acknowledgments are immutable/
    );

    const account = await upgradePool.query('SELECT email_verified_at FROM users WHERE user_id=1');
    assert.ok(account.rows[0].email_verified_at, 'existing account should remain verified');
    const appointment = await upgradePool.query('SELECT reason FROM appointments WHERE id=1');
    assert.equal(appointment.rows[0].reason, 'existing reason');
    const acknowledgment = await upgradePool.query(
        `SELECT policy_version, disclaimer_snapshot, required_documents_snapshot,
                policy_versions_snapshot, signature_name
         FROM appointment_consent_acknowledgments WHERE appointment_id=1`
    );
    assert.equal(acknowledgment.rowCount, 1);
    assert.equal(acknowledgment.rows[0].policy_version, 3);
    assert.equal(acknowledgment.rows[0].disclaimer_snapshot, 'Existing version three disclaimer');
    assert.equal(acknowledgment.rows[0].signature_name, 'Existing Student');
    assert.equal(acknowledgment.rows[0].required_documents_snapshot.length, 3);
    assert.equal(acknowledgment.rows[0].policy_versions_snapshot[0].version, 3);

    const migratedDocuments = await upgradePool.query(
        `SELECT legacy_definition FROM appointment_consent_document_requirements
         WHERE document_key LIKE 'legacy-%' ORDER BY sort_order`
    );
    assert.equal(migratedDocuments.rowCount, 3);
    assert.deepEqual(migratedDocuments.rows.map(row => row.legacy_definition), acknowledgment.rows[0].required_documents_snapshot);
    const normalizedDocuments = await upgradePool.query(
        `SELECT name, is_mandatory, must_bring_in_person, is_active
         FROM appointment_consent_document_requirements ORDER BY sort_order`
    );
    assert.deepEqual(normalizedDocuments.rows, [
        { name: 'Student ID', is_mandatory: true, must_bring_in_person: true, is_active: true },
        { name: 'Referral letter', is_mandatory: false, must_bring_in_person: false, is_active: false },
        { name: 'Legacy document 3', is_mandatory: true, must_bring_in_person: false, is_active: true }
    ]);
    const messageType = await upgradePool.query(
        `SELECT character_maximum_length FROM information_schema.columns
         WHERE table_schema=current_schema() AND table_name='notifications' AND column_name='message'`
    );
    assert.equal(messageType.rows[0].character_maximum_length, 6000);

    const migratedTables = [
        'account_verification_otps', 'clinic_appointment_consent_policy',
        'appointment_consent_acknowledgments', 'appointment_consent_policies',
        'appointment_consent_policy_versions', 'appointment_consent_document_requirements',
        'appointment_consent_policy_audit', 'notification_email_outbox', 'patient_documents'
    ];
    for (const table of migratedTables) {
        const [freshColumns, upgradedColumns] = await Promise.all([freshPool, upgradePool].map(pool => pool.query(
            `SELECT column_name, data_type, udt_name, is_nullable, column_default FROM information_schema.columns
             WHERE table_schema=current_schema() AND table_name=$1 ORDER BY ordinal_position`, [table]
        )));
        assert.deepEqual(upgradedColumns.rows, freshColumns.rows, `${table} should match between fresh schema and upgrade path`);
    }

    const compareCatalog = async (query) => Promise.all([freshPool, upgradePool].map(async pool => {
        const { rows } = await pool.query(query, [migratedTables]);
        return rows;
    }));
    const [freshConstraints, upgradedConstraints] = await compareCatalog(
        `SELECT table_name, constraint_name, constraint_type FROM information_schema.table_constraints
         WHERE constraint_schema=current_schema() AND table_name=ANY($1::text[])
         ORDER BY table_name, constraint_name`
    );
    assert.deepEqual(upgradedConstraints, freshConstraints, 'primary keys, foreign keys, and checks should match');
    const [freshIndexes, upgradedIndexes] = await compareCatalog(
        `SELECT tablename, indexname FROM pg_indexes
         WHERE schemaname=current_schema() AND tablename=ANY($1::text[])
         ORDER BY tablename, indexname`
    );
    assert.deepEqual(upgradedIndexes, freshIndexes, 'feature indexes should match the fresh schema');
});
