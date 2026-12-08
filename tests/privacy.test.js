import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import dotenv from 'dotenv';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { getAdminAppointments, auditClinicalRecordRead } from '../backend/clinicalPrivacy.js';

dotenv.config({ path: new URL('../backend/.env', import.meta.url) });
const { Pool } = pg;
const adminPool = new Pool({
    user: process.env.DB_USER, host: process.env.DB_HOST, database: process.env.DB_NAME,
    password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432,
    connectionTimeoutMillis: 3000
});
const testDatabase = `ccars_test_privacy_${randomUUID().replaceAll('-', '')}`;
let pool;
let clinicAdminId;

before(async () => {
    await adminPool.query(`CREATE DATABASE "${testDatabase}"`);
    pool = new Pool({
        user: process.env.DB_USER, host: process.env.DB_HOST, database: testDatabase,
        password: process.env.DB_PASSWORD, port: Number(process.env.DB_PORT) || 5432
    });
    await pool.query(await (await import('node:fs/promises')).readFile(new URL('../backend/schema.sql', import.meta.url), 'utf8'));
    const admin = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, email_verified_at)
         VALUES ('Clinic', 'Admin', 'admin@example.test', 'unused', 'admin', CURRENT_TIMESTAMP) RETURNING user_id`
    );
    clinicAdminId = admin.rows[0].user_id;
    const student = await pool.query(
        `INSERT INTO users (first_name, last_name, email, password_hash, role, student_number, contact_number, email_verified_at)
         VALUES ('Private', 'Student', 'student@example.test', 'unused', 'student', 'PRIV-001', '555-0100', CURRENT_TIMESTAMP)
         RETURNING user_id`
    );
    await pool.query(
        `INSERT INTO appointments (reference_number, user_id, appointment_date, appointment_time, reason, additional_information)
         VALUES ('CCAR-PRIVACY-001', $1, CURRENT_DATE, '10:00', 'Sensitive consultation reason', '{"symptom":"private value"}')`,
        [student.rows[0].user_id]
    );
});

after(async () => {
    await pool?.end();
    await adminPool.query(`DROP DATABASE IF EXISTS "${testDatabase}" WITH (FORCE)`);
    await adminPool.end();
});

test('appointment list hides contact and clinical details until staff has an explicit view grant', async () => {
    const restricted = await getAdminAppointments(pool, clinicAdminId);
    assert.equal(restricted[0].can_view_sensitive_details, false);
    assert.equal(restricted[0].student_email, null);
    assert.equal(restricted[0].contact_number, null);
    assert.equal(restricted[0].reason, null);
    assert.equal(restricted[0].additional_information, null);

    await pool.query(
        `INSERT INTO staff_clinical_permissions (user_id, can_view_records, can_document)
         VALUES ($1, TRUE, TRUE)`, [clinicAdminId]
    );
    const authorized = await getAdminAppointments(pool, clinicAdminId);
    assert.equal(authorized[0].can_view_sensitive_details, true);
    assert.equal(authorized[0].student_email, 'student@example.test');
    assert.equal(authorized[0].contact_number, '555-0100');
    assert.equal(authorized[0].reason, 'Sensitive consultation reason');
    assert.deepEqual(authorized[0].additional_information, { symptom: 'private value' });
});

test('clinical record reads create an audit entry without logging the record contents', async () => {
    await auditClinicalRecordRead(pool, {
        actorId: clinicAdminId,
        actorRole: 'admin',
        resource: 'patient_records.list',
        subjectType: 'patient_record',
        subjectIds: [14, 15]
    });
    const { rows } = await pool.query(
        `SELECT action, details FROM activity_logs WHERE actor_id=$1 AND action='clinical_record_read'`,
        [clinicAdminId]
    );
    assert.equal(rows.length, 1);
    assert.equal(rows[0].details.resource, 'patient_records.list');
    assert.deepEqual(rows[0].details.subject_ids, [14, 15]);
    assert.equal(JSON.stringify(rows[0].details).includes('Sensitive consultation reason'), false);
});
